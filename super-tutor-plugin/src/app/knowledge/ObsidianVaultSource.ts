import {
  computeContentDigestHex,
  DEFAULT_KNOWLEDGE_SCOPE,
  extractInlineTags,
  extractWikilinks,
  isPathAllowedByScope,
  isPathSafeInVault,
  type KnowledgeScopePolicy,
  normalizeVaultPath,
  parseMarkdownFrontmatter,
} from '@/core/knowledge/ScopePolicy';

export interface VaultNoteRecord {
  readonly path: string;
  readonly basename: string;
  readonly mtime: number;
  readonly size: number;
}

export interface ObsidianVaultPort {
  listMarkdownFiles(): readonly VaultNoteRecord[];
  readFile(path: string): Promise<string>;
  exists(path: string): Promise<boolean>;
  createFile(path: string, content: string): Promise<void>;
  modifyFile(path: string, content: string): Promise<void>;
  /** Optional native MetadataCache backlink/link lookup. */
  getResolvedLinks?(): Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface IndexedNoteEntry {
  readonly path: string;
  readonly basename: string;
  readonly digest: string;
  readonly mtime: number;
  readonly tags: readonly string[];
  readonly links: readonly string[];
  readonly properties: Readonly<Record<string, unknown>>;
  readonly hasMalformedFrontmatter: boolean;
  readonly body: string;
}

export interface VaultWriteAuthorization {
  readonly authorized: boolean;
  readonly reason?: string;
}

export interface NoteSearchResult {
  readonly path: string;
  readonly basename: string;
  readonly excerpt: string;
  readonly tags: readonly string[];
  readonly score: number;
  readonly digest: string;
}

export interface SourceVerificationResult {
  readonly path: string;
  readonly status: 'valid' | 'stale' | 'deleted' | 'out_of_scope';
  readonly currentDigest?: string;
  readonly expectedDigest?: string;
}

/**
 * Native Obsidian Knowledge Source implementing all DeepTutor Obsidian capabilities
 * over Obsidian Vault APIs with incremental O(1) indexing, scope selection,
 * malformed-YAML tolerance, source verification, and explicit write authorization.
 */
export class ObsidianVaultSource {
  private readonly index = new Map<string, IndexedNoteEntry>();
  private readonly backlinks = new Map<string, Set<string>>();
  private scope: KnowledgeScopePolicy;

  constructor(
    private readonly vault: ObsidianVaultPort,
    initialScope: KnowledgeScopePolicy = DEFAULT_KNOWLEDGE_SCOPE,
  ) {
    this.scope = { ...DEFAULT_KNOWLEDGE_SCOPE, ...initialScope };
  }

  getScope(): KnowledgeScopePolicy {
    return this.scope;
  }

  setScope(nextScope: KnowledgeScopePolicy): void {
    this.scope = { ...DEFAULT_KNOWLEDGE_SCOPE, ...nextScope };
  }

  async syncAll(): Promise<{ indexed: number; removed: number }> {
    const liveFiles = this.vault.listMarkdownFiles();
    const livePaths = new Set<string>();
    let indexed = 0;

    for (const file of liveFiles) {
      const norm = normalizeVaultPath(file.path);
      if (!isPathSafeInVault(norm)) continue;
      livePaths.add(norm);
      const existing = this.index.get(norm);
      if (!existing || existing.mtime !== file.mtime) {
        await this.indexNote(norm, file.mtime);
        indexed += 1;
      }
    }

    let removed = 0;
    for (const existingPath of [...this.index.keys()]) {
      if (!livePaths.has(existingPath)) {
        this.onFileDeleted(existingPath);
        removed += 1;
      }
    }

    this.rebuildBacklinkMap();
    return { indexed, removed };
  }

  async indexNote(rawPath: string, mtime: number = Date.now()): Promise<IndexedNoteEntry | null> {
    const path = normalizeVaultPath(rawPath);
    if (!isPathSafeInVault(path)) return null;
    if (!(await this.vault.exists(path))) {
      this.onFileDeleted(path);
      return null;
    }

    const content = await this.vault.readFile(path);
    const parsed = parseMarkdownFrontmatter(content);
    const inlineTags = extractInlineTags(parsed.body);
    const tags = [...new Set([...parsed.tags, ...inlineTags])];
    const links = extractWikilinks(parsed.body);
    const digest = await computeContentDigestHex(content);
    const basename = path.split('/').pop()?.replace(/\.md$/i, '') ?? path;

    const entry: IndexedNoteEntry = {
      path,
      basename,
      digest,
      mtime,
      tags,
      links,
      properties: parsed.properties,
      hasMalformedFrontmatter: parsed.hasMalformedFrontmatter,
      body: parsed.body,
    };
    this.index.set(path, entry);
    this.rebuildBacklinkMap();
    return entry;
  }

  onFileDeleted(rawPath: string): void {
    const path = normalizeVaultPath(rawPath);
    if (this.index.delete(path)) {
      this.rebuildBacklinkMap();
    }
  }

  async onFileRenamed(oldRawPath: string, newRawPath: string): Promise<void> {
    this.onFileDeleted(oldRawPath);
    await this.indexNote(newRawPath);
  }

  listNotes(scopeOverride?: KnowledgeScopePolicy): IndexedNoteEntry[] {
    const policy = scopeOverride ?? this.scope;
    return [...this.index.values()]
      .filter(note => isPathAllowedByScope(note.path, policy, note.tags))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  resolveNote(pathOrName: string, scopeOverride?: KnowledgeScopePolicy): IndexedNoteEntry | null {
    const policy = scopeOverride ?? this.scope;
    const norm = normalizeVaultPath(pathOrName);
    const direct = this.index.get(norm) ?? this.index.get(`${norm}.md`);
    if (direct && isPathAllowedByScope(direct.path, policy, direct.tags)) {
      return direct;
    }
    const lowerTarget = norm.replace(/\.md$/i, '').toLowerCase();
    for (const note of this.index.values()) {
      if (
        note.basename.toLowerCase() === lowerTarget
        && isPathAllowedByScope(note.path, policy, note.tags)
      ) {
        return note;
      }
    }
    return null;
  }

  async readNote(
    pathOrName: string,
    scopeOverride?: KnowledgeScopePolicy,
  ): Promise<{
    readonly path: string;
    readonly basename: string;
    readonly properties: Readonly<Record<string, unknown>>;
    readonly tags: readonly string[];
    readonly body: string;
    readonly digest: string;
    readonly hasMalformedFrontmatter: boolean;
  } | null> {
    const note = this.resolveNote(pathOrName, scopeOverride);
    if (!note) return null;
    return {
      path: note.path,
      basename: note.basename,
      properties: note.properties,
      tags: note.tags,
      body: note.body,
      digest: note.digest,
      hasMalformedFrontmatter: note.hasMalformedFrontmatter,
    };
  }

  searchNotes(
    query: string,
    options: { readonly scope?: KnowledgeScopePolicy; readonly limit?: number } = {},
  ): NoteSearchResult[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const notes = this.listNotes(options.scope);
    const hits: NoteSearchResult[] = [];

    for (const note of notes) {
      const haystack = `${note.basename}\n${note.tags.join(' ')}\n${note.body}`.toLowerCase();
      let score = 0;
      if (haystack.includes(q)) score += 2;
      for (const tok of tokens) {
        if (note.basename.toLowerCase().includes(tok)) score += 1.5;
        else if (haystack.includes(tok)) score += 0.5;
      }
      if (score <= 0) continue;

      const idx = note.body.toLowerCase().indexOf(tokens[0] ?? q);
      const start = Math.max(0, idx - 60);
      const excerpt = note.body.slice(start, start + 220).replace(/\s+/g, ' ').trim();
      hits.push({
        path: note.path,
        basename: note.basename,
        excerpt,
        tags: note.tags,
        score,
        digest: note.digest,
      });
    }

    hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return hits.slice(0, options.limit ?? 20);
  }

  getLinks(pathOrName: string, scopeOverride?: KnowledgeScopePolicy): string[] {
    const note = this.resolveNote(pathOrName, scopeOverride);
    return note ? [...note.links] : [];
  }

  getBacklinks(pathOrName: string, scopeOverride?: KnowledgeScopePolicy): string[] {
    const policy = scopeOverride ?? this.scope;
    const note = this.resolveNote(pathOrName, policy);
    if (!note) return [];
    const sources = this.backlinks.get(note.path);
    if (!sources) return [];
    return [...sources]
      .filter(srcPath => {
        const src = this.index.get(srcPath);
        return src ? isPathAllowedByScope(src.path, policy, src.tags) : false;
      })
      .sort();
  }

  listTags(scopeOverride?: KnowledgeScopePolicy): Readonly<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const note of this.listNotes(scopeOverride)) {
      for (const tag of note.tags) {
        counts[tag] = (counts[tag] ?? 0) + 1;
      }
    }
    return counts;
  }

  getProperties(
    pathOrName: string,
    scopeOverride?: KnowledgeScopePolicy,
  ): Readonly<Record<string, unknown>> | null {
    const note = this.resolveNote(pathOrName, scopeOverride);
    return note ? note.properties : null;
  }

  async verifyNoteSource(
    rawPath: string,
    expectedDigest?: string,
    scopeOverride?: KnowledgeScopePolicy,
  ): Promise<SourceVerificationResult> {
    const path = normalizeVaultPath(rawPath);
    const policy = scopeOverride ?? this.scope;
    if (!isPathAllowedByScope(path, policy)) {
      return { path, status: 'out_of_scope', expectedDigest };
    }
    if (!(await this.vault.exists(path))) {
      this.onFileDeleted(path);
      return { path, status: 'deleted', expectedDigest };
    }
    const content = await this.vault.readFile(path);
    const currentDigest = await computeContentDigestHex(content);
    if (expectedDigest && currentDigest !== expectedDigest) {
      return { path, status: 'stale', currentDigest, expectedDigest };
    }
    return { path, status: 'valid', currentDigest, expectedDigest };
  }

  async createNote(
    rawPath: string,
    content: string,
    auth: VaultWriteAuthorization,
  ): Promise<IndexedNoteEntry> {
    this.assertWriteAuthorized(rawPath, auth);
    const path = normalizeVaultPath(rawPath.endsWith('.md') ? rawPath : `${rawPath}.md`);
    if (await this.vault.exists(path)) {
      throw new Error(`Refusing to overwrite existing note "${path}".`);
    }
    await this.vault.createFile(path, content);
    const indexed = await this.indexNote(path);
    if (!indexed) throw new Error(`Failed to index created note "${path}".`);
    return indexed;
  }

  async appendToNote(
    rawPath: string,
    addition: string,
    auth: VaultWriteAuthorization,
  ): Promise<IndexedNoteEntry> {
    this.assertWriteAuthorized(rawPath, auth);
    const path = normalizeVaultPath(rawPath);
    if (!(await this.vault.exists(path))) {
      throw new Error(`Cannot append to non-existent note "${path}".`);
    }
    const existing = await this.vault.readFile(path);
    const next = existing.endsWith('\n') ? `${existing}${addition}` : `${existing}\n${addition}`;
    await this.vault.modifyFile(path, next);
    const indexed = await this.indexNote(path);
    if (!indexed) throw new Error(`Failed to index updated note "${path}".`);
    return indexed;
  }

  async setNoteProperty(
    rawPath: string,
    key: string,
    value: string,
    auth: VaultWriteAuthorization,
  ): Promise<IndexedNoteEntry> {
    this.assertWriteAuthorized(rawPath, auth);
    const cleanKey = key.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(cleanKey)) {
      throw new Error(`Invalid frontmatter property key "${key}".`);
    }
    const path = normalizeVaultPath(rawPath);
    if (!(await this.vault.exists(path))) {
      throw new Error(`Cannot set property on non-existent note "${path}".`);
    }
    const existing = await this.vault.readFile(path);
    const parsed = parseMarkdownFrontmatter(existing);
    const updatedProps: Record<string, unknown> = {
      ...parsed.properties,
      [cleanKey]: value,
    };
    const yamlLines = Object.entries(updatedProps).map(([k, v]) => {
      if (Array.isArray(v)) {
        return `${k}: [${v.map(item => JSON.stringify(String(item))).join(', ')}]`;
      }
      return `${k}: ${JSON.stringify(String(v))}`;
    });
    const next = `---\n${yamlLines.join('\n')}\n---\n${parsed.body}`;
    await this.vault.modifyFile(path, next);
    const indexed = await this.indexNote(path);
    if (!indexed) throw new Error(`Failed to index updated note "${path}".`);
    return indexed;
  }

  private assertWriteAuthorized(rawPath: string, auth: VaultWriteAuthorization): void {
    if (!this.scope.allowWrites) {
      throw new Error('Obsidian knowledge scope is read-only; enable writes explicitly before mutating notes.');
    }
    if (!auth.authorized) {
      throw new Error('Explicit user authorization is required for Obsidian note write operations.');
    }
    if (!isPathAllowedByScope(rawPath, this.scope)) {
      throw new Error(`Path "${rawPath}" is outside the active knowledge scope.`);
    }
  }

  private rebuildBacklinkMap(): void {
    this.backlinks.clear();
    const byBasename = new Map<string, string>();
    for (const note of this.index.values()) {
      byBasename.set(note.basename.toLowerCase(), note.path);
    }

    for (const note of this.index.values()) {
      for (const link of note.links) {
        const normLink = normalizeVaultPath(link);
        const targetPath = this.index.has(normLink)
          ? normLink
          : this.index.has(`${normLink}.md`)
            ? `${normLink}.md`
            : byBasename.get(normLink.replace(/\.md$/i, '').toLowerCase());
        if (!targetPath) continue;
        let set = this.backlinks.get(targetPath);
        if (!set) {
          set = new Set();
          this.backlinks.set(targetPath, set);
        }
        set.add(note.path);
      }
    }
  }
}
