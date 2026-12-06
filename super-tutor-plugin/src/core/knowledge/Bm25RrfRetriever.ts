/**
 * Pure TypeScript retrieval engine:
 * - Bilingual ZH/EN tokenization (Intl.Segmenter + regex fallback)
 * - BM25 lexical scoring (k1=1.5, b=0.75)
 * - Cosine vector similarity over L2-normalized embeddings
 * - Reciprocal Rank Fusion (RRF, k=60)
 * - 1-hop knowledge graph boost & PageIndex heading tree builder
 */

export const RAG_PIPELINE_IDS = [
  'llamaindex',
  'lightrag',
  'graphrag',
  'pageindex',
  'pageindex_oss',
  'lightrag_server',
  'ima',
  'weknora',
  'kiwix',
] as const;

export type RagPipelineId = (typeof RAG_PIPELINE_IDS)[number];

export interface RetrievalDocumentChunk {
  readonly chunkId: string;
  readonly kbId: string;
  readonly documentKey: string;
  readonly sourcePath: string;
  readonly text: string;
  readonly heading?: string;
  readonly paragraphIndex?: number;
  readonly pageIndex?: number;
  readonly contentDigest?: string;
  readonly links?: readonly string[];
  readonly embedding?: readonly number[];
}

export interface ScoredChunkHit {
  readonly chunk: RetrievalDocumentChunk;
  readonly score: number;
  readonly signals: readonly ('bm25' | 'vector' | 'graph' | 'rerank' | 'tree' | 'external')[];
}

export interface PageIndexTreeNode {
  readonly nodeId: string;
  readonly documentKey: string;
  readonly title: string;
  readonly level: number;
  readonly summary: string;
  readonly chunkIds: readonly string[];
  readonly children: readonly PageIndexTreeNode[];
}

export function tokenizeBilingual(text: string): string[] {
  const lower = text.toLowerCase();
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
    const tokens: string[] = [];
    for (const seg of segmenter.segment(lower)) {
      if (seg.isWordLike) {
        const cleaned = seg.segment.trim();
        if (cleaned) tokens.push(cleaned);
      }
    }
    if (tokens.length > 0) return tokens;
  }
  return lower.match(/[a-z0-9_]+|[\u4e00-\u9fff]/g) ?? [];
}

export function l2Normalize(vec: readonly number[]): number[] {
  let sumSq = 0;
  for (const v of vec) sumSq += v * v;
  if (sumSq <= 0) return vec.map(() => 0);
  const norm = Math.sqrt(sumSq);
  return vec.map(v => v / norm);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function scoreBm25(
  query: string,
  chunks: readonly RetrievalDocumentChunk[],
  options: { readonly topK?: number; readonly k1?: number; readonly b?: number } = {},
): ScoredChunkHit[] {
  const queryTokens = tokenizeBilingual(query);
  if (queryTokens.length === 0 || chunks.length === 0) return [];

  const k1 = options.k1 ?? 1.5;
  const b = options.b ?? 0.75;
  const docTokens = chunks.map(c => tokenizeBilingual(`${c.heading ?? ''} ${c.text}`));
  const avgLen = docTokens.reduce((sum, t) => sum + t.length, 0) / Math.max(1, chunks.length);

  const df = new Map<string, number>();
  for (const tokens of docTokens) {
    const uniq = new Set(tokens);
    for (const tok of uniq) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }

  const hits: ScoredChunkHit[] = [];
  const totalDocs = chunks.length;

  for (let i = 0; i < chunks.length; i += 1) {
    const tokens = docTokens[i];
    if (tokens.length === 0) continue;
    const tf = new Map<string, number>();
    for (const tok of tokens) tf.set(tok, (tf.get(tok) ?? 0) + 1);

    let score = 0;
    for (const qTok of queryTokens) {
      const freq = tf.get(qTok) ?? 0;
      if (freq === 0) continue;
      const docFreq = df.get(qTok) ?? 0;
      const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
      const denom = freq + k1 * (1 - b + b * (tokens.length / Math.max(1, avgLen)));
      score += idf * ((freq * (k1 + 1)) / denom);
    }

    if (score > 0) {
      hits.push({ chunk: chunks[i], score, signals: ['bm25'] });
    }
  }

  hits.sort((a, bHit) => bHit.score - a.score || a.chunk.chunkId.localeCompare(bHit.chunk.chunkId));
  return hits.slice(0, options.topK ?? 20);
}

export function scoreVector(
  queryEmbedding: readonly number[],
  chunks: readonly RetrievalDocumentChunk[],
  options: { readonly topK?: number } = {},
): ScoredChunkHit[] {
  if (queryEmbedding.length === 0 || chunks.length === 0) return [];
  const normQuery = l2Normalize(queryEmbedding);
  const hits: ScoredChunkHit[] = [];

  for (const chunk of chunks) {
    if (!chunk.embedding || chunk.embedding.length !== normQuery.length) continue;
    const sim = cosineSimilarity(normQuery, chunk.embedding);
    if (sim > 0) {
      hits.push({ chunk, score: sim, signals: ['vector'] });
    }
  }

  hits.sort((a, bHit) => bHit.score - a.score || a.chunk.chunkId.localeCompare(bHit.chunk.chunkId));
  return hits.slice(0, options.topK ?? 20);
}

/** Reciprocal Rank Fusion combining arbitrary ranked hit lists (default k=60). */
export function fuseWithRrf(
  rankedLists: readonly (readonly ScoredChunkHit[])[],
  options: { readonly k?: number; readonly topK?: number } = {},
): ScoredChunkHit[] {
  const k = options.k ?? 60;
  const byId = new Map<string, {
    chunk: RetrievalDocumentChunk;
    score: number;
    signals: Set<ScoredChunkHit['signals'][number]>;
  }>();

  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank += 1) {
      const hit = list[rank];
      const rrfContribution = 1 / (k + rank + 1);
      const existing = byId.get(hit.chunk.chunkId);
      if (existing) {
        existing.score += rrfContribution;
        for (const sig of hit.signals) existing.signals.add(sig);
      } else {
        byId.set(hit.chunk.chunkId, {
          chunk: hit.chunk,
          score: rrfContribution,
          signals: new Set(hit.signals),
        });
      }
    }
  }

  const fused: ScoredChunkHit[] = [...byId.values()].map(item => ({
    chunk: item.chunk,
    score: item.score,
    signals: [...item.signals],
  }));
  fused.sort((a, bHit) => bHit.score - a.score || a.chunk.chunkId.localeCompare(bHit.chunk.chunkId));
  return fused.slice(0, options.topK ?? 10);
}

/** Expands initial hits by 1-hop wikilink/entity neighbors for LightRAG / GraphRAG local modes. */
export function applyGraphNeighborhoodBoost(
  seedHits: readonly ScoredChunkHit[],
  allChunks: readonly RetrievalDocumentChunk[],
  options: { readonly topK?: number } = {},
): ScoredChunkHit[] {
  if (seedHits.length === 0) return [];
  const linkedTargets = new Set<string>();
  for (const hit of seedHits.slice(0, 5)) {
    for (const link of hit.chunk.links ?? []) {
      linkedTargets.add(link.toLowerCase());
    }
  }
  if (linkedTargets.size === 0) return [...seedHits];

  const neighborHits: ScoredChunkHit[] = [];
  for (const chunk of allChunks) {
    const base = chunk.documentKey.replace(/\.md$/i, '').split('/').pop()?.toLowerCase() ?? '';
    const heading = (chunk.heading ?? '').toLowerCase();
    if (linkedTargets.has(base) || (heading && linkedTargets.has(heading))) {
      neighborHits.push({ chunk, score: 0.5, signals: ['graph'] });
    }
  }
  return fuseWithRrf([seedHits, neighborHits], { topK: options.topK ?? 10 });
}

/** Builds a hierarchical heading tree per document for PageIndex / PageIndex-OSS navigation. */
export function buildPageIndexTree(
  documentKey: string,
  chunks: readonly RetrievalDocumentChunk[],
): PageIndexTreeNode {
  const byHeading = new Map<string, RetrievalDocumentChunk[]>();
  for (const chunk of chunks) {
    const heading = chunk.heading?.trim() || 'Introduction';
    const list = byHeading.get(heading) ?? [];
    list.push(chunk);
    byHeading.set(heading, list);
  }

  const children: PageIndexTreeNode[] = [];
  let idx = 0;
  for (const [heading, group] of byHeading.entries()) {
    idx += 1;
    children.push({
      nodeId: `${documentKey}::node-${idx}`,
      documentKey,
      title: heading,
      level: 2,
      summary: group[0]?.text.slice(0, 160) ?? '',
      chunkIds: group.map(c => c.chunkId),
      children: [],
    });
  }

  return {
    nodeId: `${documentKey}::root`,
    documentKey,
    title: documentKey,
    level: 1,
    summary: `Document tree with ${children.length} sections (${chunks.length} chunks).`,
    chunkIds: chunks.map(c => c.chunkId),
    children,
  };
}
