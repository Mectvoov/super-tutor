/**
 * Pure Knowledge Scope Policy, tolerant Markdown frontmatter/link/tag extractors,
 * and deterministic content digest utilities.
 */

export interface KnowledgeScopePolicy {
  readonly includeFolders?: readonly string[];
  readonly excludeFolders?: readonly string[];
  readonly includeTags?: readonly string[];
  readonly excludeTags?: readonly string[];
  readonly includeFiles?: readonly string[];
  readonly excludeFiles?: readonly string[];
  /** Active Obsidian vault configuration directory (e.g. `app.vault.configDir`). */
  readonly configDir?: string;
  /** Writes are denied by default and require explicit user authorization. */
  readonly allowWrites?: boolean;
}

export const DEFAULT_KNOWLEDGE_SCOPE: KnowledgeScopePolicy = {
  excludeFolders: ['.trash', '.git', '.super-tutor'],
  allowWrites: false,
};

const ALWAYS_EXCLUDED_SEGMENTS = new Set(['.trash', '.git', '.super-tutor']);

export function normalizeVaultPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
}

export function isPathSafeInVault(rawPath: string, configDir?: string): boolean {
  const normalized = normalizeVaultPath(rawPath);
  if (!normalized) return false;
  const cleanConfigDir = configDir ? normalizeVaultPath(configDir).replace(/\/+$/, '') : '';
  if (cleanConfigDir && (normalized === cleanConfigDir || normalized.startsWith(`${cleanConfigDir}/`))) {
    return false;
  }
  const segments = normalized.split('/');
  if (segments.some(s => s === '..' || s === '.' || s.startsWith('.') || ALWAYS_EXCLUDED_SEGMENTS.has(s))) {
    return false;
  }
  return true;
}

function matchesFolderPrefix(path: string, folder: string): boolean {
  const cleanFolder = normalizeVaultPath(folder).replace(/\/+$/, '');
  if (!cleanFolder) return true;
  return path === cleanFolder || path.startsWith(`${cleanFolder}/`);
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#/, '').toLowerCase();
}

export function isPathAllowedByScope(
  rawPath: string,
  policy: KnowledgeScopePolicy = DEFAULT_KNOWLEDGE_SCOPE,
  noteTags: readonly string[] = [],
): boolean {
  if (!isPathSafeInVault(rawPath, policy.configDir)) return false;
  const path = normalizeVaultPath(rawPath);

  if (policy.excludeFiles?.some(f => normalizeVaultPath(f) === path)) return false;
  if (policy.excludeFolders?.some(folder => matchesFolderPrefix(path, folder))) return false;

  if (policy.includeFiles && policy.includeFiles.length > 0) {
    if (!policy.includeFiles.some(f => normalizeVaultPath(f) === path)) return false;
  }
  if (policy.includeFolders && policy.includeFolders.length > 0) {
    if (!policy.includeFolders.some(folder => matchesFolderPrefix(path, folder))) return false;
  }

  const normalizedNoteTags = new Set(noteTags.map(normalizeTag));
  if (policy.excludeTags && policy.excludeTags.length > 0) {
    if (policy.excludeTags.some(t => normalizedNoteTags.has(normalizeTag(t)))) return false;
  }
  if (policy.includeTags && policy.includeTags.length > 0) {
    if (!policy.includeTags.some(t => normalizedNoteTags.has(normalizeTag(t)))) return false;
  }

  return true;
}

export interface ParsedFrontmatterResult {
  readonly properties: Readonly<Record<string, unknown>>;
  readonly tags: readonly string[];
  readonly body: string;
  readonly hasMalformedFrontmatter: boolean;
}

/**
 * Tolerant YAML frontmatter parser: extracts simple key-value pairs and tag lists
 * without ever throwing on malformed YAML (matching DeepTutor's Obsidian tolerance).
 */
export function parseMarkdownFrontmatter(markdown: string): ParsedFrontmatterResult {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { properties: {}, tags: [], body: normalized, hasMalformedFrontmatter: false };
  }

  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { properties: {}, tags: [], body: normalized, hasMalformedFrontmatter: true };
  }

  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n/, '');
  const properties: Record<string, unknown> = {};
  const tags: string[] = [];
  let hasMalformedFrontmatter = false;
  let activeListKey: string | null = null;

  for (const rawLine of yamlBlock.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('- ') && activeListKey) {
      const val = trimmed.slice(2).trim().replace(/^["']|["']$/g, '');
      const list = Array.isArray(properties[activeListKey])
        ? (properties[activeListKey] as string[])
        : [];
      list.push(val);
      properties[activeListKey] = list;
      if (activeListKey === 'tags' || activeListKey === 'tag') {
        tags.push(normalizeTag(val));
      }
      continue;
    }

    const colonIdx = rawLine.indexOf(':');
    if (colonIdx <= 0) {
      hasMalformedFrontmatter = true;
      activeListKey = null;
      continue;
    }

    const key = rawLine.slice(0, colonIdx).trim();
    const rawVal = rawLine.slice(colonIdx + 1).trim();
    if (!key) {
      hasMalformedFrontmatter = true;
      continue;
    }

    if (!rawVal) {
      properties[key] = [];
      activeListKey = key;
      continue;
    }

    activeListKey = null;
    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const items = rawVal
        .slice(1, -1)
        .split(',')
        .map(s => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
      properties[key] = items;
      if (key === 'tags' || key === 'tag') {
        for (const item of items) tags.push(normalizeTag(item));
      }
    } else {
      const cleaned = rawVal.replace(/^["']|["']$/g, '');
      properties[key] = cleaned;
      if (key === 'tags' || key === 'tag') {
        for (const item of cleaned.split(/[\s,]+/).filter(Boolean)) {
          tags.push(normalizeTag(item));
        }
      }
    }
  }

  return {
    properties,
    tags: [...new Set(tags)],
    body,
    hasMalformedFrontmatter,
  };
}

const WIKILINK_PATTERN = /!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
const INLINE_TAG_PATTERN = /(?:^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fff/-]+)/g;

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  WIKILINK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = WIKILINK_PATTERN.exec(markdown);
  while (match !== null) {
    const target = match[1].trim();
    if (target) links.add(target);
    match = WIKILINK_PATTERN.exec(markdown);
  }
  return [...links];
}

export function extractInlineTags(markdown: string): string[] {
  const tags = new Set<string>();
  INLINE_TAG_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = INLINE_TAG_PATTERN.exec(markdown);
  while (match !== null) {
    const tag = normalizeTag(match[1]);
    if (tag) tags.add(tag);
    match = INLINE_TAG_PATTERN.exec(markdown);
  }
  return [...tags];
}

/** Deterministic SHA-256 hex digest using Web Crypto with synchronous FNV fallback. */
export async function computeContentDigestHex(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic 64-bit FNV-1a fallback when subtle crypto is unavailable
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}
