import { type App, TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

import { decodeEcosystemRequest } from '@/core/session-tools/EcosystemTool';
import { EcosystemIntegration } from '@/features/ecosystem/EcosystemIntegration';
import {
  type LearningTaskLink,
  SUPER_TUTOR_EVENT_SOURCE,
  TASKNOTES_ID,
  TaskNotesIntegration,
  type TaskNotesTaskRecord,
} from '@/features/ecosystem/TaskNotesIntegration';

function makeFile(filePath: string): TFile {
  return Object.assign(Object.create(TFile.prototype) as TFile, { path: filePath });
}

function createMockTaskNotesEnv(options: { enabled?: boolean; basesEnabled?: boolean; initialTasks?: TaskNotesTaskRecord[] } = {}) {
  const tasks = new Map<string, TaskNotesTaskRecord>();
  for (const t of options.initialTasks ?? []) tasks.set(t.path, t);
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const dependencies: Array<{ task: string; dep: string }> = [];
  const activeTimers: Array<{ taskPath: string }> = [];
  let pomoRunning = false;
  let seq = 1;

  const api = {
    apiVersion: 1,
    hasCapability: (cap: string) => [
      'tasks.read', 'tasks.write', 'tasks.events', 'query.tasks',
      'time.read', 'time.write', 'pomodoro.read', 'pomodoro.write',
    ].includes(cap),
    tasks: {
      list: vi.fn(async () => [...tasks.values()]),
      getByPath: vi.fn(async (p: string) => tasks.get(p) ?? null),
      create: vi.fn(async (data: Record<string, unknown>) => {
        const title = String(data.title ?? 'Untitled');
        const p = `TaskNotes/Tasks/${title.replace(/[^a-zA-Z0-9_-]+/g, '_')}_${seq++}.md`;
        const rec: TaskNotesTaskRecord = {
          path: p,
          title,
          status: 'open',
          priority: typeof data.priority === 'string' ? data.priority : 'normal',
          due: typeof data.due === 'string' ? data.due : undefined,
          scheduled: typeof data.scheduled === 'string' ? data.scheduled : undefined,
          tags: Array.isArray(data.tags) ? (data.tags as string[]) : [],
        };
        tasks.set(p, rec);
        return rec;
      }),
      update: vi.fn(async (p: string, patch: Record<string, unknown>) => {
        const prev = tasks.get(p);
        if (!prev) throw new Error(`Not found: ${p}`);
        const next: TaskNotesTaskRecord = { ...prev, ...patch };
        tasks.set(p, next);
        return next;
      }),
      complete: vi.fn(async (p: string) => {
        const prev = tasks.get(p);
        if (!prev) throw new Error(`Not found: ${p}`);
        const next: TaskNotesTaskRecord = { ...prev, status: 'done' };
        tasks.set(p, next);
        return next;
      }),
      addDependency: vi.fn(async (taskPath: string, depPath: string) => {
        dependencies.push({ task: taskPath, dep: depPath });
      }),
    },
    time: {
      start: vi.fn(async (taskPath: string) => {
        activeTimers.push({ taskPath });
        return { taskPath, started: true };
      }),
      stop: vi.fn(async (taskPath: string) => {
        const idx = activeTimers.findIndex(t => t.taskPath === taskPath);
        if (idx >= 0) activeTimers.splice(idx, 1);
        return { taskPath, stopped: true };
      }),
      active: vi.fn(async () => [...activeTimers]),
      task: vi.fn(async (taskPath: string) => ({ taskPath, totalMinutes: 25 })),
    },
    pomodoro: {
      status: vi.fn(async () => ({ isRunning: pomoRunning, timeRemaining: pomoRunning ? 1490 : 1500 })),
      assignTask: vi.fn(async () => undefined),
      start: vi.fn(async () => { pomoRunning = true; return { isRunning: true }; }),
      stop: vi.fn(async () => { pomoRunning = false; return { isRunning: false }; }),
    },
    events: {
      on: vi.fn((eventName: string, fn: (payload: unknown) => void) => {
        const set = handlers.get(eventName) ?? new Set();
        set.add(fn);
        handlers.set(eventName, set);
        return () => set.delete(fn);
      }),
      off: vi.fn((eventName: string, fn: (payload: unknown) => void) => {
        handlers.get(eventName)?.delete(fn);
      }),
    },
  };

  const enabled = options.enabled !== false;
  const openLinkText = vi.fn(async () => undefined);
  const app = {
    plugins: {
      manifests: enabled ? { [TASKNOTES_ID]: { version: '5.0.5' } } : {},
      enabledPlugins: new Set(enabled ? [TASKNOTES_ID] : []),
      getPlugin: (id: string) => (enabled && id === TASKNOTES_ID ? { manifest: { version: '5.0.5' }, api } : undefined),
    },
    internalPlugins: {
      plugins: { bases: { enabled: options.basesEnabled !== false } },
    },
    vault: {
      getAbstractFileByPath: (p: string) => (tasks.has(p) ? makeFile(p) : null),
    },
    workspace: {
      openLinkText,
    },
  };

  const emit = (eventName: string, payload: unknown) => {
    for (const fn of handlers.get(eventName) ?? []) fn(payload);
  };

  return { app: app as unknown as App, api, tasks, dependencies, activeTimers, openLinkText, emit };
}

describe('TaskNotesIntegration & EcosystemIntegration (target: tasknotes)', () => {
  it('detects availability/capabilities and degrades gracefully when TaskNotes is disabled', async () => {
    const disabledEnv = createMockTaskNotesEnv({ enabled: false });
    const disabledTn = new TaskNotesIntegration(disabledEnv.app);
    expect(disabledTn.detectAvailability()).toMatchObject({
      installed: false,
      enabled: false,
      available: false,
    });
    await expect(disabledTn.listTasks()).rejects.toThrow(/unavailable/i);

    const enabledEnv = createMockTaskNotesEnv({ enabled: true, basesEnabled: true });
    const enabledTn = new TaskNotesIntegration(enabledEnv.app);
    expect(enabledTn.detectAvailability()).toMatchObject({
      installed: true,
      enabled: true,
      version: '5.0.5',
      apiVersion: 1,
      basesEnabled: true,
      available: true,
    });
    expect(enabledTn.getCapabilities()['pomodoro.write']).toBe(true);
  });

  it('creates deduplicated linked tasks, supports dependencies, filters today/overdue/week, and tracks time & Pomodoro', async () => {
    const today = new Date();
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const yesterdayStr = fmt(new Date(today.getTime() - 86_400_000));
    const todayStr = fmt(today);
    const in3DaysStr = fmt(new Date(today.getTime() + 3 * 86_400_000));

    let persistedLinks: LearningTaskLink[] = [];
    const env = createMockTaskNotesEnv({
      initialTasks: [
        { path: 'TaskNotes/Tasks/Overdue.md', title: 'Overdue reading', status: 'open', due: yesterdayStr },
        { path: 'TaskNotes/Tasks/Week.md', title: 'Weekly review', status: 'open', due: in3DaysStr },
      ],
    });
    const tn = new TaskNotesIntegration(env.app, {
      read: async () => persistedLinks,
      write: async (links) => { persistedLinks = [...links]; },
    });
    await tn.load();

    // Create task linked to learning objective + dependency
    const res1 = await tn.createTask({
      title: 'Master Chain Rule',
      priority: 'high',
      due: todayStr,
      topicId: 'calc-1',
      kpId: 'kp-chain',
      dependsOn: ['TaskNotes/Tasks/Overdue.md'],
    });
    expect(res1.deduplicated).toBe(false);
    expect(res1.link?.topicId).toBe('calc-1');
    expect(env.dependencies).toEqual([{ task: res1.task.path, dep: 'TaskNotes/Tasks/Overdue.md' }]);

    // Deduplication prevents creating duplicate task for same objective + title
    const resDup = await tn.createTask({
      title: 'Master Chain Rule',
      topicId: 'calc-1',
      kpId: 'kp-chain',
    });
    expect(resDup.deduplicated).toBe(true);
    expect(resDup.task.path).toBe(res1.task.path);

    // Date views
    expect((await tn.listTasks({ view: 'today' })).map(t => t.title)).toContain('Master Chain Rule');
    expect((await tn.listTasks({ view: 'overdue' })).map(t => t.title)).toContain('Overdue reading');
    expect((await tn.listTasks({ view: 'week' })).map(t => t.title)).toContain('Weekly review');
    expect((await tn.listTasks({ topicId: 'calc-1' }))).toHaveLength(1);

    // Timer & Pomodoro
    await tn.startTaskTimer(res1.task.path);
    expect((await tn.getTaskTime(res1.task.path)).activeEntries).toHaveLength(1);
    await tn.stopTaskTimer(res1.task.path);
    expect((await tn.getTaskTime(res1.task.path)).activeEntries).toHaveLength(0);

    await tn.startPomodoro({ taskPath: res1.task.path, durationMinutes: 25 });
    expect((await tn.getPomodoroStatus()).isRunning).toBe(true);
    await tn.stopPomodoro();
    expect((await tn.getPomodoroStatus()).isRunning).toBe(false);

    // Complete task updates link progress only (persisted)
    await tn.completeTask(res1.task.path);
    expect(tn.getObjectiveTaskProgress('calc-1')).toMatchObject({ total: 1, completed: 1, open: 0 });
    expect(persistedLinks).toHaveLength(1);
  });

  it('prevents event loops via source/correlationId and updates links on external TaskNotes completion & move', async () => {
    let persistedLinks: LearningTaskLink[] = [];
    const env = createMockTaskNotesEnv();
    const tn = new TaskNotesIntegration(env.app, {
      read: async () => persistedLinks,
      write: async (links) => { persistedLinks = [...links]; },
    });
    const created = await tn.createTask({ title: 'Study Eigenvalues', topicId: 'linalg', kpId: 'kp-eig' });

    const received: string[] = [];
    const unsub = tn.subscribeTaskEvents(ev => received.push(ev.event));

    // Echo from super-tutor must be ignored
    env.emit('task.updated', { path: created.task.path, status: 'in-progress', source: SUPER_TUTOR_EVENT_SOURCE });
    expect(received).toHaveLength(0);

    // External move updates link path
    env.emit('task.moved', { oldPath: created.task.path, newPath: 'TaskNotes/Tasks/Moved_Eig.md', source: 'user' });
    await new Promise(r => setTimeout(r, 10));
    expect(tn.listLearningLinks('linalg')[0].taskPath).toBe('TaskNotes/Tasks/Moved_Eig.md');

    // External completion updates link status
    env.emit('task.completed', { path: 'TaskNotes/Tasks/Moved_Eig.md', status: 'done', source: 'user' });
    await new Promise(r => setTimeout(r, 10));
    expect(tn.getObjectiveTaskProgress('linalg')).toMatchObject({ total: 1, completed: 1, open: 0 });
    expect(received).toEqual(['task.moved', 'task.completed']);
    unsub();
  });

  it('enforces explicit user confirmation in EcosystemIntegration before any TaskNotes write or timer mutation', async () => {
    expect(decodeEcosystemRequest({ target: 'tasknotes', action: 'status' })).toMatchObject({ target: 'tasknotes', action: 'status' });
    expect(decodeEcosystemRequest({ target: 'tasknotes', action: 'create', title: 'Practice integrals', topicId: 'calc' })).toMatchObject({
      target: 'tasknotes', action: 'create', title: 'Practice integrals',
    });
    expect(decodeEcosystemRequest({ target: 'tasknotes', action: 'create' })).toBeUndefined();

    const env = createMockTaskNotesEnv();
    const confirm = vi.fn(async () => false);
    const ecosystem = new EcosystemIntegration(env.app, () => 'default', confirm);
    const signal = new AbortController().signal;

    const denied = await ecosystem.invoke('chat-1', {
      target: 'tasknotes',
      action: 'create',
      title: 'Unauthorized task',
      operations: [],
    }, signal);
    expect(denied.status).toBe('denied');
    expect(env.api.tasks.create).not.toHaveBeenCalled();

    confirm.mockResolvedValue(true);
    const approved = await ecosystem.invoke('chat-1', {
      target: 'tasknotes',
      action: 'create',
      title: 'Authorized study task',
      topicId: 'calc',
      operations: [],
    }, signal);
    expect(approved.status).toBe('ok');
    expect(env.api.tasks.create).toHaveBeenCalledTimes(1);
  });
});
