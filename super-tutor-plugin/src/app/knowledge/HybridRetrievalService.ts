import {
  applyGraphNeighborhoodBoost,
  buildPageIndexTree,
  fuseWithRrf,
  l2Normalize,
  type PageIndexTreeNode,
  RAG_PIPELINE_IDS,
  type RagPipelineId,
  type RetrievalDocumentChunk,
  scoreBm25,
  type ScoredChunkHit,
  scoreVector,
  tokenizeBilingual,
} from '@/core/knowledge/Bm25RrfRetriever';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';

import type { FetchLike } from './DocumentParserService';
import type { KnowledgeBaseManager } from './KnowledgeBaseManager';
import type { ObsidianVaultSource } from './ObsidianVaultSource';

export interface EmbeddingConfig {
  readonly provider: 'none' | 'openai-compat' | 'sidecar';
  readonly endpointUrl?: string;
  readonly model?: string;
  readonly apiKey?: string;
  readonly dimensions?: number;
}

export interface ExternalPipelineConfig {
  readonly pipeline: RagPipelineId;
  readonly endpointUrl: string;
  readonly apiKey?: string;
  readonly enabled: boolean;
}

export interface RagPipelineStatus {
  readonly id: RagPipelineId;
  readonly mode: 'native' | 'native+sidecar' | 'external';
  readonly available: boolean;
  readonly description: string;
}

export interface RagQueryOptions {
  readonly query: string;
  readonly pipeline?: RagPipelineId;
  readonly kbIds?: readonly string[];
  readonly scopedDocumentKeys?: readonly string[];
  readonly topK?: number;
  readonly enableQueryRewrite?: boolean;
  readonly enableRerank?: boolean;
  readonly graphMode?: 'naive' | 'local' | 'global' | 'hybrid' | 'mix';
  readonly signal?: AbortSignal;
}

export interface RagQueryResult {
  readonly pipeline: RagPipelineId;
  readonly originalQuery: string;
  readonly effectiveQuery: string;
  readonly hits: readonly ScoredChunkHit[];
  readonly treeNodes?: readonly PageIndexTreeNode[];
  readonly warning?: string;
}

export type EmbeddingFunction = (texts: readonly string[], signal?: AbortSignal) => Promise<readonly (readonly number[])[]>;
export type QueryRewriteFunction = (query: string, signal?: AbortSignal) => Promise<string>;
export type RerankFunction = (
  query: string,
  hits: readonly ScoredChunkHit[],
  signal?: AbortSignal,
) => Promise<readonly ScoredChunkHit[]>;

const PIPELINE_META: Record<RagPipelineId, {
  readonly mode: 'native' | 'native+sidecar' | 'external';
  readonly description: string;
}> = {
  llamaindex: { mode: 'native', description: 'Hybrid BM25 + dense vector + RRF + query rewrite + reranking + scoped retrieval.' },
  lightrag: { mode: 'native+sidecar', description: 'Local link/entity graph-augmented hybrid retrieval (optional LightRAG sidecar).' },
  graphrag: { mode: 'native+sidecar', description: 'Local community/graph neighborhood retrieval (optional GraphRAG sidecar).' },
  pageindex: { mode: 'native+sidecar', description: 'Hierarchical tree-indexed reasoning-as-retrieval (optional PageIndex API).' },
  pageindex_oss: { mode: 'native', description: 'Local OSS hierarchical heading-tree reasoning-as-retrieval.' },
  lightrag_server: { mode: 'external', description: 'External LightRAG HTTP server connector.' },
  ima: { mode: 'external', description: 'External IMA knowledge connector.' },
  weknora: { mode: 'external', description: 'External WeKnora knowledge connector.' },
  kiwix: { mode: 'external', description: 'External Kiwix ZIM/OPDS HTTP search connector.' },
};

/**
 * Unified RAG Service covering all 9 DeepTutor RAG pipelines (`llamaindex`, `lightrag`,
 * `graphrag`, `pageindex`, `pageindex_oss`, `lightrag_server`, `ima`, `weknora`, `kiwix`),
 * BM25, dense vector retrieval, RRF fusion, query rewriting, reranking, scoped retrieval,
 * and opt-in embedding/external configuration.
 */
export class HybridRetrievalService {
  private readonly chunksByKb = new Map<string, RetrievalDocumentChunk[]>();
  private readonly externalConfigs = new Map<RagPipelineId, ExternalPipelineConfig>();
  private embeddingConfig: EmbeddingConfig = { provider: 'none' };
  private embeddingFingerprint = 'lexical-only';
  private customEmbedder?: EmbeddingFunction;
  private customRewriter?: QueryRewriteFunction;
  private customReranker?: RerankFunction;

  constructor(
    private readonly kbManager?: KnowledgeBaseManager,
    private readonly fetchImpl?: FetchLike,
  ) {
    if (this.kbManager) {
      this.kbManager.onDocumentRemoved((kbId, documentKey) => {
        this.removeDocumentFromIndex(kbId, documentKey);
      });
    }
  }

  configureExternalPipeline(config: ExternalPipelineConfig): void {
    this.externalConfigs.set(config.pipeline, config);
  }

  async configureEmbedding(config: EmbeddingConfig, embedder?: EmbeddingFunction): Promise<string> {
    this.embeddingConfig = config;
    this.customEmbedder = embedder;
    this.embeddingFingerprint = await computeContentDigestHex(
      `${config.provider}:${config.endpointUrl ?? ''}:${config.model ?? ''}:${config.dimensions ?? 0}`,
    );
    return this.embeddingFingerprint;
  }

  getEmbeddingConfig(): { readonly config: EmbeddingConfig; readonly fingerprint: string } {
    return { config: this.embeddingConfig, fingerprint: this.embeddingFingerprint };
  }

  setQueryRewriter(rewriter: QueryRewriteFunction): void {
    this.customRewriter = rewriter;
  }

  setReranker(reranker: RerankFunction): void {
    this.customReranker = reranker;
  }

  listPipelines(): RagPipelineStatus[] {
    return RAG_PIPELINE_IDS.map((id) => {
      const meta = PIPELINE_META[id];
      const ext = this.externalConfigs.get(id);
      const available = meta.mode === 'external'
        ? Boolean(ext?.enabled && ext.endpointUrl.trim())
        : true;
      return {
        id,
        mode: meta.mode,
        available,
        description: meta.description,
      };
    });
  }

  async indexChunks(kbId: string, chunks: readonly RetrievalDocumentChunk[], signal?: AbortSignal): Promise<number> {
    let enriched: RetrievalDocumentChunk[] = [...chunks];
    if (this.hasEmbedder() && enriched.length > 0) {
      const vectors = await this.embedTexts(enriched.map(c => c.text), signal);
      enriched = enriched.map((chunk, idx) => ({
        ...chunk,
        embedding: vectors[idx] ? l2Normalize(vectors[idx]) : chunk.embedding,
      }));
    }
    this.chunksByKb.set(kbId, enriched);
    return enriched.length;
  }

  async syncKnowledgeBase(kbId: string, signal?: AbortSignal): Promise<number> {
    if (!this.kbManager) return 0;
    const kb = this.kbManager.getKnowledgeBase(kbId);
    if (!kb) return 0;
    const rawChunks = this.kbManager.getChunks(kbId);
    const retrievalChunks: RetrievalDocumentChunk[] = rawChunks.map(c => {
      const doc = kb.documents[c.documentKey];
      return {
        chunkId: `${kbId}:${c.chunkId}`,
        kbId,
        documentKey: c.documentKey,
        sourcePath: doc?.sourcePath ?? c.documentKey,
        text: c.text,
        heading: c.heading,
        paragraphIndex: c.paragraphIndex,
        pageIndex: c.pageIndex,
        contentDigest: doc?.contentDigest,
      };
    });
    return this.indexChunks(kbId, retrievalChunks, signal);
  }

  async syncObsidianVault(vaultSource: ObsidianVaultSource, kbId = 'obsidian-vault', signal?: AbortSignal): Promise<number> {
    const notes = vaultSource.listNotes();
    const chunks: RetrievalDocumentChunk[] = [];
    for (const note of notes) {
      const paragraphs = note.body.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
      let currentHeading = note.basename;
      for (let i = 0; i < paragraphs.length; i += 1) {
        const para = paragraphs[i];
        if (para.startsWith('#')) {
          currentHeading = para.replace(/^#+\s*/, '').trim() || currentHeading;
        }
        chunks.push({
          chunkId: `${kbId}:${note.path}#p${i}`,
          kbId,
          documentKey: note.path,
          sourcePath: note.path,
          text: para,
          heading: currentHeading,
          paragraphIndex: i,
          contentDigest: note.digest,
          links: note.links,
        });
      }
    }
    return this.indexChunks(kbId, chunks, signal);
  }

  removeDocumentFromIndex(kbId: string, documentKey: string): void {
    const existing = this.chunksByKb.get(kbId);
    if (!existing) return;
    this.chunksByKb.set(
      kbId,
      existing.filter(c => c.documentKey !== documentKey),
    );
  }

  async query(options: RagQueryOptions): Promise<RagQueryResult> {
    const pipeline: RagPipelineId = options.pipeline ?? 'llamaindex';
    const topK = options.topK ?? 8;
    const effectiveQuery = options.enableQueryRewrite
      ? await this.rewriteQuerySafe(options.query, options.signal)
      : options.query.trim();

    // External HTTP pipelines
    if (
      pipeline === 'lightrag_server'
      || pipeline === 'ima'
      || pipeline === 'weknora'
      || pipeline === 'kiwix'
    ) {
      return this.queryExternalPipeline(pipeline, options.query, effectiveQuery, topK);
    }

    const pool = this.collectScopedChunks(options.kbIds, options.scopedDocumentKeys);

    // PageIndex & PageIndex-OSS: hierarchical tree reasoning-as-retrieval
    if (pipeline === 'pageindex' || pipeline === 'pageindex_oss') {
      const byDoc = new Map<string, RetrievalDocumentChunk[]>();
      for (const c of pool) {
        const list = byDoc.get(c.documentKey) ?? [];
        list.push(c);
        byDoc.set(c.documentKey, list);
      }
      const trees = [...byDoc.entries()].map(([docKey, docChunks]) => buildPageIndexTree(docKey, docChunks));
      const qTokens = tokenizeBilingual(effectiveQuery);
      const matchedNodes: Array<{ node: PageIndexTreeNode; score: number }> = [];
      for (const tree of trees) {
        for (const child of tree.children) {
          const text = `${child.title} ${child.summary}`.toLowerCase();
          const score = qTokens.filter(t => text.includes(t)).length;
          if (score > 0) matchedNodes.push({ node: child, score });
        }
      }
      matchedNodes.sort((a, b) => b.score - a.score);
      const selectedChunkIds = new Set(matchedNodes.slice(0, topK).flatMap(m => m.node.chunkIds));
      const treeHits: ScoredChunkHit[] = pool
        .filter(c => selectedChunkIds.has(c.chunkId))
        .slice(0, topK)
        .map(chunk => ({ chunk, score: 1, signals: ['tree'] }));
      return {
        pipeline,
        originalQuery: options.query,
        effectiveQuery,
        hits: treeHits,
        treeNodes: matchedNodes.slice(0, topK).map(m => m.node),
      };
    }

    // LlamaIndex / LightRAG / GraphRAG hybrid BM25 + Vector + RRF
    const bm25Hits = scoreBm25(effectiveQuery, pool, { topK: topK * 2 });
    const rankedLists: ScoredChunkHit[][] = [bm25Hits];

    if (this.hasEmbedder() && pool.some(c => c.embedding && c.embedding.length > 0)) {
      const [queryVec] = await this.embedTexts([effectiveQuery], options.signal);
      if (queryVec && queryVec.length > 0) {
        rankedLists.push(scoreVector(queryVec, pool, { topK: topK * 2 }));
      }
    }

    let fused = rankedLists.length > 1
      ? fuseWithRrf(rankedLists, { topK })
      : bm25Hits.slice(0, topK);

    if (pipeline === 'lightrag' || pipeline === 'graphrag') {
      fused = applyGraphNeighborhoodBoost(fused, pool, { topK });
    }

    if (options.enableRerank && fused.length > 1) {
      fused = [...await this.rerankHits(effectiveQuery, fused, options.signal)].slice(0, topK);
    }

    return {
      pipeline,
      originalQuery: options.query,
      effectiveQuery,
      hits: fused,
    };
  }

  private collectScopedChunks(
    kbIds?: readonly string[],
    scopedDocumentKeys?: readonly string[],
  ): RetrievalDocumentChunk[] {
    const allowedKbs = kbIds && kbIds.length > 0 ? new Set(kbIds) : null;
    const allowedDocs = scopedDocumentKeys && scopedDocumentKeys.length > 0
      ? new Set(scopedDocumentKeys)
      : null;
    const result: RetrievalDocumentChunk[] = [];
    for (const [kbId, chunks] of this.chunksByKb.entries()) {
      if (allowedKbs && !allowedKbs.has(kbId)) continue;
      for (const chunk of chunks) {
        if (allowedDocs && !allowedDocs.has(chunk.documentKey)) continue;
        result.push(chunk);
      }
    }
    return result;
  }

  private async rewriteQuerySafe(query: string, signal?: AbortSignal): Promise<string> {
    const trimmed = query.trim();
    if (!trimmed) return trimmed;
    if (this.customRewriter) {
      try {
        const rewritten = (await this.customRewriter(trimmed, signal)).trim();
        if (rewritten) return rewritten;
      } catch {
        // Fail-open per DeepTutor query_rewrite.py
      }
    }
    return trimmed.replace(/^(please|can you|could you|help me)\s+/i, '').trim();
  }

  private async rerankHits(
    query: string,
    hits: readonly ScoredChunkHit[],
    signal?: AbortSignal,
  ): Promise<readonly ScoredChunkHit[]> {
    if (this.customReranker) {
      try {
        return await this.customReranker(query, hits, signal);
      } catch {
        // Fail-open to lexical cross-scorer
      }
    }
    const qTokens = tokenizeBilingual(query);
    return [...hits]
      .map(hit => {
        const lower = hit.chunk.text.toLowerCase();
        const exactBonus = lower.includes(query.toLowerCase()) ? 0.5 : 0;
        const coverage = qTokens.length > 0
          ? qTokens.filter(t => lower.includes(t)).length / qTokens.length
          : 0;
        return {
          ...hit,
          score: hit.score + exactBonus + coverage * 0.25,
          signals: [...new Set([...hit.signals, 'rerank' as const])],
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  private hasEmbedder(): boolean {
    return Boolean(
      this.customEmbedder
      || (this.embeddingConfig.provider !== 'none' && this.embeddingConfig.endpointUrl),
    );
  }

  private async embedTexts(
    texts: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly (readonly number[])[]> {
    if (this.customEmbedder) {
      return this.customEmbedder(texts, signal);
    }
    const fetcher = this.getFetcher();
    if (!fetcher || !this.embeddingConfig.endpointUrl) return [];
    const response = await fetcher(this.embeddingConfig.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.embeddingConfig.apiKey ? { Authorization: `Bearer ${this.embeddingConfig.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.embeddingConfig.model ?? 'text-embedding-3-small',
        input: texts,
      }),
    });
    if (!response.ok) return [];
    const json = JSON.parse(await response.text()) as { data?: Array<{ embedding: number[] }> };
    return (json.data ?? []).map(item => item.embedding);
  }

  private async queryExternalPipeline(
    pipeline: RagPipelineId,
    originalQuery: string,
    effectiveQuery: string,
    topK: number,
  ): Promise<RagQueryResult> {
    const config = this.externalConfigs.get(pipeline);
    if (!config?.enabled || !config.endpointUrl.trim()) {
      return {
        pipeline,
        originalQuery,
        effectiveQuery,
        hits: [],
        warning: `External RAG pipeline "${pipeline}" is not configured or enabled.`,
      };
    }
    const fetcher = this.getFetcher();
    if (!fetcher) {
      return {
        pipeline,
        originalQuery,
        effectiveQuery,
        hits: [],
        warning: `No HTTP fetch implementation available for "${pipeline}".`,
      };
    }

    const url = pipeline === 'kiwix'
      ? `${config.endpointUrl.replace(/\/+$/, '')}/search?pattern=${encodeURIComponent(effectiveQuery)}&pageLength=${topK}`
      : config.endpointUrl;
    const response = await fetcher(url, {
      method: pipeline === 'kiwix' ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      ...(pipeline === 'kiwix' ? {} : { body: JSON.stringify({ query: effectiveQuery, top_k: topK }) }),
    });
    if (!response.ok) {
      return {
        pipeline,
        originalQuery,
        effectiveQuery,
        hits: [],
        warning: `External pipeline "${pipeline}" returned HTTP ${response.status}.`,
      };
    }

    const raw = await response.text();
    const hits: ScoredChunkHit[] = [];
    try {
      const parsed = JSON.parse(raw) as {
        results?: Array<{ id?: string; title?: string; content?: string; text?: string; score?: number; path?: string }>;
      };
      for (const [idx, item] of (parsed.results ?? []).slice(0, topK).entries()) {
        hits.push({
          chunk: {
            chunkId: item.id ?? `${pipeline}:${idx}`,
            kbId: pipeline,
            documentKey: item.path ?? item.title ?? `${pipeline}-doc-${idx}`,
            sourcePath: item.path ?? item.title ?? pipeline,
            heading: item.title,
            text: item.content ?? item.text ?? '',
          },
          score: typeof item.score === 'number' ? item.score : 1 / (idx + 1),
          signals: ['external'],
        });
      }
    } catch {
      if (raw.trim()) {
        hits.push({
          chunk: {
            chunkId: `${pipeline}:0`,
            kbId: pipeline,
            documentKey: pipeline,
            sourcePath: pipeline,
            text: raw.trim().slice(0, 1000),
          },
          score: 1,
          signals: ['external'],
        });
      }
    }

    return {
      pipeline,
      originalQuery,
      effectiveQuery,
      hits,
    };
  }

  private getFetcher(): FetchLike | undefined {
    return this.fetchImpl ?? (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : undefined);
  }
}
