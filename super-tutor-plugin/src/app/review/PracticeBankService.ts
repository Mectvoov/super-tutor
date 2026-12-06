import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  createInitialSm2State,
  scheduleSm2Review,
  type Sm2Rating,
  type Sm2ReviewState,
} from '@/core/review/Sm2Scheduler';

export interface PracticeQuestionItem {
  readonly questionId: string;
  readonly topicId?: string;
  readonly kpId?: string;
  readonly prompt: string;
  readonly referenceAnswer: string;
  readonly sm2: Sm2ReviewState;
  readonly capturedFromWrongAnswer: boolean;
  readonly reviewedCount: number;
}

export interface PracticeReviewHistoryEntry {
  readonly questionId: string;
  readonly rating: Sm2Rating;
  readonly objectiveCorrect?: boolean;
  readonly timestampMs: number;
}

export interface PracticeAnalyticsSummary {
  readonly totalQuestions: number;
  readonly dueNow: number;
  readonly totalReviews: number;
  readonly passRate: number;
  readonly averageEase: number;
}

const DEFAULT_LEARNING_ROOT = '.super-tutor/learning';

/**
 * Engine B runtime store: Practice & Question Bank SM-2 sessions, wrong-answer capture
 * (`+24h`), release-on-judge-correct, due queues, review history, and practice analytics.
 */
export class PracticeBankService {
  private readonly root: string;
  private readonly items = new Map<string, PracticeQuestionItem>();
  private readonly history: PracticeReviewHistoryEntry[] = [];

  constructor(
    private readonly adapter: MemoryFileAdapter,
    root: string = DEFAULT_LEARNING_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    const path = `${this.root}/practice-sm2.json`;
    if (!(await this.adapter.exists(path))) return;
    try {
      const parsed = JSON.parse(await this.adapter.read(path)) as {
        items?: PracticeQuestionItem[];
        history?: PracticeReviewHistoryEntry[];
      };
      this.items.clear();
      this.history.length = 0;
      for (const item of parsed.items ?? []) this.items.set(item.questionId, item);
      for (const h of parsed.history ?? []) this.history.push(h);
    } catch {
      // Leave clean on corrupt file
    }
  }

  /** Auto-captures a wrong answer into the SM-2 practice queue at `+24h`. */
  async captureWrongAnswer(input: {
    readonly questionId: string;
    readonly topicId?: string;
    readonly kpId?: string;
    readonly prompt: string;
    readonly referenceAnswer: string;
    readonly nowMs?: number;
  }): Promise<PracticeQuestionItem> {
    const nowMs = input.nowMs ?? Date.now();
    const existing = this.items.get(input.questionId);
    const item: PracticeQuestionItem = existing ?? {
      questionId: input.questionId,
      ...(input.topicId ? { topicId: input.topicId } : {}),
      ...(input.kpId ? { kpId: input.kpId } : {}),
      prompt: input.prompt,
      referenceAnswer: input.referenceAnswer,
      sm2: createInitialSm2State(input.questionId, nowMs),
      capturedFromWrongAnswer: true,
      reviewedCount: 0,
    };
    this.items.set(item.questionId, item);
    await this.persist();
    return item;
  }

  /** DeepTutor `practice_release_judged`: releases item if AI judge flips it correct before first review. */
  async releaseIfUnreviewed(questionId: string): Promise<boolean> {
    const item = this.items.get(questionId);
    if (!item || item.reviewedCount > 0) return false;
    this.items.delete(questionId);
    await this.persist();
    return true;
  }

  async reviewQuestion(input: {
    readonly questionId: string;
    readonly rating: Sm2Rating;
    readonly objectiveCorrect?: boolean;
    readonly selfReport?: boolean;
    readonly nowMs?: number;
  }): Promise<PracticeQuestionItem> {
    const item = this.items.get(input.questionId);
    if (!item) throw new Error(`Practice question "${input.questionId}" not found.`);
    const nowMs = input.nowMs ?? Date.now();
    const nextSm2 = scheduleSm2Review(item.sm2, {
      rating: input.rating,
      nowMs,
      objectiveCorrect: input.objectiveCorrect,
      selfReport: input.selfReport,
    });
    const updated: PracticeQuestionItem = {
      ...item,
      sm2: nextSm2,
      reviewedCount: item.reviewedCount + 1,
    };
    this.items.set(updated.questionId, updated);
    this.history.push({
      questionId: updated.questionId,
      rating: input.rating,
      objectiveCorrect: input.objectiveCorrect,
      timestampMs: nowMs,
    });
    await this.persist();
    return updated;
  }

  getDueQueue(nowMs: number = Date.now()): PracticeQuestionItem[] {
    return [...this.items.values()]
      .filter(i => i.sm2.nextReviewAtMs <= nowMs)
      .sort((a, b) => a.sm2.nextReviewAtMs - b.sm2.nextReviewAtMs);
  }

  listAllQuestions(): PracticeQuestionItem[] {
    return [...this.items.values()];
  }

  listHistory(): readonly PracticeReviewHistoryEntry[] {
    return this.history;
  }

  getAnalytics(nowMs: number = Date.now()): PracticeAnalyticsSummary {
    const all = [...this.items.values()];
    const dueNow = all.filter(i => i.sm2.nextReviewAtMs <= nowMs).length;
    const totalReviews = this.history.length;
    const passed = this.history.filter(h => h.rating !== 'again').length;
    const averageEase = all.length > 0
      ? Math.round((all.reduce((sum, i) => sum + i.sm2.easeFactor, 0) / all.length) * 100) / 100
      : 2.5;
    return {
      totalQuestions: all.length,
      dueNow,
      totalReviews,
      passRate: totalReviews > 0 ? Math.round((passed / totalReviews) * 1000) / 1000 : 1,
      averageEase,
    };
  }

  private async persist(): Promise<void> {
    const path = `${this.root}/practice-sm2.json`;
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      items: [...this.items.values()],
      history: this.history,
    }, null, 2));
  }
}
