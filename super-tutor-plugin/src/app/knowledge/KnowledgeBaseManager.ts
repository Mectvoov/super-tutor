import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  type KnowledgeBaseRecord,
  type KnowledgeBaseType,
  type KnowledgeDocumentRecord,
  type ParsedDocumentChunk,
  type ParsedDocumentResult,
  type ParserEngineId,
} from '@/core/knowledge/KnowledgeBaseTypes';

import type { DocumentParserService } from './DocumentParserService';

const DEFAULT_INDEX_ROOT = '.super-tutor/indexes';

export interface CreateKnowledgeBaseOptions {
  readonly id: string;
  readonly name: string;
  readonly type: KnowledgeBaseType;
  readonly owner?: 'user' | 'admin';
  readonly readOnly?: boolean;
  readonly preferredParser?: ParserEngineId;
  readonly endpointUrl?: string;
  readonly vaultFolder?: string;
  readonly embeddingFingerprint?: string;
}

export interface IngestDocumentOptions {
  readonly kbId: string;
  readonly documentKey: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly content: string | Uint8Array;
  readonly preferredParser?: ParserEngineId;
}

/**
 * Manages all 9 DeepTutor Knowledge Base types, versioned indexes (`version-N`),
 * incremental document ingestion, and atomic chunk cleanup on delete (fixing
 * DeepTutor's stale-vector-on-delete bug).
 */
export class KnowledgeBaseManager {
  private readonly root: string;
  private readonly kbs = new Map<string, KnowledgeBaseRecord>();
  private readonly chunksByKb = new Map<string, Map<string, readonly ParsedDocumentChunk[]>>();
  private readonly onDocumentRemovedCallbacks: Array<(kbId: string, documentKey: string) => void> = [];

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly parser: DocumentParserService,
    root: string = DEFAULT_INDEX_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  onDocumentRemoved(cb: (kbId: string, documentKey: string) => void): () => void {
    this.onDocumentRemovedCallbacks.push(cb);
    return () => {
      const idx = this.onDocumentRemovedCallbacks.indexOf(cb);
      if (idx >= 0) this.onDocumentRemovedCallbacks.splice(idx, 1);
    };
  }

  async load(): Promise<void> {
    const registryPath = `${this.root}/kb-registry.json`;
    if (!(await this.adapter.exists(registryPath))) return;
    try {
      const parsed = JSON.parse(await this.adapter.read(registryPath)) as {
        kbs?: KnowledgeBaseRecord[];
      };
      this.kbs.clear();
      for (const kb of parsed.kbs ?? []) {
        this.kbs.set(kb.id, kb);
      }
    } catch {
      // Preserve clean state on corrupt registry
    }
  }

  listKnowledgeBases(): KnowledgeBaseRecord[] {
    return [...this.kbs.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  getKnowledgeBase(kbId: string): KnowledgeBaseRecord | undefined {
    return this.kbs.get(kbId);
  }

  async createKnowledgeBase(options: CreateKnowledgeBaseOptions): Promise<KnowledgeBaseRecord> {
    const id = options.id.trim();
    if (!id) throw new Error('Knowledge base ID cannot be empty.');
    const now = new Date().toISOString();
    const owner = options.owner ?? 'user';
    const record: KnowledgeBaseRecord = {
      id,
      name: options.name.trim() || id,
      type: options.type,
      owner,
      readOnly: options.readOnly ?? owner === 'admin',
      indexVersion: 1,
      ...(options.embeddingFingerprint ? { embeddingFingerprint: options.embeddingFingerprint } : {}),
      ...(options.endpointUrl ? { endpointUrl: options.endpointUrl.trim() } : {}),
      ...(options.vaultFolder ? { vaultFolder: options.vaultFolder.trim() } : {}),
      preferredParser: options.preferredParser ?? 'text_only',
      documents: {},
      createdAt: now,
      updatedAt: now,
    };
    this.kbs.set(id, record);
    await this.saveRegistry();
    return record;
  }

  async ingestDocument(options: IngestDocumentOptions): Promise<{
    readonly record: KnowledgeDocumentRecord;
    readonly parseResult: ParsedDocumentResult;
  }> {
    const kb = this.kbs.get(options.kbId);
    if (!kb) throw new Error(`Knowledge base "${options.kbId}" not found.`);
    if (kb.readOnly) {
      throw new Error(`Knowledge base "${kb.id}" is read-only (403).`);
    }

    const parseResult = await this.parser.parse({
      documentKey: options.documentKey,
      filename: options.sourcePath,
      content: options.content,
      preferredEngine: options.preferredParser ?? kb.preferredParser,
    });
    if (parseResult.status !== 'ok') {
      throw new Error(parseResult.warningOrError ?? `Failed to parse "${options.sourcePath}".`);
    }

    const docRecord: KnowledgeDocumentRecord = {
      documentKey: options.documentKey,
      title: options.title,
      sourcePath: options.sourcePath,
      contentDigest: parseResult.contentDigest,
      engineUsed: parseResult.engineUsed,
      chunkCount: parseResult.chunks.length,
      ...(parseResult.pageCount !== undefined ? { pageCount: parseResult.pageCount } : {}),
      ingestedAt: new Date().toISOString(),
    };

    let kbChunks = this.chunksByKb.get(kb.id);
    if (!kbChunks) {
      kbChunks = new Map();
      this.chunksByKb.set(kb.id, kbChunks);
    }
    kbChunks.set(options.documentKey, parseResult.chunks);

    const updatedKb: KnowledgeBaseRecord = {
      ...kb,
      indexVersion: kb.indexVersion + 1,
      documents: {
        ...kb.documents,
        [options.documentKey]: docRecord,
      },
      updatedAt: new Date().toISOString(),
    };
    this.kbs.set(kb.id, updatedKb);
    await this.saveChunks(kb.id, updatedKb.indexVersion);
    await this.saveRegistry();

    return { record: docRecord, parseResult };
  }

  async removeDocument(kbId: string, documentKey: string): Promise<boolean> {
    const kb = this.kbs.get(kbId);
    if (!kb) return false;
    if (kb.readOnly) {
      throw new Error(`Knowledge base "${kb.id}" is read-only (403).`);
    }
    if (!Object.hasOwn(kb.documents, documentKey)) return false;

    const nextDocs = { ...kb.documents };
    delete nextDocs[documentKey];
    this.chunksByKb.get(kbId)?.delete(documentKey);

    const updatedKb: KnowledgeBaseRecord = {
      ...kb,
      indexVersion: kb.indexVersion + 1,
      documents: nextDocs,
      updatedAt: new Date().toISOString(),
    };
    this.kbs.set(kbId, updatedKb);
    await this.saveChunks(kbId, updatedKb.indexVersion);
    await this.saveRegistry();

    for (const cb of this.onDocumentRemovedCallbacks) {
      cb(kbId, documentKey);
    }
    return true;
  }

  getChunks(kbId: string, documentKey?: string): ParsedDocumentChunk[] {
    const kbChunks = this.chunksByKb.get(kbId);
    if (!kbChunks) return [];
    if (documentKey) {
      return [...(kbChunks.get(documentKey) ?? [])];
    }
    const all: ParsedDocumentChunk[] = [];
    for (const list of kbChunks.values()) {
      all.push(...list);
    }
    return all;
  }

  private async saveChunks(kbId: string, version: number): Promise<void> {
    const path = `${this.root}/${kbId}/version-${version}/chunks.json`;
    await this.ensureParentDirs(path);
    const chunks = this.getChunks(kbId);
    await this.adapter.write(path, JSON.stringify({ kbId, version, chunks }));
  }

  private async saveRegistry(): Promise<void> {
    const path = `${this.root}/kb-registry.json`;
    await this.ensureParentDirs(path);
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      kbs: [...this.kbs.values()],
    }, null, 2));
  }

  private async ensureParentDirs(filePath: string): Promise<void> {
    if (!this.adapter.mkdir) return;
    const parts = filePath.split('/');
    parts.pop();
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
    }
  }
}
