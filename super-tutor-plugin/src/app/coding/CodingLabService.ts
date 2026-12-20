import { spawn } from 'node:child_process';
import { clearTimeout as nodeClearTimeout, setTimeout as nodeSetTimeout } from 'node:timers';

import type { MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import {
  buildEvaluationFromRuns,
  type CodingDifficulty,
  type CodingEvaluation,
  type CodingExercise,
  type CodingLanguage,
  type CodingRunResult,
  type CodingRuntimeAvailability,
  type CodingSessionRecord,
  createBuiltInExercises,
  createBuiltInExperiments,
  decodeAiExercise,
  decodeAiExperiment,
  type GenerateCodingExerciseResult,
  type GenerateLabExperimentResult,
  type LabExperimentRecord,
  type TutorCodingLabPort,
} from '@/core/coding/CodingLabModels';

import type { TutorModelExecutor } from '../learning/AdaptiveTutorService';

const STORAGE_PATH = '.super-tutor/coding-lab/state.json';
const MAX_OUTPUT_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 15000;

interface PersistedCodingLabPayload {
  readonly version: 1;
  readonly sessions: readonly CodingSessionRecord[];
  readonly experiments: readonly LabExperimentRecord[];
}

const setTimer = (fn: () => void, ms: number) => nodeSetTimeout(fn, ms);
const clearTimer = (id: ReturnType<typeof nodeSetTimeout>) => nodeClearTimeout(id);

function probeBinary(cmd: string, args: readonly string[]): Promise<boolean> {
  return new Promise(resolve => {
    try {
      const child = spawn(cmd, [...args], { stdio: 'ignore' });
      const timer = setTimer(() => { child.kill('SIGKILL'); resolve(false); }, 1500);
      child.on('error', () => { clearTimer(timer); resolve(false); });
      child.on('close', code => { clearTimer(timer); resolve(code === 0); });
    } catch {
      resolve(false);
    }
  });
}

function runSpawn(
  cmd: string,
  args: readonly string[],
  stdin: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; truncated: boolean }> {
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let finished = false;
    let child: ReturnType<typeof spawn>;

    const done = (exitCode: number | null) => {
      if (finished) return;
      finished = true;
      clearTimer(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ stdout, stderr, exitCode, timedOut, truncated });
    };

    try {
      child = spawn(cmd, [...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
          HOME: process.env.HOME ?? '/tmp',
          PYTHONSAFEPATH: '1',
          PYTHONDONTWRITEBYTECODE: '1',
        },
      });
    } catch (err: unknown) {
      stderr = err instanceof Error ? err.message : String(err);
      done(null);
      return;
    }

    const onAbort = () => {
      timedOut = true;
      child.kill('SIGKILL');
      stderr = `${stderr}\nCanceled by user.`.trim();
      done(null);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimer(() => {
      timedOut = true;
      child.kill('SIGKILL');
      stderr = `${stderr}\nExecution timed out after ${timeoutMs}ms.`.trim();
      done(null);
    }, timeoutMs);

    const append = (current: string, chunk: Buffer) => {
      if (current.length >= MAX_OUTPUT_BYTES) { truncated = true; return current; }
      const text = chunk.toString('utf8');
      if (current.length + text.length > MAX_OUTPUT_BYTES) {
        truncated = true;
        return current + text.slice(0, MAX_OUTPUT_BYTES - current.length);
      }
      return current + text;
    };

    child.stdout?.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk); });
    child.on('error', err => {
      stderr = `${stderr}\n${err.message}`.trim();
      done(null);
    });
    child.on('close', code => done(code));

    try {
      if (stdin) child.stdin?.write(stdin);
      child.stdin?.end();
    } catch {
      // process may exit early before stdin flush
    }
  });
}

const PYTHON_SQL_RUNNER = [
  'import sqlite3, sys',
  'sql = sys.stdin.read()',
  'conn = sqlite3.connect(":memory:")',
  'cur = conn.cursor()',
  'buf = []',
  'for line in sql.splitlines(True):',
  '    buf.append(line)',
  '    joined = "".join(buf)',
  '    if sqlite3.complete_statement(joined):',
  '        cur.execute(joined)',
  '        rows = cur.fetchall()',
  '        for r in rows:',
  '            print("|".join("" if v is None else str(v) for v in r))',
  '        buf = []',
  'tail = "".join(buf).strip()',
  'if tail:',
  '    cur.execute(tail)',
  '    for r in cur.fetchall():',
  '        print("|".join("" if v is None else str(v) for v in r))',
  'conn.close()',
].join('\n');

export class CodingLabService implements TutorCodingLabPort {
  private readonly sessions = new Map<string, CodingSessionRecord>();
  private readonly experiments = new Map<string, LabExperimentRecord>();
  private loaded = false;
  private persistQueue: Promise<void> = Promise.resolve();
  private availabilityCache: CodingRuntimeAvailability | null = null;

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly modelExecutor?: TutorModelExecutor,
    private readonly memoryTraces?: MemoryTraceStore,
  ) {}

  async reload(): Promise<void> {
    this.loaded = false;
    this.sessions.clear();
    this.experiments.clear();
    await this.load();
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!(await this.adapter.exists(STORAGE_PATH))) return;
      const raw = await this.adapter.read(STORAGE_PATH);
      const parsed = JSON.parse(raw) as Partial<PersistedCodingLabPayload> | null;
      if (!parsed || typeof parsed !== 'object') return;
      if (Array.isArray(parsed.sessions)) {
        for (const entry of parsed.sessions as readonly unknown[]) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          const s = entry as Partial<CodingSessionRecord>;
          if (typeof s.id === 'string' && s.exercise) this.sessions.set(s.id, s as CodingSessionRecord);
        }
      }
      if (Array.isArray(parsed.experiments)) {
        for (const entry of parsed.experiments as readonly unknown[]) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          const e = entry as Partial<LabExperimentRecord>;
          if (typeof e.id === 'string' && typeof e.kind === 'string') this.experiments.set(e.id, e as LabExperimentRecord);
        }
      }
    } catch {
      // Preserve clean empty state on corrupted/missing file
    }
  }

  private persist(): Promise<void> {
    const next = this.persistQueue.catch(() => undefined).then(async () => {
      const dir = STORAGE_PATH.slice(0, STORAGE_PATH.lastIndexOf('/'));
      if (this.adapter.mkdir) await this.adapter.mkdir(dir);
      const payload: PersistedCodingLabPayload = {
        version: 1,
        sessions: [...this.sessions.values()],
        experiments: [...this.experiments.values()],
      };
      await this.adapter.write(STORAGE_PATH, JSON.stringify(payload, null, 2));
    });
    this.persistQueue = next;
    return next;
  }

  async getRuntimeAvailability(): Promise<CodingRuntimeAvailability> {
    if (this.availabilityCache) return this.availabilityCache;
    const [python, node, bash] = await Promise.all([
      probeBinary('python3', ['--version']),
      probeBinary('node', ['--version']),
      probeBinary('/bin/bash', ['--version']),
    ]);
    this.availabilityCache = { python, javascript: node, typescript: node, sql: python, bash };
    return this.availabilityCache;
  }

  listSessions(profileId: string): readonly CodingSessionRecord[] {
    const saved = [...this.sessions.values()]
      .filter(s => s.profileId === profileId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const savedIds = new Set(saved.map(s => s.exercise.id));
    const builtins: CodingSessionRecord[] = createBuiltInExercises()
      .filter(ex => !savedIds.has(ex.id))
      .map(ex => ({
        id: `session_${profileId}_${ex.id}`,
        profileId,
        exercise: ex,
        code: ex.starterCode,
        hintsRevealed: 0,
        attempts: 0,
        updatedAt: ex.updatedAt,
      }));
    return [...saved, ...builtins];
  }

  async saveSession(session: CodingSessionRecord): Promise<CodingSessionRecord> {
    await this.load();
    const record: CodingSessionRecord = { ...session, updatedAt: new Date().toISOString() };
    this.sessions.set(record.id, record);
    await this.persist();
    return record;
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    await this.load();
    const removed = this.sessions.delete(sessionId);
    if (removed) await this.persist();
    return removed;
  }

  async generateExercise(
    input: {
      readonly profileId: string;
      readonly topic: string;
      readonly language: CodingLanguage;
      readonly difficulty: CodingDifficulty;
      readonly topicId?: string;
      readonly kpId?: string;
    },
    signal?: AbortSignal,
  ): Promise<GenerateCodingExerciseResult> {
    if (!this.modelExecutor) {
      return {
        exercise: this.buildFallbackExercise(input),
        aiGenerated: false,
        fallbackReason: 'No AI model executor is configured.',
      };
    }
    const systemPrompt = [
      'You create concise, runnable coding practice exercises that read from stdin (except SQL which is standalone SQLite statements) and print the answer to stdout.',
      'Respond with ONLY a single raw JSON object:',
      '{ "title": "...", "prompt": "...", "starterCode": "...", "testCases": [{ "id": "t1", "name": "...", "stdin": "...", "expectedOutput": "..." }], "hints": ["...", "..."] }.',
      'Include 2-4 deterministic test cases and 2-3 progressive hints. Do not use external third-party libraries.',
    ].join('\n');
    const userPrompt = JSON.stringify({
      topic: input.topic,
      language: input.language,
      difficulty: input.difficulty,
    });
    try {
      const raw = await this.modelExecutor({ systemPrompt, userPrompt, signal });
      const parsed = decodeAiExercise(raw, input.language, input.difficulty, input.topicId, input.kpId);
      if (!parsed) {
        return {
          exercise: this.buildFallbackExercise(input),
          aiGenerated: false,
          fallbackReason: `AI returned invalid exercise JSON (preview: ${raw.trim().slice(0, 100) || 'empty'}).`,
        };
      }
      return { exercise: parsed, aiGenerated: true };
    } catch (err: unknown) {
      if (signal?.aborted) throw err;
      return {
        exercise: this.buildFallbackExercise(input),
        aiGenerated: false,
        fallbackReason: `AI generation failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private buildFallbackExercise(input: {
    readonly topic: string;
    readonly language: CodingLanguage;
    readonly difficulty: CodingDifficulty;
    readonly topicId?: string;
    readonly kpId?: string;
  }): CodingExercise {
    const base = createBuiltInExercises().find(e => e.language === input.language) ?? createBuiltInExercises()[0];
    const now = new Date().toISOString();
    return {
      ...base,
      id: `ex_fb_${crypto.randomUUID().slice(0, 8)}`,
      title: `${input.topic.trim() || base.title} (${input.language})`,
      difficulty: input.difficulty,
      ...(input.topicId ? { topicId: input.topicId } : {}),
      ...(input.kpId ? { kpId: input.kpId } : {}),
      provenance: 'user_authored',
      createdAt: now,
      updatedAt: now,
    };
  }

  async executeCode(
    input: {
      readonly language: CodingLanguage;
      readonly code: string;
      readonly stdin?: string;
      readonly timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<CodingRunResult> {
    const timeoutMs = Math.max(500, Math.min(MAX_TIMEOUT_MS, input.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    const started = Date.now();
    const stdin = input.stdin ?? '';
    let result: { stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; truncated: boolean };

    switch (input.language) {
      case 'python':
        result = await runSpawn('python3', ['-I', '-c', input.code], stdin, timeoutMs, signal);
        break;
      case 'javascript':
        result = await runSpawn('node', ['-e', input.code], stdin, timeoutMs, signal);
        break;
      case 'typescript':
        result = await runSpawn('node', ['--experimental-strip-types', '-e', input.code], stdin, timeoutMs, signal);
        break;
      case 'sql':
        result = await runSpawn('python3', ['-I', '-c', PYTHON_SQL_RUNNER], input.code, timeoutMs, signal);
        break;
      case 'bash':
        result = await runSpawn('/bin/bash', ['--noprofile', '--norc', '-c', input.code], stdin, timeoutMs, signal);
        break;
    }

    return {
      ok: !result.timedOut && result.exitCode === 0,
      language: input.language,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      durationMs: Date.now() - started,
      timedOut: result.timedOut,
      truncated: result.truncated,
      executedAt: new Date().toISOString(),
    };
  }

  async evaluateExercise(
    exercise: CodingExercise,
    code: string,
    signal?: AbortSignal,
  ): Promise<CodingEvaluation> {
    const runs: CodingRunResult[] = [];
    for (const tc of exercise.testCases) {
      signal?.throwIfAborted();
      runs.push(await this.executeCode({
        language: exercise.language,
        code,
        stdin: tc.stdin ?? '',
      }, signal));
    }
    const evaluation = buildEvaluationFromRuns(exercise.id, exercise.testCases, runs);
    if (this.memoryTraces) {
      await this.memoryTraces.appendTrace({
        surface: 'quiz',
        kind: 'coding:evaluation',
        entityId: exercise.topicId && exercise.kpId ? `${exercise.topicId}:${exercise.kpId}` : exercise.id,
        summary: `Coding "${exercise.title}" (${exercise.language}): ${evaluation.passedCount}/${evaluation.totalCount} tests passed`,
      }).catch(() => undefined);
    }
    return evaluation;
  }

  async explainError(
    input: {
      readonly exercise: CodingExercise;
      readonly code: string;
      readonly errorOutput: string;
      readonly evaluation?: CodingEvaluation;
    },
    signal?: AbortSignal,
  ): Promise<string> {
    if (!this.modelExecutor) {
      return `No AI executor configured. Inspect the error output directly:\n${input.errorOutput.slice(0, 600)}`;
    }
    const failed = input.evaluation?.results.filter(r => !r.passed).slice(0, 3) ?? [];
    return (await this.modelExecutor({
      systemPrompt: 'You are a concise coding tutor. Explain the root cause of the error step by step and give a targeted hint without dumping a full copy-paste solution.',
      userPrompt: JSON.stringify({
        exercise: input.exercise.title,
        language: input.exercise.language,
        prompt: input.exercise.prompt.slice(0, 800),
        code: input.code.slice(0, 4000),
        errorOutput: input.errorOutput.slice(0, 1200),
        failedTests: failed,
      }),
      signal,
    })).trim();
  }

  async reviewCode(
    input: {
      readonly exercise: CodingExercise;
      readonly code: string;
      readonly evaluation?: CodingEvaluation;
    },
    signal?: AbortSignal,
  ): Promise<string> {
    if (!this.modelExecutor) {
      return 'No AI executor configured for code review.';
    }
    return (await this.modelExecutor({
      systemPrompt: 'Review the learner code concisely: (1) correctness & edge cases, (2) time/space complexity, (3) readability & idiomatic improvements.',
      userPrompt: JSON.stringify({
        exercise: input.exercise.title,
        language: input.exercise.language,
        prompt: input.exercise.prompt.slice(0, 800),
        code: input.code.slice(0, 4000),
        evaluation: input.evaluation ? `${input.evaluation.passedCount}/${input.evaluation.totalCount}` : 'not evaluated',
      }),
      signal,
    })).trim();
  }

  listExperiments(profileId: string): readonly LabExperimentRecord[] {
    const saved = [...this.experiments.values()]
      .filter(e => e.profileId === profileId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const savedIds = new Set(saved.map(e => e.id));
    const builtins = createBuiltInExperiments(profileId).filter(e => !savedIds.has(e.id));
    return [...saved, ...builtins];
  }

  async saveExperiment(record: LabExperimentRecord): Promise<LabExperimentRecord> {
    await this.load();
    const updated: LabExperimentRecord = { ...record, updatedAt: new Date().toISOString() };
    this.experiments.set(updated.id, updated);
    await this.persist();
    return updated;
  }

  async deleteExperiment(experimentId: string): Promise<boolean> {
    await this.load();
    const removed = this.experiments.delete(experimentId);
    if (removed) await this.persist();
    return removed;
  }

  async generateExperiment(
    input: {
      readonly profileId: string;
      readonly prompt: string;
      readonly topicId?: string;
      readonly kpId?: string;
    },
    signal?: AbortSignal,
  ): Promise<GenerateLabExperimentResult> {
    const fallback = createBuiltInExperiments(input.profileId)[0];
    if (!this.modelExecutor) {
      return {
        experiment: { ...fallback, id: `lab_${crypto.randomUUID().slice(0, 8)}`, title: input.prompt.slice(0, 80) || fallback.title, provenance: 'user_authored' },
        aiGenerated: false,
        fallbackReason: 'No AI model executor is configured.',
      };
    }
    const systemPrompt = [
      'Design a safe parametric interactive simulation experiment.',
      'Respond with ONLY a single raw JSON object:',
      '{ "title": "...", "description": "...", "kind": "simulation|chart", "simulation": { "domain": [min, max], "samples": 2..160, "parameters": [{ "name": "a", "label": "...", "min": 0, "max": 10, "step": 0.5, "value": 2 }], "series": [{ "label": "...", "expression": ["mul", "a", "x"] }] }, "markup": "<div>...{{a}}...{{result}}...</div>" }.',
      'Supported expression operators (prefix array form): add, sub, mul, div, pow, sin, cos, abs, sqrt. Max 8 parameters, max 4 series, domain variable is always "x".',
    ].join('\n');
    try {
      const raw = await this.modelExecutor({ systemPrompt, userPrompt: JSON.stringify({ prompt: input.prompt }), signal });
      const exp = decodeAiExperiment(raw, input.profileId, input.topicId, input.kpId);
      if (!exp) {
        return {
          experiment: { ...fallback, id: `lab_${crypto.randomUUID().slice(0, 8)}`, title: input.prompt.slice(0, 80) || fallback.title, provenance: 'user_authored' },
          aiGenerated: false,
          fallbackReason: 'AI returned invalid or unsafe simulation schema.',
        };
      }
      return { experiment: exp, aiGenerated: true };
    } catch (err: unknown) {
      if (signal?.aborted) throw err;
      return {
        experiment: { ...fallback, id: `lab_${crypto.randomUUID().slice(0, 8)}`, title: input.prompt.slice(0, 80) || fallback.title, provenance: 'user_authored' },
        aiGenerated: false,
        fallbackReason: `AI generation failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async explainExperiment(
    input: {
      readonly experiment: LabExperimentRecord;
      readonly computedSummary: string;
    },
    signal?: AbortSignal,
  ): Promise<string> {
    if (!this.modelExecutor) {
      return `No AI executor configured. Summary: ${input.computedSummary}`;
    }
    return (await this.modelExecutor({
      systemPrompt: 'Explain the scientific/mathematical behavior shown by the experiment parameters and calculated output concisely. Connect to intuition and compare against the learner hypothesis when provided.',
      userPrompt: JSON.stringify({
        title: input.experiment.title,
        description: input.experiment.description,
        parameters: input.experiment.parameterValues,
        computedSummary: input.computedSummary,
        hypothesis: input.experiment.hypothesis,
        observation: input.experiment.observation,
      }),
      signal,
    })).trim();
  }

  async recordLearningEvent(input: {
    readonly surface: 'quiz' | 'book';
    readonly kind: string;
    readonly entityId: string;
    readonly summary: string;
  }): Promise<void> {
    if (!this.memoryTraces) return;
    await this.memoryTraces.appendTrace(input).catch(() => undefined);
  }
}
