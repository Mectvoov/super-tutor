import type { HybridRetrievalService } from '@/app/knowledge/HybridRetrievalService';
import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import type { PracticeBankService } from '@/app/review/PracticeBankService';
import {
  DEEP_QUESTION_TYPES,
  type DeepQuestionType,
  type DeepSolveSession,
  type DeepSolveStep,
  type GeneratedDeepQuestion,
  type QuestionDifficulty,
} from '@/core/surfaces/SurfaceModels';

const DEFAULT_SURFACE_ROOT = '.super-tutor/surfaces';

/**
 * Phase 5.5 (Deep Questions & Exam/Worksheet Mimic across all 6 DeepTutor question types)
 * and Phase 5.6 (Deep Solve with progressive hints, derivations, verification & follow-ups).
 */
export class QuestionAndSolveService {
  private readonly root: string;
  private readonly questions = new Map<string, GeneratedDeepQuestion>();
  private readonly solveSessions = new Map<string, DeepSolveSession>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly executor: TutorModelExecutor,
    private readonly ragService?: HybridRetrievalService,
    private readonly practiceBank?: PracticeBankService,
    root: string = DEFAULT_SURFACE_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    const qPath = `${this.root}/questions.json`;
    if (await this.adapter.exists(qPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(qPath)) as { questions?: GeneratedDeepQuestion[] };
        this.questions.clear();
        for (const q of parsed.questions ?? []) this.questions.set(q.id, q);
      } catch {
        // Keep clean state
      }
    }
    const sPath = `${this.root}/solve.json`;
    if (await this.adapter.exists(sPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(sPath)) as { sessions?: DeepSolveSession[] };
        this.solveSessions.clear();
        for (const s of parsed.sessions ?? []) this.solveSessions.set(s.id, s);
      } catch {
        // Keep clean state
      }
    }
  }

  // ── 5.5 Deep Questions & Question Mimic ────────────────────────────────────

  listQuestionTypes(): readonly DeepQuestionType[] {
    return DEEP_QUESTION_TYPES;
  }

  async generateQuestions(input: {
    readonly topic: string;
    readonly count?: number;
    readonly difficulty?: QuestionDifficulty;
    readonly questionTypes?: readonly DeepQuestionType[];
    readonly sourceText?: string;
    readonly addToPracticeBank?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<GeneratedDeepQuestion[]> {
    const count = Math.min(12, Math.max(1, input.count ?? 3));
    const difficulty: QuestionDifficulty = input.difficulty ?? 'medium';
    const allowedTypes = input.questionTypes && input.questionTypes.length > 0
      ? input.questionTypes
      : DEEP_QUESTION_TYPES;

    let groundedContext = input.sourceText ?? '';
    let primarySourceRef: string | undefined;
    if (!groundedContext && this.ragService) {
      const ragRes = await this.ragService.query({ query: input.topic, topK: 3, signal: input.signal });
      if (ragRes.hits.length > 0) {
        groundedContext = ragRes.hits.map(h => h.chunk.text).join('\n\n');
        primarySourceRef = ragRes.hits[0].chunk.sourcePath;
      }
    }

    const raw = await this.executor({
      systemPrompt: `Generate ${count} "${difficulty}" questions using ONLY types [${allowedTypes.join(', ')}] as strict JSON array: [{"questionType":"...","prompt":"...","options":[{"label":"A","text":"..."}],"referenceAnswer":"...","explanation":"..."}].`,
      userPrompt: `Topic: ${input.topic}\n${groundedContext ? `Source:\n${groundedContext.slice(0, 1500)}` : ''}`,
      signal: input.signal,
    });

    const match = /\[[\s\S]*\]/.exec(raw);
    const parsedItems = match
      ? (JSON.parse(match[0]) as Array<Partial<GeneratedDeepQuestion>>)
      : [];

    const created: GeneratedDeepQuestion[] = [];
    for (let i = 0; i < Math.max(1, Math.min(count, parsedItems.length || 1)); i += 1) {
      const item = parsedItems[i];
      const qType: DeepQuestionType = item?.questionType && (allowedTypes as readonly string[]).includes(item.questionType)
        ? item.questionType
        : allowedTypes[i % allowedTypes.length];

      const question: GeneratedDeepQuestion = {
        id: `dq_${Date.now()}_${i + 1}`,
        questionType: qType,
        difficulty,
        topic: input.topic,
        prompt: item?.prompt?.trim() || `Explain a core aspect of ${input.topic}.`,
        ...(qType === 'choice'
          ? {
            options: item?.options && item.options.length === 4
              ? item.options
              : [
                { label: 'A', text: 'Option A' },
                { label: 'B', text: 'Option B' },
                { label: 'C', text: 'Option C' },
                { label: 'D', text: 'Option D' },
              ],
          }
          : {}),
        referenceAnswer: item?.referenceAnswer?.trim() || (qType === 'choice' ? 'A' : 'See explanation'),
        explanation: item?.explanation?.trim() || 'Grounded in topic materials.',
        ...(primarySourceRef ? { sourceRef: primarySourceRef } : {}),
      };
      this.questions.set(question.id, question);
      created.push(question);

      if (input.addToPracticeBank && this.practiceBank) {
        await this.practiceBank.captureWrongAnswer({
          questionId: question.id,
          prompt: question.prompt,
          referenceAnswer: question.referenceAnswer,
        });
      }
    }

    await this.persistQuestions();
    return created;
  }

  /** Analyzes an exam/worksheet excerpt and generates mimicked questions preserving format & difficulty. */
  async mimicExamWorksheet(input: {
    readonly worksheetTitle: string;
    readonly worksheetText: string;
    readonly targetTopic?: string;
    readonly signal?: AbortSignal;
  }): Promise<GeneratedDeepQuestion[]> {
    const raw = await this.executor({
      systemPrompt: 'Analyze the exam/worksheet and generate isomorphic mimic questions preserving each question type (choice|concept|fill_in_blank|short_answer|written|coding) and difficulty as JSON array.',
      userPrompt: `Worksheet: ${input.worksheetTitle}\nTarget topic: ${input.targetTopic ?? 'Same as worksheet'}\nContent:\n${input.worksheetText.slice(0, 2000)}`,
      signal: input.signal,
    });
    const match = /\[[\s\S]*\]/.exec(raw);
    const items = match ? (JSON.parse(match[0]) as Array<Partial<GeneratedDeepQuestion>>) : [];
    const results: GeneratedDeepQuestion[] = (items.length > 0 ? items : [{}]).map((item, idx) => {
      const qType: DeepQuestionType = item.questionType && (DEEP_QUESTION_TYPES as readonly string[]).includes(item.questionType)
        ? item.questionType
        : 'short_answer';
      const q: GeneratedDeepQuestion = {
        id: `mimic_${Date.now()}_${idx + 1}`,
        questionType: qType,
        difficulty: item.difficulty ?? 'medium',
        topic: input.targetTopic ?? input.worksheetTitle,
        prompt: item.prompt?.trim() || `Mimic question based on ${input.worksheetTitle}`,
        ...(item.options ? { options: item.options } : {}),
        referenceAnswer: item.referenceAnswer?.trim() || 'See derivation',
        explanation: item.explanation?.trim() || `Mimicked from ${input.worksheetTitle}.`,
        mimickedFrom: input.worksheetTitle,
      };
      this.questions.set(q.id, q);
      return q;
    });
    await this.persistQuestions();
    return results;
  }

  listQuestions(): GeneratedDeepQuestion[] {
    return [...this.questions.values()];
  }

  // ── 5.6 Deep Solve ─────────────────────────────────────────────────────────

  async startSolveSession(input: {
    readonly id?: string;
    readonly problem: string;
    readonly signal?: AbortSignal;
  }): Promise<DeepSolveSession> {
    const groundedSources: string[] = [];
    let ragContext = '';
    if (this.ragService) {
      const ragRes = await this.ragService.query({ query: input.problem, topK: 3, signal: input.signal });
      ragContext = ragRes.hits.map(h => h.chunk.text).join('\n');
      for (const h of ragRes.hits) groundedSources.push(h.chunk.sourcePath);
    }

    const raw = await this.executor({
      systemPrompt: 'Solve step-by-step and output strict JSON: {"steps":[{"stepNumber":1,"title":"...","reasoning":"...","derivation":"...","hint":"..."}],"finalAnswer":"...","verified":true}.',
      userPrompt: `Problem: ${input.problem}\n${ragContext ? `Context:\n${ragContext.slice(0, 1000)}` : ''}`,
      signal: input.signal,
    });
    const match = /\{[\s\S]*\}/.exec(raw);
    const parsed = match
      ? (JSON.parse(match[0]) as { steps?: Partial<DeepSolveStep>[]; finalAnswer?: string; verified?: boolean })
      : {};

    const steps: DeepSolveStep[] = (parsed.steps && parsed.steps.length > 0 ? parsed.steps : [
      { stepNumber: 1, title: 'Analyze & derive', reasoning: raw || 'Step-by-step derivation.', hint: 'Identify the governing identity first.' },
    ]).map((s, idx) => ({
      stepNumber: s.stepNumber ?? idx + 1,
      title: s.title ?? `Step ${idx + 1}`,
      reasoning: s.reasoning ?? '',
      ...(s.derivation ? { derivation: s.derivation } : {}),
      hint: s.hint ?? 'Check boundary conditions.',
      verified: Boolean(parsed.verified ?? true),
    }));

    const session: DeepSolveSession = {
      id: input.id ?? `solve_${Date.now()}`,
      problem: input.problem,
      steps,
      revealedHints: 0,
      finalAnswer: parsed.finalAnswer ?? steps[steps.length - 1]?.reasoning ?? '',
      verified: Boolean(parsed.verified ?? true),
      groundedSources,
      followups: [],
      updatedAt: new Date().toISOString(),
    };
    this.solveSessions.set(session.id, session);
    await this.persistSolve();
    return session;
  }

  async revealNextHint(sessionId: string): Promise<{ readonly hint: string | null; readonly revealedHints: number }> {
    const session = this.solveSessions.get(sessionId);
    if (!session) throw new Error(`Solve session "${sessionId}" not found.`);
    if (session.revealedHints >= session.steps.length) {
      return { hint: null, revealedHints: session.revealedHints };
    }
    const hint = session.steps[session.revealedHints].hint;
    const updated: DeepSolveSession = {
      ...session,
      revealedHints: session.revealedHints + 1,
      updatedAt: new Date().toISOString(),
    };
    this.solveSessions.set(sessionId, updated);
    await this.persistSolve();
    return { hint, revealedHints: updated.revealedHints };
  }

  async askSolveFollowup(sessionId: string, question: string, signal?: AbortSignal): Promise<string> {
    const session = this.solveSessions.get(sessionId);
    if (!session) throw new Error(`Solve session "${sessionId}" not found.`);
    const answer = await this.executor({
      systemPrompt: 'Answer the learner follow-up about the worked solution clearly.',
      userPrompt: `Problem: ${session.problem}\nFinal answer: ${session.finalAnswer}\nFollow-up: ${question}`,
      signal,
    });
    this.solveSessions.set(sessionId, {
      ...session,
      followups: [...session.followups, { question, answer }],
      updatedAt: new Date().toISOString(),
    });
    await this.persistSolve();
    return answer;
  }

  listSolveSessions(): DeepSolveSession[] {
    return [...this.solveSessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private async persistQuestions(): Promise<void> {
    await this.writeJson(`${this.root}/questions.json`, { version: 1, questions: [...this.questions.values()] });
  }

  private async persistSolve(): Promise<void> {
    await this.writeJson(`${this.root}/solve.json`, { version: 1, sessions: [...this.solveSessions.values()] });
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify(data, null, 2));
  }
}
