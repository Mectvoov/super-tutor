/**
 * Pure domain types for DeepTutor's 9 Knowledge Base types, 7 document parsing engines,
 * index versioning, and chunked document representations.
 */

export const KNOWLEDGE_BASE_TYPES = [
  'indexed',
  'linked',
  'lightrag_server',
  'ima',
  'weknora',
  'kiwix',
  'obsidian',
  'subagent',
  'marginnote4',
] as const;

export type KnowledgeBaseType = (typeof KNOWLEDGE_BASE_TYPES)[number];

export const NON_RETRIEVABLE_KB_TYPES: ReadonlySet<KnowledgeBaseType> = new Set([
  'obsidian',
  'subagent',
  'marginnote4',
]);

export function isRagRetrievableKbType(type: KnowledgeBaseType): boolean {
  return !NON_RETRIEVABLE_KB_TYPES.has(type);
}

export const PARSER_ENGINE_IDS = [
  'text_only',
  'mineru',
  'docling',
  'markitdown',
  'pymupdf4llm',
  'liteparse',
  'tika',
] as const;

export type ParserEngineId = (typeof PARSER_ENGINE_IDS)[number];

export interface ParserSidecarConfig {
  readonly engine: Exclude<ParserEngineId, 'text_only'>;
  readonly endpointUrl: string;
  readonly apiKey?: string;
  readonly enabled: boolean;
}

export interface ParserEngineStatus {
  readonly engine: ParserEngineId;
  readonly mode: 'native' | 'sidecar' | 'external';
  readonly available: boolean;
  readonly supportedExtensions: readonly string[];
  readonly note: string;
}

export interface ParsedDocumentChunk {
  readonly chunkId: string;
  readonly documentKey: string;
  readonly index: number;
  readonly text: string;
  readonly heading?: string;
  readonly paragraphIndex?: number;
  readonly pageIndex?: number;
  readonly charStart: number;
  readonly charEnd: number;
}

export interface ParsedDocumentResult {
  readonly status: 'ok' | 'requires_engine' | 'error';
  readonly engineUsed: ParserEngineId;
  readonly documentKey: string;
  readonly contentDigest: string;
  readonly fullText: string;
  readonly chunks: readonly ParsedDocumentChunk[];
  readonly pageCount?: number;
  readonly fromCache: boolean;
  readonly warningOrError?: string;
}

export interface KnowledgeDocumentRecord {
  readonly documentKey: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly contentDigest: string;
  readonly engineUsed: ParserEngineId;
  readonly chunkCount: number;
  readonly pageCount?: number;
  readonly ingestedAt: string;
}

export interface KnowledgeBaseRecord {
  readonly id: string;
  readonly name: string;
  readonly type: KnowledgeBaseType;
  readonly owner: 'user' | 'admin';
  readonly readOnly: boolean;
  readonly indexVersion: number;
  readonly embeddingFingerprint?: string;
  readonly endpointUrl?: string;
  readonly vaultFolder?: string;
  readonly preferredParser: ParserEngineId;
  readonly documents: Readonly<Record<string, KnowledgeDocumentRecord>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}
