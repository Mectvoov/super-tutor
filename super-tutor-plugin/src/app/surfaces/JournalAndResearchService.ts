import type { HybridRetrievalService } from '@/app/knowledge/HybridRetrievalService';
import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import type { MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import type { MultiAgentOrchestrator } from '@/core/agents/MultiAgentOrchestrator';
import type {
  DeepResearchRun,
  DeepResearchTask,
  LearningJournalEntry,
} from '@/core/surfaces/SurfaceModels';

const DEFAULT_SURFACE_ROOT = '.super-tutor/surfaces';
const MAX_JOURNAL_RECORDS = 50;

/**
 * Phase 5.7 (Learning Journal — 50-record history + Memory trace integration)
 * and Phase 5.8 (Deep Research — planning, decomposition, MultiAgentOrchestrator execution,
 * citation management, report generation, cancellation & recovery).
 */
export class JournalAndResearchService {
  private readonly root: string;
  private readonly journal: LearningJournalEntry[] = [];
  private readonly researchRuns = new Map<string, DeepResearchRun>();
  private readonly activeResearchControllers = new Map<string, AbortController>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly executor: TutorModelExecutor,
    private readonly orchestrator: MultiAgentOrchestrator,
    private readonly ragService?: HybridRetrievalService,
    private readonly traceStore?: MemoryTraceStore,
    root: string = DEFAULT_SURFACE_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    const jPath = `${this.root}/journal.json`;
    if (await this.adapter.exists(jPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(jPath)) as { entries?: LearningJournalEntry[] };
        this.journal.length = 0;
        for (const e of parsed.entries ?? []) this.journal.push(e);
      } catch {
        // Keep clean state
      }
    }
    const rPath = `${this.root}/research.json`;
    if (await this.adapter.exists(rPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(rPath)) as { runs?: DeepResearchRun[] };
        this.researchRuns.clear();
        for (const r of parsed.runs ?? []) this.researchRuns.set(r.id, r);
      } catch {
        // Keep clean state
      }
    }
  }

  // ── 5.7 Learning Journal ───────────────────────────────────────────────────

  async recordJournalEntry(input: {
    readonly title: string;
    readonly activitySummary: string;
    readonly reflection: string;
    readonly mood?: string;
    readonly linkedTopicIds?: readonly string[];
  }): Promise<LearningJournalEntry> {
    const now = new Date().toISOString();
    const entry: LearningJournalEntry = {
      id: `jr_${Date.now()}_${this.journal.length + 1}`,
      date: now.slice(0, 10),
      title: input.title.trim(),
      activitySummary: input.activitySummary.trim(),
      reflection: input.reflection.trim(),
      ...(input.mood ? { mood: input.mood } : {}),
      linkedTopicIds: [...(input.linkedTopicIds ?? [])],
      createdAt: now,
    };
    this.journal.push(entry);
    if (this.journal.length > MAX_JOURNAL_RECORDS) {
      this.journal.splice(0, this.journal.length - MAX_JOURNAL_RECORDS);
    }
    await this.writeJson(`${this.root}/journal.json`, { version: 1, entries: this.journal });

    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'notebook',
        kind: 'journal:reflection',
        entityId: entry.id,
        summary: `${entry.title}: ${entry.reflection.slice(0, 180)}`,
      });
    }
    return entry;
  }

  listJournalEntries(): readonly LearningJournalEntry[] {
    return [...this.journal].reverse();
  }

  // ── 5.8 Deep Research Pipeline ─────────────────────────────────────────────

  cancelResearch(runId: string): boolean {
    const ctrl = this.activeResearchControllers.get(runId);
    if (!ctrl) return false;
    ctrl.abort(new Error('Research run cancelled.'));
    return true;
  }

  async runDeepResearch(input: {
    readonly id?: string;
    readonly topic: string;
    readonly subQuestions?: readonly string[];
    readonly signal?: AbortSignal;
  }): Promise<DeepResearchRun> {
    const runId = input.id ?? `res_${Date.now()}`;
    const controller = new AbortController();
    this.activeResearchControllers.set(runId, controller);
    const onExternalAbort = (): void => { controller.abort(input.signal?.reason); };
    if (input.signal) {
      if (input.signal.aborted) onExternalAbort();
      else input.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const now = new Date().toISOString();
    const refinedQuery = input.topic.trim();
    const subQuestions = input.subQuestions && input.subQuestions.length > 0
      ? [...input.subQuestions]
      : [
        `Foundational principles of ${refinedQuery}`,
        `Key applications and open challenges in ${refinedQuery}`,
      ];

    const tasks: DeepResearchTask[] = subQuestions.map((sq, idx) => ({
      id: `task_${idx + 1}`,
      subQuestion: sq,
      status: 'pending',
      citations: [],
    }));

    const saveRun = async (status: DeepResearchRun['status'], reportMarkdown: string): Promise<DeepResearchRun> => {
      const citations = [...new Set(tasks.flatMap(t => t.citations))];
      const run: DeepResearchRun = {
        id: runId,
        topic: input.topic,
        refinedQuery,
        status,
        tasks: [...tasks],
        reportMarkdown,
        citations,
        createdAt: now,
        updatedAt: new Date().toISOString(),
      };
      this.researchRuns.set(runId, run);
      await this.writeJson(`${this.root}/research.json`, { version: 1, runs: [...this.researchRuns.values()] });
      return run;
    };

    try {
      if (controller.signal.aborted) {
        return await saveRun('cancelled', '');
      }

      // Stage 1: Multi-agent parallel research execution via MultiAgentOrchestrator
      const parallelStage = tasks.map((task, idx) => ({
        id: task.id,
        name: task.subQuestion,
        run: async ({ signal }: { readonly signal?: AbortSignal }) => {
          if (signal?.aborted) {
            tasks[idx] = { ...tasks[idx], status: 'cancelled' };
            return '';
          }
          tasks[idx] = { ...tasks[idx], status: 'running' };
          const citations: string[] = [];
          let retrieved = '';
          if (this.ragService) {
            const ragRes = await this.ragService.query({ query: task.subQuestion, topK: 3, signal });
            retrieved = ragRes.hits.map(h => `[${h.chunk.sourcePath}] ${h.chunk.text}`).join('\n');
            for (const h of ragRes.hits) citations.push(h.chunk.sourcePath);
          }
          const findings = await this.executor({
            systemPrompt: 'You are a deep research analyst. Synthesize findings concisely and cite provided sources.',
            userPrompt: `Sub-question: ${task.subQuestion}\n${retrieved ? `Sources:\n${retrieved.slice(0, 1200)}` : ''}`,
            signal,
          });
          tasks[idx] = { ...tasks[idx], status: 'completed', findings, citations };
          return findings;
        },
      }));

      await this.orchestrator.runStagedPipeline(refinedQuery, [parallelStage], controller.signal);

      if (controller.signal.aborted) {
        return await saveRun('cancelled', '');
      }

      // Stage 2: Final report synthesis
      const synthesisPrompt = tasks
        .map(t => `## ${t.subQuestion}\n${t.findings ?? ''}`)
        .join('\n\n');
      const reportBody = await this.executor({
        systemPrompt: 'Synthesize a structured Markdown research report with citations.',
        userPrompt: `Topic: ${refinedQuery}\n\nSub-task findings:\n${synthesisPrompt}`,
        signal: controller.signal,
      });

      const allCitations = [...new Set(tasks.flatMap(t => t.citations))];
      const reportMarkdown = [
        `# Research Report: ${refinedQuery}`,
        '',
        reportBody,
        allCitations.length > 0 ? `\n## Citations\n${allCitations.map(c => `- ${c}`).join('\n')}` : '',
      ].filter(Boolean).join('\n');

      return await saveRun('completed', reportMarkdown);
    } catch {
      return await saveRun(controller.signal.aborted ? 'cancelled' : 'failed', '');
    } finally {
      this.activeResearchControllers.delete(runId);
      input.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  listResearchRuns(): DeepResearchRun[] {
    return [...this.researchRuns.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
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
