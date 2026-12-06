import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import type { LearningEngineCoordinator } from '@/app/learning/LearningEngineCoordinator';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import type {
  CalendarEvent,
  CalendarViewMode,
  LearningPlanRecord,
  ProjectedCalendarItem,
  TaskBoardItem,
  TaskPriority,
  TaskStatus,
} from '@/core/platform/PlatformModels';

const DEFAULT_PLATFORM_ROOT = '.super-tutor/platform';
const MS_PER_DAY = 86_400_000;

function toIcsTimestamp(iso: string): string {
  return iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function fromIcsTimestamp(ics: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})T?(\d{2})?(\d{2})?(\d{2})?Z?$/.exec(ics.trim());
  if (!m) return new Date().toISOString();
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = m;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}.000Z`;
}

/**
 * Phase 6.1 (Calendar, Learning Plans, Recurring Events, All 3 SRS Projections & RFC 5545 ICS)
 * + Phase 6.2 (Kanban Task Board with objective linkage, history & AI task breakdown).
 */
export class CalendarAndTaskService {
  private readonly root: string;
  private readonly events = new Map<string, CalendarEvent>();
  private readonly plans = new Map<string, LearningPlanRecord>();
  private readonly tasks = new Map<string, TaskBoardItem>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly learningEngine?: LearningEngineCoordinator,
    private readonly executor?: TutorModelExecutor,
    root: string = DEFAULT_PLATFORM_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    const calPath = `${this.root}/calendar.json`;
    if (await this.adapter.exists(calPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(calPath)) as {
          events?: CalendarEvent[];
          plans?: LearningPlanRecord[];
        };
        this.events.clear();
        this.plans.clear();
        for (const e of parsed.events ?? []) this.events.set(e.id, e);
        for (const p of parsed.plans ?? []) this.plans.set(p.id, p);
      } catch {
        // Keep clean state
      }
    }
    const taskPath = `${this.root}/tasks.json`;
    if (await this.adapter.exists(taskPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(taskPath)) as { tasks?: TaskBoardItem[] };
        this.tasks.clear();
        for (const t of parsed.tasks ?? []) this.tasks.set(t.id, t);
      } catch {
        // Keep clean state
      }
    }
  }

  // ── 6.1 Calendar & Learning Plans ──────────────────────────────────────────

  async upsertEvent(input: Omit<CalendarEvent, 'id' | 'updatedAt'> & { readonly id?: string }): Promise<CalendarEvent> {
    const event: CalendarEvent = {
      id: input.id ?? `evt_${Date.now()}_${this.events.size + 1}`,
      title: input.title.trim(),
      ...(input.description ? { description: input.description } : {}),
      startIso: input.startIso,
      endIso: input.endIso,
      allDay: input.allDay,
      recurrence: input.recurrence,
      ...(input.recurrenceCount !== undefined ? { recurrenceCount: input.recurrenceCount } : {}),
      ...(input.linkedTopicId ? { linkedTopicId: input.linkedTopicId } : {}),
      ...(input.linkedTaskId ? { linkedTaskId: input.linkedTaskId } : {}),
      updatedAt: new Date().toISOString(),
    };
    this.events.set(event.id, event);
    await this.persistCalendar();
    return event;
  }

  async deleteEvent(eventId: string): Promise<boolean> {
    const deleted = this.events.delete(eventId);
    if (deleted) await this.persistCalendar();
    return deleted;
  }

  async upsertLearningPlan(input: Omit<LearningPlanRecord, 'id' | 'updatedAt'> & { readonly id?: string }): Promise<LearningPlanRecord> {
    const plan: LearningPlanRecord = {
      id: input.id ?? `plan_${Date.now()}_${this.plans.size + 1}`,
      title: input.title.trim(),
      topicIds: [...input.topicIds],
      targetHoursPerWeek: Math.max(0.5, input.targetHoursPerWeek),
      startDate: input.startDate,
      ...(input.endDate ? { endDate: input.endDate } : {}),
      active: input.active,
      updatedAt: new Date().toISOString(),
    };
    this.plans.set(plan.id, plan);
    await this.persistCalendar();
    return plan;
  }

  listLearningPlans(): LearningPlanRecord[] {
    return [...this.plans.values()];
  }

  /**
   * Projects manual/recurring events, Task Board deadlines, and due items from ALL 3
   * separate SRS engines (Mastery Path, Practice SM-2, Notes Flashcards) into a
   * daily, weekly, or monthly calendar window.
   */
  getProjectedCalendar(anchorIso: string, view: CalendarViewMode = 'week'): ProjectedCalendarItem[] {
    const startMs = Date.parse(anchorIso);
    const windowDays = view === 'day' ? 1 : view === 'week' ? 7 : 31;
    const endMs = startMs + windowDays * MS_PER_DAY;
    const items: ProjectedCalendarItem[] = [];

    // 1. Manual & recurring events
    for (const ev of this.events.values()) {
      const evStart = Date.parse(ev.startIso);
      const durationMs = Math.max(0, Date.parse(ev.endIso) - evStart);
      const count = ev.recurrence === 'none' ? 1 : Math.min(60, Math.max(1, ev.recurrenceCount ?? 8));
      const stepDays = ev.recurrence === 'daily' ? 1 : ev.recurrence === 'weekly' ? 7 : 30;
      for (let i = 0; i < count; i += 1) {
        const occStart = evStart + i * stepDays * MS_PER_DAY;
        if (occStart >= startMs && occStart <= endMs) {
          items.push({
            id: i === 0 ? ev.id : `${ev.id}#${i}`,
            title: ev.title,
            startIso: new Date(occStart).toISOString(),
            endIso: new Date(occStart + durationMs).toISOString(),
            source: 'manual',
            linkedId: ev.linkedTopicId ?? ev.linkedTaskId,
          });
        }
      }
    }

    // 2. Task deadlines
    for (const task of this.tasks.values()) {
      if (!task.dueIso || task.status === 'done') continue;
      const dueMs = Date.parse(task.dueIso);
      if (dueMs >= startMs && dueMs <= endMs) {
        items.push({
          id: `task:${task.id}`,
          title: `[Task] ${task.title}`,
          startIso: task.dueIso,
          endIso: task.dueIso,
          source: 'task_deadline',
          linkedId: task.id,
        });
      }
    }

    // 3. All 3 separate SRS engines projected independently
    if (this.learningEngine) {
      // Engine A: Mastery Path Adaptive Exponential SRS
      for (const topic of this.learningEngine.pathStore.listTopics()) {
        for (const item of this.learningEngine.listAdaptiveReviewQueue(topic.id, endMs, false)) {
          const t = item.state.nextReviewAtMs;
          if (t >= startMs && t <= endMs) {
            const iso = new Date(t).toISOString();
            items.push({
              id: `mastery:${topic.id}:${item.kpId}`,
              title: `[Mastery Review] ${topic.goal.title} — ${item.kpId}`,
              startIso: iso,
              endIso: iso,
              source: 'mastery_srs',
              linkedId: item.kpId,
            });
          }
        }
      }

      // Engine B: Practice SM-2
      for (const q of this.learningEngine.practiceBank.listAllQuestions()) {
        const t = q.sm2.nextReviewAtMs;
        if (t >= startMs && t <= endMs) {
          const iso = new Date(t).toISOString();
          items.push({
            id: `sm2:${q.questionId}`,
            title: `[Practice SM-2] ${q.prompt.slice(0, 60)}`,
            startIso: iso,
            endIso: iso,
            source: 'practice_sm2',
            linkedId: q.questionId,
          });
        }
      }

      // Engine C: Notes Flashcards
      for (const card of this.learningEngine.listNoteFlashcards(false)) {
        const t = card.nextReviewAtMs;
        if (t >= startMs && t <= endMs) {
          const iso = new Date(t).toISOString();
          items.push({
            id: `flashcard:${card.cardId}`,
            title: `[Flashcard] ${card.front.slice(0, 60)}`,
            startIso: iso,
            endIso: iso,
            source: 'note_flashcard',
            linkedId: card.cardId,
          });
        }
      }
    }

    return items.sort((a, b) => a.startIso.localeCompare(b.startIso));
  }

  exportToIcs(): string {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Super Tutor//Obsidian Plugin//EN',
    ];
    for (const ev of this.events.values()) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${ev.id}@super-tutor`,
        `SUMMARY:${ev.title.replace(/\r?\n/g, ' ')}`,
        `DTSTART:${toIcsTimestamp(ev.startIso)}`,
        `DTEND:${toIcsTimestamp(ev.endIso)}`,
        ...(ev.recurrence !== 'none' ? [`RRULE:FREQ=${ev.recurrence.toUpperCase()};COUNT=${ev.recurrenceCount ?? 8}`] : []),
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');
    return `${lines.join('\r\n')}\r\n`;
  }

  async importFromIcs(icsContent: string): Promise<number> {
    const blocks = icsContent.split('BEGIN:VEVENT').slice(1);
    let imported = 0;
    for (const rawBlock of blocks) {
      const block = rawBlock.split('END:VEVENT')[0] ?? '';
      const summary = /^SUMMARY:(.+)$/m.exec(block)?.[1]?.trim();
      const dtStart = /^DTSTART[^:]*:(.+)$/m.exec(block)?.[1]?.trim();
      const dtEnd = /^DTEND[^:]*:(.+)$/m.exec(block)?.[1]?.trim();
      if (!summary || !dtStart) continue;
      await this.upsertEvent({
        title: summary,
        startIso: fromIcsTimestamp(dtStart),
        endIso: fromIcsTimestamp(dtEnd ?? dtStart),
        allDay: false,
        recurrence: 'none',
      });
      imported += 1;
    }
    return imported;
  }

  // ── 6.2 Kanban Task Board ──────────────────────────────────────────────────

  async createTask(input: {
    readonly title: string;
    readonly description?: string;
    readonly priority?: TaskPriority;
    readonly dueIso?: string;
    readonly linkedTopicId?: string;
    readonly linkedKpId?: string;
  }): Promise<TaskBoardItem> {
    const now = new Date().toISOString();
    const task: TaskBoardItem = {
      id: `task_${Date.now()}_${this.tasks.size + 1}`,
      title: input.title.trim(),
      ...(input.description ? { description: input.description } : {}),
      status: 'todo',
      priority: input.priority ?? 'medium',
      ...(input.dueIso ? { dueIso: input.dueIso } : {}),
      ...(input.linkedTopicId ? { linkedTopicId: input.linkedTopicId } : {}),
      ...(input.linkedKpId ? { linkedKpId: input.linkedKpId } : {}),
      history: [],
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(task.id, task);
    await this.persistTasks();
    return task;
  }

  async transitionTaskStatus(taskId: string, toStatus: TaskStatus, note?: string): Promise<TaskBoardItem> {
    const prev = this.tasks.get(taskId);
    if (!prev) throw new Error(`Task "${taskId}" not found.`);
    const now = new Date().toISOString();
    const updated: TaskBoardItem = {
      ...prev,
      status: toStatus,
      history: [
        ...prev.history,
        { timestamp: now, fromStatus: prev.status, toStatus, ...(note ? { note } : {}) },
      ],
      updatedAt: now,
    };
    this.tasks.set(taskId, updated);
    await this.persistTasks();
    return updated;
  }

  async generateAiTasksForObjective(topicId: string, kpId: string, objectiveTitle: string): Promise<TaskBoardItem[]> {
    let titles = [`Review core concepts for ${objectiveTitle}`, `Complete practice set for ${objectiveTitle}`];
    if (this.executor) {
      const raw = await this.executor({
        systemPrompt: 'Break a learning objective into 2-3 actionable study tasks. Return JSON string array.',
        userPrompt: `Objective: ${objectiveTitle}`,
      });
      const match = /\[[\s\S]*\]/.exec(raw);
      if (match) {
        try {
          const parsed = JSON.parse(match[0]) as string[];
          if (Array.isArray(parsed) && parsed.length > 0) titles = parsed.slice(0, 4);
        } catch {
          // Keep default breakdown
        }
      }
    }
    const created: TaskBoardItem[] = [];
    for (const title of titles) {
      created.push(await this.createTask({
        title: String(title),
        linkedTopicId: topicId,
        linkedKpId: kpId,
      }));
    }
    return created;
  }

  listTasks(status?: TaskStatus): TaskBoardItem[] {
    return [...this.tasks.values()]
      .filter(t => !status || t.status === status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private async persistCalendar(): Promise<void> {
    await this.writeJson(`${this.root}/calendar.json`, {
      version: 1,
      events: [...this.events.values()],
      plans: [...this.plans.values()],
    });
  }

  private async persistTasks(): Promise<void> {
    await this.writeJson(`${this.root}/tasks.json`, {
      version: 1,
      tasks: [...this.tasks.values()],
    });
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
