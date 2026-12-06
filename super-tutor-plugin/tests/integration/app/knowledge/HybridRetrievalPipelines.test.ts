import { describe, expect, it, vi } from 'vitest';

import { DocumentParserService } from '@/app/knowledge/DocumentParserService';
import { HybridRetrievalService } from '@/app/knowledge/HybridRetrievalService';
import { KnowledgeBaseManager } from '@/app/knowledge/KnowledgeBaseManager';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { RAG_PIPELINE_IDS } from '@/core/knowledge/Bm25RrfRetriever';

function createMemAdapter(): MemoryFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p) => files.has(p),
    read: async (p) => {
      const val = files.get(p);
      if (val === undefined) throw new Error(`ENOENT: ${p}`);
      return val;
    },
    write: async (p, content) => { files.set(p, content); },
    mkdir: async () => undefined,
    remove: async (p) => { files.delete(p); },
  };
}

describe('Phase 3.5 HybridRetrievalService (all 9 RAG pipelines)', () => {
  it('supports all 9 pipelines, BM25+Vector+RRF, scoped retrieval, query rewrite, rerank, graph boost, pageindex tree, external connectors, and clean deletion', async () => {
    const adapter = createMemAdapter();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        results: [{ id: 'ext-1', title: 'External Spectral Note', content: 'External LightRAG hit', score: 0.92 }],
      }),
    }));
    const parser = new DocumentParserService(adapter, fetchMock);
    const kbManager = new KnowledgeBaseManager(adapter, parser);
    const rag = new HybridRetrievalService(kbManager, fetchMock);

    // All 9 DeepTutor pipelines registered
    const pipelines = rag.listPipelines();
    expect(pipelines.map(p => p.id)).toEqual([...RAG_PIPELINE_IDS]);
    expect(pipelines).toHaveLength(9);

    // Deterministic 3-dim embedding provider
    await rag.configureEmbedding(
      { provider: 'sidecar', model: 'test-embed', dimensions: 3 },
      async (texts) => texts.map(t => {
        const lower = t.toLowerCase();
        return [
          lower.includes('eigenvalue') || lower.includes('特征值') ? 1 : 0.1,
          lower.includes('spectral') ? 1 : 0.1,
          lower.includes('svd') ? 1 : 0.1,
        ];
      }),
    );

    await kbManager.createKnowledgeBase({ id: 'math', name: 'Math', type: 'indexed' });
    await kbManager.ingestDocument({
      kbId: 'math',
      documentKey: 'eigen.md',
      title: 'Eigenvalues',
      sourcePath: 'Math/eigen.md',
      content: '# Eigenvalues\n\nEigenvalue decomposition and 特征值分解 connect linear maps to diagonal form.',
    });
    await kbManager.ingestDocument({
      kbId: 'math',
      documentKey: 'svd.md',
      title: 'SVD',
      sourcePath: 'Math/svd.md',
      content: '# SVD\n\nSingular value decomposition works on rectangular matrices.',
    });
    await rag.syncKnowledgeBase('math');

    // 1. LlamaIndex hybrid BM25 + Vector + RRF + query rewrite + rerank (bilingual)
    const hybridRes = await rag.query({
      query: 'please explain 特征值 eigenvalue',
      pipeline: 'llamaindex',
      kbIds: ['math'],
      enableQueryRewrite: true,
      enableRerank: true,
    });
    expect(hybridRes.effectiveQuery).toBe('explain 特征值 eigenvalue');
    expect(hybridRes.hits[0]?.chunk.documentKey).toBe('eigen.md');
    expect(hybridRes.hits[0]?.signals).toContain('bm25');
    expect(hybridRes.hits[0]?.signals).toContain('vector');

    // 2. Document-scoped retrieval
    const scopedRes = await rag.query({
      query: 'decomposition',
      pipeline: 'llamaindex',
      kbIds: ['math'],
      scopedDocumentKeys: ['svd.md'],
    });
    expect(scopedRes.hits.every(h => h.chunk.documentKey === 'svd.md')).toBe(true);

    // 3. PageIndex-OSS tree navigation
    const treeRes = await rag.query({
      query: 'SVD',
      pipeline: 'pageindex_oss',
      kbIds: ['math'],
    });
    expect(treeRes.treeNodes?.length).toBeGreaterThan(0);
    expect(treeRes.hits[0]?.signals).toContain('tree');

    // 4. LightRAG / GraphRAG neighborhood boost
    await rag.indexChunks('graph-kb', [
      { chunkId: 'g1', kbId: 'graph-kb', documentKey: 'A.md', sourcePath: 'A.md', text: 'Eigenvalues intro', links: ['B'] },
      { chunkId: 'g2', kbId: 'graph-kb', documentKey: 'B.md', sourcePath: 'B.md', text: 'Orthogonal basis theorem' },
    ]);
    const lightRes = await rag.query({ query: 'Eigenvalues', pipeline: 'lightrag', kbIds: ['graph-kb'] });
    expect(lightRes.hits.some(h => h.chunk.documentKey === 'B.md')).toBe(true);

    // 5. External pipeline unconfigured warning vs configured HTTP execution
    const unconf = await rag.query({ query: 'spectral', pipeline: 'kiwix' });
    expect(unconf.warning).toMatch(/not configured/i);

    rag.configureExternalPipeline({
      pipeline: 'lightrag_server',
      endpointUrl: 'http://127.0.0.1:9621/query',
      enabled: true,
    });
    const extRes = await rag.query({ query: 'spectral', pipeline: 'lightrag_server' });
    expect(extRes.hits[0]?.chunk.text).toBe('External LightRAG hit');

    // 6. Document removal cleans up index immediately (no stale vectors/chunks)
    await kbManager.removeDocument('math', 'eigen.md');
    const afterRemove = await rag.query({ query: 'eigenvalue', pipeline: 'llamaindex', kbIds: ['math'] });
    expect(afterRemove.hits.some(h => h.chunk.documentKey === 'eigen.md')).toBe(false);
  });
});
