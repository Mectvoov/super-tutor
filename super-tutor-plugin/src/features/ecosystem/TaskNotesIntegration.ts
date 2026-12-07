import { type App, TFile } from 'obsidian';

export const TASKNOTES_ID = 'tasknotes';
export const SUPER_TUTOR_EVENT_SOURCE = 'super-tutor';

export const TASKNOTES_CAPABILITY_KEYS = [
  'tasks.read',
  'tasks.write',
  'tasks.events',
  'query.tasks',
  'time.read',
  'time.write',
  'pomodoro.read',
  'pomodoro.write',
] as const;

export type TaskNotesCapabilityKey = (typeof TASKNOTES_CAPABILITY_KEYS)[number];
export type TaskNotesCapabilityMap = Readonly<Record<TaskNotesCapabilityKey, boolean>>;

export interface TaskNotesAvailability {
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly version?: string;
  readonly apiVersion?: number;
  readonly basesEnabled: boolean;
  readonly available: boolean;
  readonly capabilities: TaskNotesCapabilityMap;
}

export interface TaskNotesTaskRecord {
  readonly path: string;
  readonly title: string;
  readonly status: string;
  readonly priority?: string;
  readonly due?: string;
  readonly scheduled?: string;
  readonly tags?: readonly string[];
  readonly projects?: readonly string[];
  readonly contexts?: readonly string[];
  readonly totalTrackedTime?: number;
  readonly isBlocked?: boolean;
  readonly isBlocking?: boolean;
  readonly blocking?: readonly string[];
}

export interface LearningTaskLink {
  readonly linkId: string;
  readonly taskPath: string;
  readonly topicId: string;
  readonly kpId?: string;
  readonly objectiveTitle: string;
  readonly sourceRef?: string;
  readonly lastKnownStatus: string;
  readonly completedAt?: string;
  readonly updatedAt: string;
}

export interface TaskNotesEventPayload {
  readonly event: string;
  readonly path?: string;
  readonly oldPath?: string;
  readonly newPath?: string;
  readonly status?: string;
  readonly source?: string;
  readonly correlationId?: string;
  readonly task?: Partial<TaskNotesTaskRecord>;
}

export interface TaskNotesLinkStore {
  read(): Promise<readonly LearningTaskLink[]>;
  write(links: readonly LearningTaskLink[]): Promise<void>;
}

interface TaskNotesMutationContext {
  readonly source?: string;
  readonly correlationId?: string;
}

interface TaskNotesRuntimeApi {
  readonly apiVersion?: number;
  hasCapability?(capability: string): boolean;
  readonly tasks?: {
    list?(filter?: Record<string, unknown>): Promise<TaskNotesTaskRecord[]>;
    getByPath?(path: string): Promise<TaskNotesTaskRecord | null>;
    create?(data: Record<string, unknown>, options?: TaskNotesMutationContext): Promise<TaskNotesTaskRecord>;
    update?(taskOrPath: string, updates: Record<string, unknown>, options?: TaskNotesMutationContext): Promise<TaskNotesTaskRecord>;
    complete?(taskOrPath: string, date?: string, options?: TaskNotesMutationContext): Promise<TaskNotesTaskRecord>;
    addDependency?(taskOrPath: string, dependencyPath: string, options?: TaskNotesMutationContext): Promise<unknown>;
  };
  readonly time?: {
    start?(taskOrPath: string, data?: Record<string, unknown>, options?: TaskNotesMutationContext): Promise<unknown>;
    stop?(taskOrPath: string, options?: TaskNotesMutationContext): Promise<unknown>;
    active?(): Promise<unknown[]>;
    task?(taskOrPath: string): Promise<unknown>;
    summary?(filter?: Record<string, unknown>): Promise<unknown>;
  };
  readonly pomodoro?: {
    status?(): Promise<Record<string, unknown>>;
    start?(options?: Record<string, unknown>, context?: TaskNotesMutationContext): Promise<unknown>;
    stop?(options?: TaskNotesMutationContext): Promise<unknown>;
    assignTask?(taskOrPath: string, options?: TaskNotesMutationContext): Promise<unknown>;
    sessions?(filter?: Record<string, unknown>): Promise<unknown[]>;
    stats?(): Promise<Record<string, unknown>>;
  };
  readonly events?: {
    on?(eventName: string, handler: (payload: unknown) => void): (() => void) | void;
    off?(eventName: string, handler: (payload: unknown) => void): void;
  };
}

interface ObsidianPluginHost {
  plugins?: {
    manifests?: Record<string, { version: string }>;
    enabledPlugins?: Set<string>;
    getPlugin?(id: string): { manifest?: { version?: string }; api?: TaskNotesRuntimeApi } | undefined;
  };
  internalPlugins?: {
    plugins?: Record<string, { enabled?: boolean }>;
  };
}

const EMPTY_CAPABILITIES: TaskNotesCapabilityMap = {
  'tasks.read': false,
  'tasks.write': false,
  'tasks.events': false,
  'query.tasks': false,
  'time.read': false,
  'time.write': false,
  'pomodoro.read': false,
  'pomodoro.write': false,
};

const SUBSCRIBED_TASKNOTES_EVENTS = [
  'task.updated',
  'task.status.changed',
  'task.completed',
  'task.uncompleted',
  'task.moved',
  'task.deleted',
  'time.started',
  'time.stopped',
  'pomodoro.started',
  'pomodoro.completed',
  'pomodoro.interrupted',
] as const;

function todayIsoDate(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIsoDate(days: number, now = new Date()): string {
  const copy = new Date(now.getTime() + days * 86_400_000);
  return todayIsoDate(copy);
}

function isCompletedStatus(status: string | undefined): boolean {
  const norm = (status ?? '').trim().toLowerCase();
  return norm === 'done' || norm === 'completed' || norm === 'complete' || norm === 'finished';
}

function makeCorrelationId(prefix: string): string {
  return `${SUPER_TUTOR_EVENT_SOURCE}:${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Optional adapter for TaskNotes official JavaScript Runtime API (`apiVersion: 1`).
 * - TaskNotes remains the sole authority for tasks, schedules, priorities, dependencies,
 *   time tracking, and Pomodoro sessions.
 * - Super Tutor stores only lightweight objective <-> task link records and NEVER
 *   mutates MasteryEngine automatically on task completion.
 */
export class TaskNotesIntegration {
  private readonly links = new Map<string, LearningTaskLink>();
  private readonly seenCorrelations = new Set<string>();
  private readonly unsubscribers: Array<() => void> = [];
  private loaded = false;

  constructor(
    private readonly app: App,
    private readonly linkStore?: TaskNotesLinkStore,
  ) {}

  async load(): Promise<void> {
    this.links.clear();
    if (this.linkStore) {
      try {
        const persisted = await this.linkStore.read();
        for (const link of persisted) {
          this.links.set(link.linkId, link);
        }
      } catch {
        // Keep clean link state on corrupt file
      }
    }
    this.loaded = true;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load();
  }

  private async persistLinks(): Promise<void> {
    if (!this.linkStore) return;
    await this.linkStore.write([...this.links.values()]);
  }

  private getApi(): TaskNotesRuntimeApi | undefined {
    const host = this.app as App & ObsidianPluginHost;
    const plugin = host.plugins?.getPlugin?.(TASKNOTES_ID);
    return plugin?.api;
  }

  detectAvailability(): TaskNotesAvailability {
    const host = this.app as App & ObsidianPluginHost;
    const manifest = host.plugins?.manifests?.[TASKNOTES_ID];
    const plugin = host.plugins?.getPlugin?.(TASKNOTES_ID);
    const installed = !!manifest || !!plugin;
    const enabled = host.plugins?.enabledPlugins?.has(TASKNOTES_ID) === true || !!plugin;
    const api = plugin?.api;
    const apiVersion = typeof api?.apiVersion === 'number' ? api.apiVersion : undefined;
    const basesEnabled = host.internalPlugins?.plugins?.bases?.enabled === true;
    const capabilities = this.getCapabilities();
    const available = installed && enabled && apiVersion === 1 && capabilities['tasks.read'];
    return {
      installed,
      enabled,
      ...(manifest?.version || plugin?.manifest?.version ? { version: manifest?.version ?? plugin?.manifest?.version } : {}),
      ...(apiVersion !== undefined ? { apiVersion } : {}),
      basesEnabled,
      available,
      capabilities,
    };
  }

  getCapabilities(): TaskNotesCapabilityMap {
    const api = this.getApi();
    if (!api || typeof api.hasCapability !== 'function') {
      return EMPTY_CAPABILITIES;
    }
    return {
      'tasks.read': api.hasCapability('tasks.read') === true,
      'tasks.write': api.hasCapability('tasks.write') === true,
      'tasks.events': api.hasCapability('tasks.events') === true,
      'query.tasks': api.hasCapability('query.tasks') === true,
      'time.read': api.hasCapability('time.read') === true,
      'time.write': api.hasCapability('time.write') === true,
      'pomodoro.read': api.hasCapability('pomodoro.read') === true,
      'pomodoro.write': api.hasCapability('pomodoro.write') === true,
    };
  }

  private requireCapability(cap: TaskNotesCapabilityKey): TaskNotesRuntimeApi {
    const avail = this.detectAvailability();
    const api = this.getApi();
    if (!avail.available || !api || !avail.capabilities[cap]) {
      throw new Error(`TaskNotes capability "${cap}" is unavailable.`);
    }
    return api;
  }

  private trackCorrelation(correlationId: string): void {
    this.seenCorrelations.add(correlationId);
    if (this.seenCorrelations.size > 200) {
      const oldest = this.seenCorrelations.values().next().value;
      if (oldest) this.seenCorrelations.delete(oldest);
    }
  }

  async listTasks(options: {
    readonly view?: 'all' | 'today' | 'overdue' | 'week';
    readonly topicId?: string;
    readonly limit?: number;
  } = {}): Promise<readonly (TaskNotesTaskRecord & { readonly learningLink?: LearningTaskLink })[]> {
    await this.ensureLoaded();
    const api = this.requireCapability('tasks.read');
    if (typeof api.tasks?.list !== 'function') {
      throw new Error('TaskNotes tasks.list API is unavailable.');
    }
    const raw = await api.tasks.list({});
    const allTasks = Array.isArray(raw) ? raw : [];
    const linkByPath = new Map<string, LearningTaskLink>();
    for (const link of this.links.values()) {
      linkByPath.set(link.taskPath, link);
    }

    const today = todayIsoDate();
    const weekEnd = addDaysIsoDate(7);
    const filtered = allTasks.filter(task => {
      if (options.topicId) {
        const link = linkByPath.get(task.path);
        if (!link || link.topicId !== options.topicId) return false;
      }
      const due = task.due?.slice(0, 10);
      const sched = task.scheduled?.slice(0, 10);
      const effectiveDate = due ?? sched;
      if (options.view === 'today') {
        return !isCompletedStatus(task.status) && effectiveDate === today;
      }
      if (options.view === 'overdue') {
        return !isCompletedStatus(task.status) && !!effectiveDate && effectiveDate < today;
      }
      if (options.view === 'week') {
        return !isCompletedStatus(task.status) && !!effectiveDate && effectiveDate >= today && effectiveDate <= weekEnd;
      }
      return true;
    });

    const capped = options.limit ? filtered.slice(0, Math.max(1, options.limit)) : filtered;
    return capped.map(task => {
      const link = linkByPath.get(task.path);
      return link ? { ...task, learningLink: link } : task;
    });
  }

  async createTask(input: {
    readonly title: string;
    readonly priority?: string;
    readonly due?: string;
    readonly scheduled?: string;
    readonly tags?: readonly string[];
    readonly projects?: readonly string[];
    readonly dependsOn?: readonly string[];
    readonly topicId?: string;
    readonly kpId?: string;
    readonly objectiveTitle?: string;
    readonly sourceRef?: string;
  }): Promise<{ readonly task: TaskNotesTaskRecord; readonly link?: LearningTaskLink; readonly deduplicated: boolean }> {
    await this.ensureLoaded();
    const api = this.requireCapability('tasks.write');
    if (typeof api.tasks?.create !== 'function') {
      throw new Error('TaskNotes tasks.create API is unavailable.');
    }

    const cleanTitle = input.title.trim();
    if (!cleanTitle) throw new Error('Task title cannot be empty.');

    // Prevent duplicate task creation for the same learning objective + title
    if (input.topicId) {
      const existingLink = [...this.links.values()].find(
        l => l.topicId === input.topicId
          && (l.kpId ?? '') === (input.kpId ?? '')
          && l.objectiveTitle.toLowerCase() === (input.objectiveTitle ?? cleanTitle).toLowerCase(),
      );
      if (existingLink && typeof api.tasks.getByPath === 'function') {
        const existingTask = await api.tasks.getByPath(existingLink.taskPath);
        if (existingTask) {
          return { task: existingTask, link: existingLink, deduplicated: true };
        }
      }
    }

    const correlationId = makeCorrelationId('create');
    this.trackCorrelation(correlationId);
    const ctx: TaskNotesMutationContext = { source: SUPER_TUTOR_EVENT_SOURCE, correlationId };
    const tags = new Set<string>(['super-tutor', ...(input.tags ?? [])]);
    const created = await api.tasks.create({
      title: cleanTitle,
      ...(input.priority ? { priority: input.priority } : {}),
      ...(input.due ? { due: input.due } : {}),
      ...(input.scheduled ? { scheduled: input.scheduled } : {}),
      tags: [...tags],
      ...(input.projects && input.projects.length > 0 ? { projects: [...input.projects] } : {}),
    }, ctx);

    if (input.dependsOn && input.dependsOn.length > 0 && typeof api.tasks.addDependency === 'function') {
      for (const depPath of input.dependsOn) {
        if (depPath.trim()) {
          await api.tasks.addDependency(created.path, depPath.trim(), ctx);
        }
      }
    }

    let link: LearningTaskLink | undefined;
    if (input.topicId) {
      link = await this.linkLearningObjective({
        taskPath: created.path,
        topicId: input.topicId,
        kpId: input.kpId,
        objectiveTitle: input.objectiveTitle ?? cleanTitle,
        sourceRef: input.sourceRef,
        status: created.status,
      });
    }

    return { task: created, ...(link ? { link } : {}), deduplicated: false };
  }

  async updateTask(
    taskPath: string,
    updates: {
      readonly status?: string;
      readonly priority?: string;
      readonly due?: string;
      readonly scheduled?: string;
      readonly title?: string;
    },
  ): Promise<TaskNotesTaskRecord> {
    await this.ensureLoaded();
    const api = this.requireCapability('tasks.write');
    if (typeof api.tasks?.update !== 'function') {
      throw new Error('TaskNotes tasks.update API is unavailable.');
    }
    const correlationId = makeCorrelationId('update');
    this.trackCorrelation(correlationId);
    const updated = await api.tasks.update(taskPath, updates, {
      source: SUPER_TUTOR_EVENT_SOURCE,
      correlationId,
    });
    await this.syncLinkStatus(taskPath, updated.status);
    return updated;
  }

  /**
   * Completes a TaskNotes task and updates only the lightweight learning-task progress link.
   * Never mutates MasteryEngine — mastery remains strictly evidence-based.
   */
  async completeTask(taskPath: string): Promise<TaskNotesTaskRecord> {
    await this.ensureLoaded();
    const api = this.requireCapability('tasks.write');
    if (typeof api.tasks?.complete !== 'function') {
      throw new Error('TaskNotes tasks.complete API is unavailable.');
    }
    const correlationId = makeCorrelationId('complete');
    this.trackCorrelation(correlationId);
    const completed = await api.tasks.complete(taskPath, undefined, {
      source: SUPER_TUTOR_EVENT_SOURCE,
      correlationId,
    });
    await this.syncLinkStatus(taskPath, completed.status || 'done');
    return completed;
  }

  async linkLearningObjective(input: {
    readonly taskPath: string;
    readonly topicId: string;
    readonly kpId?: string;
    readonly objectiveTitle: string;
    readonly sourceRef?: string;
    readonly status?: string;
  }): Promise<LearningTaskLink> {
    await this.ensureLoaded();
    const existing = [...this.links.values()].find(
      l => l.taskPath === input.taskPath && l.topicId === input.topicId && (l.kpId ?? '') === (input.kpId ?? ''),
    );
    const now = new Date().toISOString();
    const status = input.status ?? existing?.lastKnownStatus ?? 'open';
    const record: LearningTaskLink = {
      linkId: existing?.linkId ?? `tnlink_${Date.now()}_${this.links.size + 1}`,
      taskPath: input.taskPath,
      topicId: input.topicId,
      ...(input.kpId ? { kpId: input.kpId } : {}),
      objectiveTitle: input.objectiveTitle.trim(),
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      lastKnownStatus: status,
      ...(isCompletedStatus(status) ? { completedAt: existing?.completedAt ?? now } : {}),
      updatedAt: now,
    };
    this.links.set(record.linkId, record);
    await this.persistLinks();
    return record;
  }

  listLearningLinks(topicId?: string): readonly LearningTaskLink[] {
    const all = [...this.links.values()];
    return topicId ? all.filter(l => l.topicId === topicId) : all;
  }

  getObjectiveTaskProgress(topicId: string): {
    readonly total: number;
    readonly completed: number;
    readonly open: number;
    readonly links: readonly LearningTaskLink[];
  } {
    const links = this.listLearningLinks(topicId);
    const completed = links.filter(l => isCompletedStatus(l.lastKnownStatus)).length;
    return {
      total: links.length,
      completed,
      open: links.length - completed,
      links,
    };
  }

  async getTaskTime(taskPath: string): Promise<{ readonly taskTime: unknown; readonly activeEntries: readonly unknown[] }> {
    const api = this.requireCapability('time.read');
    const taskTime = typeof api.time?.task === 'function' ? await api.time.task(taskPath) : null;
    const activeEntries = typeof api.time?.active === 'function' ? await api.time.active() : [];
    return { taskTime, activeEntries: Array.isArray(activeEntries) ? activeEntries : [] };
  }

  async startTaskTimer(taskPath: string): Promise<unknown> {
    const api = this.requireCapability('time.write');
    if (typeof api.time?.start !== 'function') throw new Error('TaskNotes time.start API is unavailable.');
    const correlationId = makeCorrelationId('time-start');
    this.trackCorrelation(correlationId);
    return api.time.start(taskPath, undefined, { source: SUPER_TUTOR_EVENT_SOURCE, correlationId });
  }

  async stopTaskTimer(taskPath: string): Promise<unknown> {
    const api = this.requireCapability('time.write');
    if (typeof api.time?.stop !== 'function') throw new Error('TaskNotes time.stop API is unavailable.');
    const correlationId = makeCorrelationId('time-stop');
    this.trackCorrelation(correlationId);
    return api.time.stop(taskPath, { source: SUPER_TUTOR_EVENT_SOURCE, correlationId });
  }

  async getPomodoroStatus(): Promise<Record<string, unknown>> {
    const api = this.requireCapability('pomodoro.read');
    if (typeof api.pomodoro?.status !== 'function') throw new Error('TaskNotes pomodoro.status API is unavailable.');
    return api.pomodoro.status();
  }

  async startPomodoro(input: { readonly taskPath?: string; readonly durationMinutes?: number } = {}): Promise<unknown> {
    const api = this.requireCapability('pomodoro.write');
    if (typeof api.pomodoro?.start !== 'function') throw new Error('TaskNotes pomodoro.start API is unavailable.');
    const correlationId = makeCorrelationId('pomo-start');
    this.trackCorrelation(correlationId);
    const ctx: TaskNotesMutationContext = { source: SUPER_TUTOR_EVENT_SOURCE, correlationId };
    if (input.taskPath && typeof api.pomodoro.assignTask === 'function') {
      await api.pomodoro.assignTask(input.taskPath, ctx);
    }
    return api.pomodoro.start(
      {
        ...(input.taskPath ? { taskPath: input.taskPath } : {}),
        ...(input.durationMinutes ? { durationMinutes: input.durationMinutes } : {}),
      },
      ctx,
    );
  }

  async stopPomodoro(): Promise<unknown> {
    const api = this.requireCapability('pomodoro.write');
    if (typeof api.pomodoro?.stop !== 'function') throw new Error('TaskNotes pomodoro.stop API is unavailable.');
    const correlationId = makeCorrelationId('pomo-stop');
    this.trackCorrelation(correlationId);
    return api.pomodoro.stop({ source: SUPER_TUTOR_EVENT_SOURCE, correlationId });
  }

  async openTaskNote(taskPath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(taskPath);
    if (!(file instanceof TFile)) {
      throw new Error(`TaskNotes task file not found: ${taskPath}`);
    }
    await this.app.workspace.openLinkText(file.path, '', false);
  }

  /**
   * Subscribes to TaskNotes runtime events with source & correlationId loop-prevention.
   * Updates linked learning task progress/paths without ever modifying MasteryEngine.
   */
  subscribeTaskEvents(onEvent?: (payload: TaskNotesEventPayload) => void): () => void {
    const avail = this.detectAvailability();
    const api = this.getApi();
    if (!avail.available || !api || !avail.capabilities['tasks.events'] || typeof api.events?.on !== 'function') {
      return () => undefined;
    }

    const localUnsubs: Array<() => void> = [];
    for (const eventName of SUBSCRIBED_TASKNOTES_EVENTS) {
      const handler = (raw: unknown) => {
        const payload = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const source = typeof payload.source === 'string' ? payload.source : undefined;
        const correlationId = typeof payload.correlationId === 'string' ? payload.correlationId : undefined;
        if (source === SUPER_TUTOR_EVENT_SOURCE || (correlationId && this.seenCorrelations.has(correlationId))) {
          return;
        }
        const taskObj = payload.task && typeof payload.task === 'object'
          ? (payload.task as Partial<TaskNotesTaskRecord>)
          : undefined;
        const path = typeof payload.path === 'string' ? payload.path : taskObj?.path;
        const status = typeof payload.status === 'string' ? payload.status : taskObj?.status;
        const normalized: TaskNotesEventPayload = {
          event: eventName,
          ...(path ? { path } : {}),
          ...(typeof payload.oldPath === 'string' ? { oldPath: payload.oldPath } : {}),
          ...(typeof payload.newPath === 'string' ? { newPath: payload.newPath } : {}),
          ...(status ? { status } : {}),
          ...(source ? { source } : {}),
          ...(correlationId ? { correlationId } : {}),
          ...(taskObj ? { task: taskObj } : {}),
        };
        if (eventName === 'task.moved' && normalized.oldPath && normalized.newPath) {
          void this.handleTaskMoved(normalized.oldPath, normalized.newPath);
        } else if (path && (eventName === 'task.completed' || eventName === 'task.uncompleted' || eventName === 'task.status.changed' || eventName === 'task.updated')) {
          const nextStatus = eventName === 'task.completed' ? (status ?? 'done') : (status ?? 'open');
          void this.syncLinkStatus(path, nextStatus);
        }
        onEvent?.(normalized);
      };
      const maybeUnsub = api.events.on(eventName, handler);
      const unsub = typeof maybeUnsub === 'function'
        ? maybeUnsub
        : () => { api.events?.off?.(eventName, handler); };
      localUnsubs.push(unsub);
      this.unsubscribers.push(unsub);
    }

    return () => {
      for (const unsub of localUnsubs) unsub();
    };
  }

  dispose(): void {
    while (this.unsubscribers.length > 0) {
      const unsub = this.unsubscribers.pop();
      try { unsub?.(); } catch { /* ignore */ }
    }
  }

  private async syncLinkStatus(taskPath: string, status: string): Promise<void> {
    let changed = false;
    const now = new Date().toISOString();
    for (const [id, link] of this.links.entries()) {
      if (link.taskPath !== taskPath) continue;
      if (link.lastKnownStatus === status) continue;
      this.links.set(id, {
        ...link,
        lastKnownStatus: status,
        ...(isCompletedStatus(status) ? { completedAt: link.completedAt ?? now } : { completedAt: undefined }),
        updatedAt: now,
      });
      changed = true;
    }
    if (changed) await this.persistLinks();
  }

  private async handleTaskMoved(oldPath: string, newPath: string): Promise<void> {
    let changed = false;
    const now = new Date().toISOString();
    for (const [id, link] of this.links.entries()) {
      if (link.taskPath !== oldPath) continue;
      this.links.set(id, { ...link, taskPath: newPath, updatedAt: now });
      changed = true;
    }
    if (changed) await this.persistLinks();
  }
}
