import { describe, expect, it, vi } from 'vitest';

import { DocumentParserService } from '@/app/knowledge/DocumentParserService';
import { KnowledgeBaseManager } from '@/app/knowledge/KnowledgeBaseManager';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  isRagRetrievableKbType,
  KNOWLEDGE_BASE_TYPES,
  PARSER_ENGINE_IDS,
} from '@/core/knowledge/KnowledgeBaseTypes';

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

describe('Phase 3.4 KnowledgeBaseManager & 7 DocumentParser Engines', () => {
  it('exposes all 9 KB types and all 7 parser engines with explicit capability reporting, cache, sidecar call, and clean delete', async () => {
    const adapter = createMemAdapter();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ markdown: '# Parsed by MinerU\n\nEquation $E=mc^2$.', pageCount: 2 }),
    }));
    const parser = new DocumentParserService(adapter, fetchMock);
    const manager = new KnowledgeBaseManager(adapter, parser);

    // All 9 KB types classified correctly
    expect(KNOWLEDGE_BASE_TYPES).toHaveLength(9);
    expect(isRagRetrievableKbType('indexed')).toBe(true);
    expect(isRagRetrievableKbType('kiwix')).toBe(true);
    expect(isRagRetrievableKbType('obsidian')).toBe(false);
    expect(isRagRetrievableKbType('marginnote4')).toBe(false);

    // All 7 parser engines reported explicitly
    const engines = parser.listEngines();
    expect(engines.map(e => e.engine)).toEqual([...PARSER_ENGINE_IDS]);
    expect(engines.find(e => e.engine === 'text_only')?.available).toBe(true);
    expect(engines.find(e => e.engine === 'mineru')?.available).toBe(false);

    // Unsupported format reports requires_engine explicitly (never silently dropped)
    const unconfigured = await parser.parse({
      documentKey: 'doc-docx',
      filename: 'lecture.docx',
      content: 'binary-docx',
    });
    expect(unconfigured.status).toBe('requires_engine');
    expect(unconfigured.warningOrError).toMatch(/docling|markitdown/i);

    // Configure MinerU sidecar and verify parse + cache hit
    parser.configureSidecar({
      engine: 'mineru',
      endpointUrl: 'http://127.0.0.1:8787/parse',
      enabled: true,
    });
    const parsed1 = await parser.parse({
      documentKey: 'pdf-1',
      filename: 'paper.pdf',
      content: '%PDF-1.7 raw bytes',
      preferredEngine: 'mineru',
    });
    expect(parsed1.status).toBe('ok');
    expect(parsed1.fromCache).toBe(false);
    expect(parsed1.pageCount).toBe(2);

    const parsed2 = await parser.parse({
      documentKey: 'pdf-1',
      filename: 'paper.pdf',
      content: '%PDF-1.7 raw bytes',
      preferredEngine: 'mineru',
    });
    expect(parsed2.fromCache).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Admin KB enforces read-only guard
    await manager.createKnowledgeBase({ id: 'admin-kb', name: 'Admin KB', type: 'indexed', owner: 'admin' });
    await expect(
      manager.ingestDocument({
        kbId: 'admin-kb',
        documentKey: 'd1',
        title: 'Blocked',
        sourcePath: 'blocked.md',
        content: 'hello',
      }),
    ).rejects.toThrow(/read-only/i);

    // User KB ingestion, versioning, and atomic removeDocument cleanup
    await manager.createKnowledgeBase({ id: 'course-kb', name: 'Linear Algebra', type: 'indexed' });
    const removedEvents: string[] = [];
    manager.onDocumentRemoved((kbId, key) => removedEvents.push(`${kbId}:${key}`));

    await manager.ingestDocument({
      kbId: 'course-kb',
      documentKey: 'ch1',
      title: 'Chapter 1',
      sourcePath: 'chapter1.md',
      content: '# Chapter 1\n\nVector spaces and subspaces.\n\nLinear independence.',
    });
    expect(manager.getChunks('course-kb')).toHaveLength(1);
    expect(manager.getKnowledgeBase('course-kb')?.indexVersion).toBe(2);

    await manager.removeDocument('course-kb', 'ch1');
    expect(manager.getChunks('course-kb')).toHaveLength(0);
    expect(removedEvents).toEqual(['course-kb:ch1']);
  });
});
