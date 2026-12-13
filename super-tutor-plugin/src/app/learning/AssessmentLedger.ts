import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import type {
  AssessmentVerdictResult,
  ErrorCategory,
} from '@/core/assessment/DeterministicGrader';
import type { EvidenceRef } from '@/core/knowledge/EvidenceRef';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import type { VisualTaskType } from '@/core/learning/CurriculumModels';
import type { MasteryAttemptSample } from '@/core/learning/MasteryEngine';

export type AssessmentSurfaceSource = 'mastery_path' | 'practice' | 'reading' | 'flashcard';

export interface LearningEvidenceRecord {
  readonly material?: EvidenceRef;
  readonly questionId?: string;
  readonly evidenceId: string;
  readonly topicId: string;
  readonly kpId: string;
  readonly source: AssessmentSurfaceSource;
  readonly quality: number;
  readonly timestampMs: number;
  readonly sourceRef?: string;
}

export interface QuizAttemptRecord {
  readonly sourceRef?: string;
  readonly attemptId: string;
  readonly topicId: string;
  readonly kpId: string;
  readonly questionId: string;
  readonly questionPrompt: string;
  readonly userAnswer: string;
  readonly referenceAnswer: string;
  readonly result: AssessmentVerdictResult;
  readonly isCorrect: boolean;
  readonly independent: boolean;
  readonly hintsUsed: number;
  readonly visualTaskType?: VisualTaskType;
  readonly keyStatus?: 'verified' | 'unverified';
  readonly voided: boolean;
  readonly repairReason?: string;
  readonly source: AssessmentSurfaceSource;
  readonly linkedApplied: boolean;
  readonly timestampMs: number;
}

export interface ErrorRecordEntry {
  readonly errorId: string;
  readonly attemptId: string;
  readonly topicId: string;
  readonly kpId: string;
  readonly questionId: string;
  readonly category: ErrorCategory;
  readonly userAnswer: string;
  readonly referenceAnswer: string;
  readonly resolved: boolean;
  readonly createdAtMs: number;
}

export interface QuestionBankEntry {
  readonly questionId: string;
  readonly topicId: string;
  readonly kpId: string;
  readonly prompt: string;
  readonly referenceAnswer: string;
  readonly sourceRef?: string;
  readonly wrongCount: number;
  readonly activeInWrongBank: boolean;
  readonly updatedAtMs: number;
}

interface PersistedLedgerSnapshot {
  readonly version: 1;
  readonly attempts: readonly QuizAttemptRecord[];
  readonly evidence: readonly LearningEvidenceRecord[];
  readonly errors: readonly ErrorRecordEntry[];
  readonly questionBank: readonly QuestionBankEntry[];
}

const DEFAULT_LEARNING_ROOT = '.super-tutor/learning';

/**
 * Idempotent Learning Evidence, AssessmentAttempt, QuizAttempt, ErrorRecord,
 * and QuestionBank Ledger with question repair (`void`/`correct`), deterministic
 * mastery replay, and crash-recovery reconciliation (`reconcileLinkedAssessments`).
 */
export class AssessmentLedger {
  private readonly root: string;
  private readonly attempts = new Map<string, QuizAttemptRecord>();
  private readonly evidence: LearningEvidenceRecord[] = [];
  private readonly errors = new Map<string, ErrorRecordEntry>();
  private readonly questionBank = new Map<string, QuestionBankEntry>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    root: string = DEFAULT_LEARNING_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    this.attempts.clear();
    this.evidence.length = 0;
    this.errors.clear();
    this.questionBank.clear();
    const path = `${this.root}/ledger.json`;
    if (!(await this.adapter.exists(path))) return;
    try {
      const parsed = JSON.parse(await this.adapter.read(path)) as PersistedLedgerSnapshot;

      for (const a of parsed.attempts ?? []) this.attempts.set(a.attemptId, a);
      for (const e of parsed.evidence ?? []) this.evidence.push(e);
      for (const err of parsed.errors ?? []) this.errors.set(err.errorId, err);
      for (const q of parsed.questionBank ?? []) this.questionBank.set(q.questionId, q);
    } catch {
      // Preserve clean state on corrupt file
    }
  }

  /**
   * Idempotently records an assessment attempt (computing a deterministic `attemptId`
   * if omitted), captures wrong answers into `ErrorRecord` + `QuestionBank`, and appends
   * `LearningEvidence`.
   */
  async recordAttempt(input: {
    readonly material?: EvidenceRef;
    readonly attemptId?: string;
    readonly topicId: string;
    readonly kpId: string;
    readonly questionId: string;
    readonly questionPrompt: string;
    readonly userAnswer: string;
    readonly referenceAnswer: string;
    readonly result: AssessmentVerdictResult;
    readonly isCorrect: boolean;
    readonly hintsUsed: number;
    readonly independent?: boolean;
    readonly visualTaskType?: VisualTaskType;
    readonly keyStatus?: 'verified' | 'unverified';
    readonly errorCategory?: ErrorCategory;
    readonly source: AssessmentSurfaceSource;
    readonly sourceRef?: string;
    readonly linkedApplied?: boolean;
    readonly timestampMs?: number;
  }): Promise<{ readonly attempt: QuizAttemptRecord; readonly duplicate: boolean }> {
    const timestampMs = input.timestampMs ?? Date.now();
    const attemptId = input.attemptId ?? `att_${(await computeContentDigestHex(
      `${input.topicId}:${input.kpId}:${input.questionId}:${input.userAnswer}:${timestampMs}`,
    )).slice(0, 20)}`;

    const existing = this.attempts.get(attemptId);
    if (existing) {
      return { attempt: existing, duplicate: true };
    }

    const independent = input.independent ?? input.hintsUsed === 0;
    const attempt: QuizAttemptRecord = {
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      attemptId,
      topicId: input.topicId,
      kpId: input.kpId,
      questionId: input.questionId,
      questionPrompt: input.questionPrompt,
      userAnswer: input.userAnswer,
      referenceAnswer: input.referenceAnswer,
      result: input.result,
      isCorrect: input.isCorrect,
      independent,
      hintsUsed: input.hintsUsed,
      ...(input.visualTaskType ? { visualTaskType: input.visualTaskType } : {}),
      ...(input.keyStatus ? { keyStatus: input.keyStatus } : {}),
      voided: false,
      source: input.source,
      linkedApplied: input.linkedApplied ?? input.source === 'mastery_path',
      timestampMs,
    };
    this.attempts.set(attemptId, attempt);

    if (input.result !== 'ungraded') {
      const quality = input.result === 'partial' ? 0.5 : input.isCorrect ? 1.0 : 0.0;
      this.evidence.push({
        ...(input.material ? { material: input.material, questionId: input.questionId } : {}),
        evidenceId: `ev_${attemptId}`,
        topicId: input.topicId,
        kpId: input.kpId,
        source: input.source,
        quality,
        timestampMs,
        ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      });
    }

    // Wrong-answer capture & Question Bank update
    const prevQ = this.questionBank.get(input.questionId);
    if (input.result === 'incorrect') {
      const errorId = `err_${attemptId}`;
      this.errors.set(errorId, {
        errorId,
        attemptId,
        topicId: input.topicId,
        kpId: input.kpId,
        questionId: input.questionId,
        category: input.errorCategory ?? (input.userAnswer.trim() ? 'application' : 'metacognitive'),
        userAnswer: input.userAnswer,
        referenceAnswer: input.referenceAnswer,
        resolved: false,
        createdAtMs: timestampMs,
      });
      this.questionBank.set(input.questionId, {
        questionId: input.questionId,
        topicId: input.topicId,
        kpId: input.kpId,
        prompt: input.questionPrompt,
        referenceAnswer: input.referenceAnswer,
        ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
        wrongCount: (prevQ?.wrongCount ?? 0) + 1,
        activeInWrongBank: true,
        updatedAtMs: timestampMs,
      });
    } else if (input.isCorrect && prevQ) {
      this.questionBank.set(input.questionId, {
        ...prevQ,
        activeInWrongBank: false,
        updatedAtMs: timestampMs,
      });
    }

    await this.persist();
    return { attempt, duplicate: false };
  }

  /**
   * DeepTutor `MasteryRepairQuestionTool` semantics:
   * voids or corrects attempts for a flawed question so mastery & SRS replay cleanly.
   */
  async repairQuestion(input: {
    readonly questionId: string;
    readonly action: 'void' | 'correct';
    readonly newReferenceAnswer?: string;
    readonly reason: string;
  }): Promise<{ readonly affectedAttempts: number }> {
    let affectedAttempts = 0;
    for (const [id, att] of this.attempts.entries()) {
      if (att.questionId !== input.questionId) continue;
      if (input.action === 'void') {
        this.attempts.set(id, { ...att, voided: true, repairReason: input.reason });
      } else {
        this.attempts.set(id, {
          ...att,
          referenceAnswer: input.newReferenceAnswer ?? att.referenceAnswer,
          result: 'correct',
          isCorrect: true,
          repairReason: input.reason,
        });
      }
      affectedAttempts += 1;
    }

    for (const [errId, err] of this.errors.entries()) {
      if (err.questionId === input.questionId) {
        this.errors.set(errId, { ...err, resolved: true });
      }
    }

    const q = this.questionBank.get(input.questionId);
    if (q) {
      this.questionBank.set(input.questionId, {
        ...q,
        ...(input.newReferenceAnswer ? { referenceAnswer: input.newReferenceAnswer } : {}),
        activeInWrongBank: false,
        updatedAtMs: Date.now(),
      });
    }

    await this.persist();
    return { affectedAttempts };
  }

  /** Crash-recovery reconciliation for attempts with `linkedApplied === false`. */
  async reconcileLinkedAssessments(
    applyLinked: (attempt: QuizAttemptRecord) => Promise<void> | void,
  ): Promise<number> {
    let reconciled = 0;
    for (const [id, att] of this.attempts.entries()) {
      if (att.linkedApplied || att.voided) continue;
      await applyLinked(att);
      this.attempts.set(id, { ...att, linkedApplied: true });
      reconciled += 1;
    }
    if (reconciled > 0) await this.persist();
    return reconciled;
  }

  getMasterySamples(topicId: string, kpId?: string): MasteryAttemptSample[] {
    return [...this.attempts.values()]
      .filter(a => a.topicId === topicId && (!kpId || a.kpId === kpId))
      .sort((a, b) => a.timestampMs - b.timestampMs)
      .map(a => ({
        attemptId: a.attemptId,
        kpId: a.kpId,
        isCorrect: a.isCorrect,
        result: a.result,
        independent: a.independent,
        hintsUsed: a.hintsUsed,
        voided: a.voided,
        visualTaskType: a.visualTaskType,
        keyStatus: a.keyStatus,
        timestampMs: a.timestampMs,
      }));
  }

  listErrors(topicId?: string): ErrorRecordEntry[] {
    return [...this.errors.values()]
      .filter(e => !topicId || e.topicId === topicId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  listQuestionBank(onlyWrong = false): QuestionBankEntry[] {
    return [...this.questionBank.values()]
      .filter(q => !onlyWrong || q.activeInWrongBank)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  listEvidence(topicId?: string): LearningEvidenceRecord[] {
    return this.evidence.filter(e => !topicId || e.topicId === topicId);
  }

  private async persist(): Promise<void> {
    const path = `${this.root}/ledger.json`;
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    const snapshot: PersistedLedgerSnapshot = {
      version: 1,
      attempts: [...this.attempts.values()],
      evidence: [...this.evidence],
      errors: [...this.errors.values()],
      questionBank: [...this.questionBank.values()],
    };
    await this.adapter.write(path, JSON.stringify(snapshot, null, 2));
  }
}
