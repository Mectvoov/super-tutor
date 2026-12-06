import {
  type ParsedDocumentChunk,
  type ParsedDocumentResult,
  PARSER_ENGINE_IDS,
  type ParserEngineId,
  type ParserEngineStatus,
  type ParserSidecarConfig,
} from '@/core/knowledge/KnowledgeBaseTypes';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';

import type { MemoryFileAdapter } from '../memory/MemoryTraceStore';

const TEXT_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'csv', 'tsv',
  'html', 'htm', 'xml', 'tex', 'ts', 'js', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'h',
]);

const ENGINE_METADATA: Record<ParserEngineId, {
  readonly mode: 'native' | 'sidecar' | 'external';
  readonly extensions: readonly string[];
  readonly note: string;
}> = {
  text_only: {
    mode: 'native',
    extensions: [...TEXT_EXTENSIONS, 'pdf'],
    note: 'Built-in zero-dependency text/Markdown/code parser with basic PDF text extraction.',
  },
  mineru: {
    mode: 'sidecar',
    extensions: ['pdf', 'png', 'jpg', 'jpeg'],
    note: 'Opt-in MinerU sidecar for layout-aware PDF, LaTeX, and table parsing.',
  },
  docling: {
    mode: 'sidecar',
    extensions: ['pdf', 'docx', 'pptx', 'xlsx', 'html', 'epub'],
    note: 'Opt-in Docling sidecar for PDF and Office documents.',
  },
  markitdown: {
    mode: 'sidecar',
    extensions: ['pdf', 'docx', 'pptx', 'xlsx', 'html', 'epub', 'csv'],
    note: 'Opt-in MarkItDown sidecar converting Office/PDF documents to Markdown.',
  },
  pymupdf4llm: {
    mode: 'sidecar',
    extensions: ['pdf'],
    note: 'Opt-in external PyMuPDF4LLM sidecar (never bundled in MIT plugin).',
  },
  liteparse: {
    mode: 'sidecar',
    extensions: ['pdf', 'docx', 'epub'],
    note: 'Opt-in LiteParse lightweight sidecar parser.',
  },
  tika: {
    mode: 'external',
    extensions: ['pdf', 'docx', 'pptx', 'xlsx', 'epub', 'rtf', 'odt', 'html'],
    note: 'Opt-in external Apache Tika HTTP server.',
  },
};

export interface DocumentParseInput {
  readonly documentKey: string;
  readonly filename: string;
  readonly content: string | Uint8Array;
  readonly preferredEngine?: ParserEngineId;
  readonly chunkSize?: number;
  readonly chunkOverlap?: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}>;

const DEFAULT_CACHE_ROOT = '.super-tutor/indexes/parse-cache';

function getFileExtension(filename: string): string {
  const parts = filename.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts printable text runs from raw PDF bytes when no external PDF sidecar is configured,
 * preserving form-feed / page boundaries when present.
 */
function extractBasicPdfText(raw: string): { text: string; pageCount: number } {
  const pageMatches = raw.match(/\/Type\s*\/Page\b/g);
  const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1);
  // Extract parenthesized PDF text strings `( ... ) Tj` / `TJ` if present, else fallback to readable text
  const tjChunks: string[] = [];
  const tjPattern = /\(([^()]{2,400})\)\s*Tj/g;
  let match: RegExpExecArray | null = tjPattern.exec(raw);
  while (match !== null) {
    tjChunks.push(match[1].replace(/\\([()\\])/g, '$1'));
    match = tjPattern.exec(raw);
  }
  if (tjChunks.length > 0) {
    return { text: tjChunks.join('\n'), pageCount };
  }
  if (!raw.startsWith('%PDF-')) {
    return { text: raw, pageCount };
  }
  return { text: '', pageCount };
}

/**
 * Splits parsed text into heading/paragraph-aware overlapping chunks (~512 chars default)
 * with character offsets and optional page indices.
 */
export function chunkParsedDocument(
  documentKey: string,
  fullText: string,
  options: { readonly chunkSize?: number; readonly chunkOverlap?: number } = {},
): ParsedDocumentChunk[] {
  const chunkSize = Math.max(100, options.chunkSize ?? 512);
  const chunkOverlap = Math.min(Math.floor(chunkSize / 2), Math.max(0, options.chunkOverlap ?? 50));
  const pages = fullText.split('\f');
  const chunks: ParsedDocumentChunk[] = [];
  let globalOffset = 0;
  let chunkIdx = 0;

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
    const pageText = pages[pageIdx];
    const paragraphs = pageText.split(/\n{2,}/);
    let currentHeading: string | undefined;
    let buffer = '';
    let bufferStart = globalOffset;
    let paragraphIdx = 0;

    const flush = (endOffset: number): void => {
      const cleaned = buffer.trim();
      if (!cleaned) return;
      chunks.push({
        chunkId: `${documentKey}#c${chunkIdx}`,
        documentKey,
        index: chunkIdx,
        text: cleaned,
        ...(currentHeading ? { heading: currentHeading } : {}),
        paragraphIndex: paragraphIdx,
        ...(pages.length > 1 ? { pageIndex: pageIdx + 1 } : {}),
        charStart: bufferStart,
        charEnd: endOffset,
      });
      chunkIdx += 1;
    };

    for (const para of paragraphs) {
      const trimmed = para.trim();
      const paraLen = para.length + 2;
      if (trimmed.startsWith('#')) {
        currentHeading = trimmed.replace(/^#+\s*/, '').trim();
      }
      if (!trimmed) {
        globalOffset += paraLen;
        continue;
      }
      if (buffer.length + trimmed.length + 2 > chunkSize && buffer.length > 0) {
        flush(globalOffset);
        const overlapText = chunkOverlap > 0 ? buffer.slice(-chunkOverlap) : '';
        buffer = overlapText ? `${overlapText}\n\n${trimmed}` : trimmed;
        bufferStart = Math.max(0, globalOffset - overlapText.length);
      } else {
        if (!buffer) bufferStart = globalOffset;
        buffer = buffer ? `${buffer}\n\n${trimmed}` : trimmed;
      }
      paragraphIdx += 1;
      globalOffset += paraLen;
    }

    flush(globalOffset);
  }

  return chunks;
}

/**
 * Multi-engine document parser supporting all 7 DeepTutor engines (`text_only`, `mineru`,
 * `docling`, `markitdown`, `pymupdf4llm`, `liteparse`, `tika`) with a shared content-hashed
 * parse cache. Never silently excludes unsupported formats or unconfigured engines.
 */
export class DocumentParserService {
  private readonly sidecars = new Map<ParserEngineId, ParserSidecarConfig>();
  private readonly cacheRoot: string;

  constructor(
    private readonly adapter?: MemoryFileAdapter,
    private readonly fetchImpl?: FetchLike,
    cacheRoot: string = DEFAULT_CACHE_ROOT,
  ) {
    this.cacheRoot = cacheRoot.replace(/\/+$/, '');
  }

  configureSidecar(config: ParserSidecarConfig): void {
    this.sidecars.set(config.engine, config);
  }

  listEngines(): ParserEngineStatus[] {
    return PARSER_ENGINE_IDS.map((engine) => {
      const meta = ENGINE_METADATA[engine];
      const sidecar = this.sidecars.get(engine);
      const available = engine === 'text_only'
        ? true
        : Boolean(sidecar?.enabled && sidecar.endpointUrl.trim());
      return {
        engine,
        mode: meta.mode,
        available,
        supportedExtensions: meta.extensions,
        note: meta.note,
      };
    });
  }

  async parse(input: DocumentParseInput): Promise<ParsedDocumentResult> {
    const rawString = typeof input.content === 'string'
      ? input.content
      : new TextDecoder('utf-8', { fatal: false }).decode(input.content);
    const contentDigest = await computeContentDigestHex(rawString);
    const engine: ParserEngineId = input.preferredEngine ?? 'text_only';

    // Check shared content-hashed parse cache
    const cached = await this.readCache(contentDigest, engine);
    if (cached) {
      return { ...cached, documentKey: input.documentKey, fromCache: true };
    }

    // Dispatch to configured external/sidecar parser if requested
    if (engine !== 'text_only') {
      const sidecar = this.sidecars.get(engine);
      if (!sidecar?.enabled || !sidecar.endpointUrl.trim()) {
        return {
          status: 'requires_engine',
          engineUsed: engine,
          documentKey: input.documentKey,
          contentDigest,
          fullText: '',
          chunks: [],
          fromCache: false,
          warningOrError: `Parser engine "${engine}" is not configured or enabled. Configure its sidecar/server endpoint or use "text_only".`,
        };
      }
      return this.parseViaSidecar(sidecar, input, rawString, contentDigest);
    }

    // Native text_only parser
    const ext = getFileExtension(input.filename);
    let fullText = rawString;
    let pageCount: number | undefined;

    if (ext === 'html' || ext === 'htm') {
      fullText = stripHtmlTags(rawString);
    } else if (ext === 'pdf') {
      const extracted = extractBasicPdfText(rawString);
      fullText = extracted.text;
      pageCount = extracted.pageCount;
      if (!fullText.trim()) {
        return {
          status: 'requires_engine',
          engineUsed: 'text_only',
          documentKey: input.documentKey,
          contentDigest,
          fullText: '',
          chunks: [],
          pageCount,
          fromCache: false,
          warningOrError: 'Binary/scanned PDF contains no directly extractable text runs; configure a PDF sidecar (mineru, docling, markitdown, liteparse, tika, or pymupdf4llm).',
        };
      }
    } else if (ext && !TEXT_EXTENSIONS.has(ext)) {
      return {
        status: 'requires_engine',
        engineUsed: 'text_only',
        documentKey: input.documentKey,
        contentDigest,
        fullText: '',
        chunks: [],
        fromCache: false,
        warningOrError: `Format ".${ext}" requires a configured document parser sidecar (docling, markitdown, liteparse, or tika).`,
      };
    }

    const chunks = chunkParsedDocument(input.documentKey, fullText, {
      chunkSize: input.chunkSize,
      chunkOverlap: input.chunkOverlap,
    });
    const result: ParsedDocumentResult = {
      status: 'ok',
      engineUsed: 'text_only',
      documentKey: input.documentKey,
      contentDigest,
      fullText,
      chunks,
      ...(pageCount !== undefined ? { pageCount } : {}),
      fromCache: false,
    };
    await this.writeCache(contentDigest, engine, result);
    return result;
  }

  private async parseViaSidecar(
    sidecar: ParserSidecarConfig,
    input: DocumentParseInput,
    rawString: string,
    contentDigest: string,
  ): Promise<ParsedDocumentResult> {
    const fetcher = this.fetchImpl ?? (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : undefined);
    if (!fetcher) {
      return {
        status: 'error',
        engineUsed: sidecar.engine,
        documentKey: input.documentKey,
        contentDigest,
        fullText: '',
        chunks: [],
        fromCache: false,
        warningOrError: `No HTTP fetch implementation available for sidecar "${sidecar.engine}".`,
      };
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(sidecar.apiKey ? { Authorization: `Bearer ${sidecar.apiKey}` } : {}),
      };
      const response = await fetcher(sidecar.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          engine: sidecar.engine,
          filename: input.filename,
          content: rawString,
        }),
      });
      if (!response.ok) {
        return {
          status: 'error',
          engineUsed: sidecar.engine,
          documentKey: input.documentKey,
          contentDigest,
          fullText: '',
          chunks: [],
          fromCache: false,
          warningOrError: `Sidecar "${sidecar.engine}" returned HTTP ${response.status}.`,
        };
      }
      const bodyText = await response.text();
      let fullText = bodyText;
      let pageCount: number | undefined;
      try {
        const json = JSON.parse(bodyText) as { text?: string; markdown?: string; pageCount?: number };
        fullText = json.markdown ?? json.text ?? bodyText;
        if (typeof json.pageCount === 'number') pageCount = json.pageCount;
      } catch {
        // Plain text / Markdown response (e.g. Tika)
      }
      const chunks = chunkParsedDocument(input.documentKey, fullText, {
        chunkSize: input.chunkSize,
        chunkOverlap: input.chunkOverlap,
      });
      const result: ParsedDocumentResult = {
        status: 'ok',
        engineUsed: sidecar.engine,
        documentKey: input.documentKey,
        contentDigest,
        fullText,
        chunks,
        ...(pageCount !== undefined ? { pageCount } : {}),
        fromCache: false,
      };
      await this.writeCache(contentDigest, sidecar.engine, result);
      return result;
    } catch (error) {
      return {
        status: 'error',
        engineUsed: sidecar.engine,
        documentKey: input.documentKey,
        contentDigest,
        fullText: '',
        chunks: [],
        fromCache: false,
        warningOrError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private getCachePath(digest: string, engine: ParserEngineId): string {
    return `${this.cacheRoot}/${engine}_${digest}.json`;
  }

  private async readCache(digest: string, engine: ParserEngineId): Promise<ParsedDocumentResult | null> {
    if (!this.adapter) return null;
    const path = this.getCachePath(digest, engine);
    if (!(await this.adapter.exists(path))) return null;
    try {
      return JSON.parse(await this.adapter.read(path)) as ParsedDocumentResult;
    } catch {
      return null;
    }
  }

  private async writeCache(digest: string, engine: ParserEngineId, result: ParsedDocumentResult): Promise<void> {
    if (!this.adapter) return;
    const path = this.getCachePath(digest, engine);
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify(result));
  }
}
