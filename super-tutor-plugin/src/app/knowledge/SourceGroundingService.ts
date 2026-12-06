import type { ScoredChunkHit } from '@/core/knowledge/Bm25RrfRetriever';
import {
  buildEvidenceRefFromHit,
  buildObsidianNavigationTarget,
  clampCropBox,
  type EvidenceRef,
  type EvidenceVerificationResult,
  type NormalizedCropBox,
} from '@/core/knowledge/EvidenceRef';

import type { KnowledgeBaseManager } from './KnowledgeBaseManager';
import type { ObsidianVaultSource } from './ObsidianVaultSource';

/**
 * Verifiable source grounding registry:
 * - Produces Markdown paragraph, PDF physical-page, and visual crop `EvidenceRef`s.
 * - Verifies content digests against Obsidian Vault & KnowledgeBaseManager (detecting valid, stale, and deleted sources).
 * - Resolves original Obsidian navigation targets (`path#heading`, `file.pdf#page=N`).
 */
export class SourceGroundingService {
  private readonly evidenceById = new Map<string, EvidenceRef>();

  constructor(
    private readonly vaultSource?: ObsidianVaultSource,
    private readonly kbManager?: KnowledgeBaseManager,
  ) {}

  registerHit(hit: ScoredChunkHit): EvidenceRef {
    const ref = buildEvidenceRefFromHit(hit);
    this.evidenceById.set(ref.evidenceId, ref);
    return ref;
  }

  registerVisualEvidence(input: {
    readonly evidenceId: string;
    readonly kbId: string;
    readonly documentKey: string;
    readonly sourcePath: string;
    readonly pageIndex: number;
    readonly crop: NormalizedCropBox;
    readonly contentDigest?: string;
    readonly excerpt: string;
  }): EvidenceRef {
    const ref: EvidenceRef = {
      evidenceId: input.evidenceId.startsWith('src:') ? input.evidenceId : `src:${input.evidenceId}`,
      kind: 'visual_crop',
      kbId: input.kbId,
      documentKey: input.documentKey,
      sourcePath: input.sourcePath,
      pageIndex: input.pageIndex,
      crop: clampCropBox(input.crop),
      ...(input.contentDigest ? { contentDigest: input.contentDigest } : {}),
      excerpt: input.excerpt,
      obsidianLinkText: buildObsidianNavigationTarget({
        sourcePath: input.sourcePath,
        pageIndex: input.pageIndex,
      }),
    };
    this.evidenceById.set(ref.evidenceId, ref);
    return ref;
  }

  getEvidence(evidenceId: string): EvidenceRef | undefined {
    return this.evidenceById.get(evidenceId);
  }

  listEvidence(): EvidenceRef[] {
    return [...this.evidenceById.values()];
  }

  async verifyEvidence(refOrId: EvidenceRef | string): Promise<EvidenceVerificationResult> {
    const ref = typeof refOrId === 'string' ? this.evidenceById.get(refOrId) : refOrId;
    if (!ref) {
      return {
        evidenceId: typeof refOrId === 'string' ? refOrId : 'unknown',
        sourcePath: '',
        status: 'deleted',
        reason: 'Evidence reference not found in registry.',
      };
    }

    // 1. Check Obsidian Vault source first if applicable
    if (this.vaultSource && (ref.kbId === 'obsidian-vault' || ref.sourcePath.endsWith('.md'))) {
      const check = await this.vaultSource.verifyNoteSource(ref.sourcePath, ref.contentDigest);
      if (check.status === 'valid') {
        return {
          evidenceId: ref.evidenceId,
          sourcePath: ref.sourcePath,
          status: 'valid',
          currentDigest: check.currentDigest,
          expectedDigest: ref.contentDigest,
        };
      }
      if (check.status === 'stale') {
        return {
          evidenceId: ref.evidenceId,
          sourcePath: ref.sourcePath,
          status: 'stale',
          currentDigest: check.currentDigest,
          expectedDigest: ref.contentDigest,
          reason: 'Source note was modified after this citation was created.',
        };
      }
      if (check.status === 'deleted' && ref.kbId === 'obsidian-vault') {
        return {
          evidenceId: ref.evidenceId,
          sourcePath: ref.sourcePath,
          status: 'deleted',
          expectedDigest: ref.contentDigest,
          reason: 'Source note no longer exists in the vault.',
        };
      }
    }

    // 2. Check KnowledgeBaseManager document digest
    if (this.kbManager) {
      const kb = this.kbManager.getKnowledgeBase(ref.kbId);
      if (kb) {
        const doc = kb.documents[ref.documentKey];
        if (!doc) {
          return {
            evidenceId: ref.evidenceId,
            sourcePath: ref.sourcePath,
            status: 'deleted',
            expectedDigest: ref.contentDigest,
            reason: 'Document was removed from the knowledge base.',
          };
        }
        if (ref.contentDigest && doc.contentDigest !== ref.contentDigest) {
          return {
            evidenceId: ref.evidenceId,
            sourcePath: ref.sourcePath,
            status: 'stale',
            currentDigest: doc.contentDigest,
            expectedDigest: ref.contentDigest,
            reason: 'Knowledge base document digest changed since citation capture.',
          };
        }
        return {
          evidenceId: ref.evidenceId,
          sourcePath: ref.sourcePath,
          status: 'valid',
          currentDigest: doc.contentDigest,
          expectedDigest: ref.contentDigest,
        };
      }
    }

    return {
      evidenceId: ref.evidenceId,
      sourcePath: ref.sourcePath,
      status: 'unverifiable',
      expectedDigest: ref.contentDigest,
      reason: 'Source belongs to an external or unindexed provider.',
    };
  }
}
