import type { ScoredChunkHit } from './Bm25RrfRetriever';

export interface NormalizedCropBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type EvidenceKind = 'markdown_paragraph' | 'pdf_page' | 'visual_crop' | 'kb_chunk';

export interface EvidenceRef {
  readonly evidenceId: string;
  readonly kind: EvidenceKind;
  readonly kbId: string;
  readonly documentKey: string;
  readonly sourcePath: string;
  readonly contentDigest?: string;
  readonly heading?: string;
  readonly paragraphIndex?: number;
  /** 1-based physical PDF page number when grounded in a PDF. */
  readonly pageIndex?: number;
  readonly crop?: NormalizedCropBox;
  readonly excerpt: string;
  readonly obsidianLinkText: string;
}

export interface EvidenceVerificationResult {
  readonly evidenceId: string;
  readonly sourcePath: string;
  readonly status: 'valid' | 'stale' | 'deleted' | 'unverifiable';
  readonly currentDigest?: string;
  readonly expectedDigest?: string;
  readonly reason?: string;
}

export function clampCropBox(crop: NormalizedCropBox): NormalizedCropBox {
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  return {
    x: clamp(crop.x),
    y: clamp(crop.y),
    width: clamp(crop.width),
    height: clamp(crop.height),
  };
}

export function buildObsidianNavigationTarget(input: {
  readonly sourcePath: string;
  readonly heading?: string;
  readonly pageIndex?: number;
  readonly selection?: string;
}): string {
  if (input.pageIndex !== undefined && input.pageIndex >= 1 && input.sourcePath.toLowerCase().endsWith('.pdf')) {
    const cleanSel = input.selection?.trim();
    if (cleanSel && /^[0-9.,]+$/.test(cleanSel)) {
      return `${input.sourcePath}#page=${input.pageIndex}&selection=${cleanSel}`;
    }
    return `${input.sourcePath}#page=${input.pageIndex}`;
  }
  if (input.heading && input.heading.trim()) {
    return `${input.sourcePath}#${input.heading.trim()}`;
  }
  return input.sourcePath;
}

export function buildEvidenceRefFromHit(hit: ScoredChunkHit): EvidenceRef {
  const { chunk } = hit;
  const isPdf = chunk.sourcePath.toLowerCase().endsWith('.pdf') || chunk.pageIndex !== undefined;
  const kind: EvidenceKind = isPdf
    ? 'pdf_page'
    : chunk.paragraphIndex !== undefined
      ? 'markdown_paragraph'
      : 'kb_chunk';

  const obsidianLinkText = buildObsidianNavigationTarget({
    sourcePath: chunk.sourcePath,
    heading: chunk.heading,
    pageIndex: chunk.pageIndex,
  });

  return {
    evidenceId: `src:${chunk.chunkId}`,
    kind,
    kbId: chunk.kbId,
    documentKey: chunk.documentKey,
    sourcePath: chunk.sourcePath,
    ...(chunk.contentDigest ? { contentDigest: chunk.contentDigest } : {}),
    ...(chunk.heading ? { heading: chunk.heading } : {}),
    ...(chunk.paragraphIndex !== undefined ? { paragraphIndex: chunk.paragraphIndex } : {}),
    ...(chunk.pageIndex !== undefined ? { pageIndex: chunk.pageIndex } : {}),
    excerpt: chunk.text.slice(0, 320),
    obsidianLinkText,
  };
}

export function formatEvidenceCitation(ref: EvidenceRef): string {
  if (ref.pageIndex !== undefined) {
    return `[${ref.sourcePath} p.${ref.pageIndex}]`;
  }
  if (ref.heading) {
    return `[[${ref.sourcePath}#${ref.heading}]]`;
  }
  return `[[${ref.sourcePath}]]`;
}
