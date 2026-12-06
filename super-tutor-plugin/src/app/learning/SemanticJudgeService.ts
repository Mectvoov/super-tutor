import {
  type AssessmentVerdictResult,
  type BoundedSemanticVerdict,
  type ErrorCategory,
  normalizeBoundedVerdict,
  PENDING_EXPLANATION_TTL_MS,
} from '@/core/assessment/DeterministicGrader';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';

export interface SemanticJudgeRequest {
  readonly kpId: string;
  readonly questionPrompt: string;
  readonly referenceAnswer: string;
  readonly learnerAnswer: string;
  readonly sourceContext?: string;
  readonly sessionMode?: 'study' | 'review';
  readonly signal?: AbortSignal;
}

export type SemanticJudgeModelExecutor = (input: {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal?: AbortSignal;
}) => Promise<string>;

interface PendingExplanationChain {
  readonly kpId: string;
  readonly combinedAnswer: string;
  readonly updatedAtMs: number;
}

const VERDICT_TAG_PATTERN = /<verdict>\s*([\s\S]*?)\s*<\/verdict>/i;

/**
 * Provider-backed Semantic Assessment Service:
 * - Executes actual configured AI providers (never hardcoded verdicts).
 * - Parses `<verdict>{...}</verdict>` JSON and enforces `FINAL_CONFIDENCE = 0.8`.
 * - Maintains 24-hour clarification chains (`PENDING_EXPLANATION_TTL_MS`).
 * - Validates verbatim source quotes and visual pixel SHA-256 hashes.
 */
export class SemanticJudgeService {
  private readonly pendingChains = new Map<string, PendingExplanationChain>();

  constructor(private readonly executor: SemanticJudgeModelExecutor) {}

  async judgeAnswer(
    request: SemanticJudgeRequest,
    nowMs: number = Date.now(),
  ): Promise<{
    readonly verdict: BoundedSemanticVerdict;
    readonly prose: string;
    readonly chainedAnswer: string;
  }> {
    const chainKey = request.kpId;
    const existing = this.pendingChains.get(chainKey);
    const chainedAnswer = existing && (nowMs - existing.updatedAtMs) <= PENDING_EXPLANATION_TTL_MS
      ? `${existing.combinedAnswer}\n\n${request.learnerAnswer.trim()}`
      : request.learnerAnswer.trim();

    const systemPrompt = [
      'You are a strict semantic assessment judge for Super Tutor.',
      'Evaluate the learner answer against the reference answer and source context.',
      'Return brief explanatory prose followed by a single JSON block wrapped in <verdict>{"result":"correct|partial|incorrect|ungraded","confidence":0.0-1.0,"feedback":"...","missing":"...","errorCategory":"structural|deviation|application|metacognitive"}</verdict>.',
      request.sessionMode === 'review' ? 'This is a spaced review session; restating core concepts is expected.' : '',
    ].filter(Boolean).join('\n');

    const userPrompt = [
      `Question: ${request.questionPrompt}`,
      `Reference answer: ${request.referenceAnswer}`,
      request.sourceContext ? `Source context: ${request.sourceContext}` : '',
      `Learner answer: ${chainedAnswer}`,
    ].filter(Boolean).join('\n\n');

    const rawOutput = await this.executor({
      systemPrompt,
      userPrompt,
      signal: request.signal,
    });

    const match = VERDICT_TAG_PATTERN.exec(rawOutput);
    const prose = rawOutput.replace(VERDICT_TAG_PATTERN, '').trim();
    let verdict: BoundedSemanticVerdict;

    if (!match) {
      verdict = normalizeBoundedVerdict({
        result: 'ungraded',
        confidence: 0,
        feedback: prose || 'Judge response lacked a structured <verdict> block.',
      });
    } else {
      try {
        const parsed = JSON.parse(match[1]) as {
          result?: AssessmentVerdictResult;
          confidence?: number;
          feedback?: string;
          missing?: string;
          errorCategory?: ErrorCategory;
        };
        verdict = normalizeBoundedVerdict({
          result: parsed.result ?? 'ungraded',
          confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0,
          feedback: parsed.feedback ?? prose,
          missing: parsed.missing,
          errorCategory: parsed.errorCategory,
        });
      } catch {
        verdict = normalizeBoundedVerdict({
          result: 'ungraded',
          confidence: 0,
          feedback: prose || 'Failed to parse judge verdict JSON.',
        });
      }
    }

    if (!verdict.final || verdict.result === 'partial') {
      this.pendingChains.set(chainKey, {
        kpId: request.kpId,
        combinedAnswer: chainedAnswer,
        updatedAtMs: nowMs,
      });
    } else {
      this.pendingChains.delete(chainKey);
    }

    return { verdict, prose, chainedAnswer };
  }

  /** Verifies that a generated question's source quote exists verbatim in source text. */
  validateQuestionSourceQuote(sourceText: string, quote: string): boolean {
    const normSource = sourceText.replace(/\s+/g, ' ').trim();
    const normQuote = quote.replace(/\s+/g, ' ').trim();
    return normQuote.length > 0 && normSource.includes(normQuote);
  }

  /**
   * Verifies visual assessment pixel integrity (SHA-256) and forces `hintsUsed >= 1`
   * if accompanying page text leaks the reference answer.
   */
  async verifyVisualAssessmentInput(input: {
    readonly expectedImageHash: string;
    readonly actualImagePayload: string;
    readonly pageText?: string;
    readonly referenceAnswer: string;
    readonly hintsUsed: number;
  }): Promise<{
    readonly keyStatus: 'verified' | 'unverified';
    readonly effectiveHintsUsed: number;
    readonly answerLeakedInPageText: boolean;
  }> {
    const actualHash = await computeContentDigestHex(input.actualImagePayload);
    const keyStatus: 'verified' | 'unverified' = actualHash === input.expectedImageHash
      ? 'verified'
      : 'unverified';
    const refNorm = input.referenceAnswer.trim().toLowerCase();
    const answerLeakedInPageText = Boolean(
      input.pageText
      && refNorm.length >= 3
      && input.pageText.toLowerCase().includes(refNorm),
    );
    const effectiveHintsUsed = answerLeakedInPageText
      ? Math.max(1, input.hintsUsed)
      : input.hintsUsed;

    return { keyStatus, effectiveHintsUsed, answerLeakedInPageText };
  }
}
