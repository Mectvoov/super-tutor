import { type App, Modal, Notice } from 'obsidian';

import type { CalendarViewMode, TaskStatus } from '@/core/platform/PlatformModels';
import type { TutorPlatformManagementPort } from '@/features/chat/ChatFeatureHost';

type PlatformTabId = 'calendar' | 'tasks' | 'analytics' | 'partners' | 'modules' | 'backup' | 'doctor';

/**
 * Obsidian-native Productivity, Collaboration & Platform Control Center:
 * Calendar (all 3 SRS projections + ICS), Kanban Tasks, Real-Evidence Analytics,
 * Partners/Profiles & 16 Channels, Module Activation, Backup/Restore, and Doctor.
 */
export class TutorPlatformModal extends Modal {
  private activeTab: PlatformTabId = 'calendar';
  private calendarView: CalendarViewMode = 'week';
  private outputText = '';

  constructor(
    app: App,
    private readonly port: TutorPlatformManagementPort,
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Productivity, collaboration, and platform' });

    const nav = contentEl.createDiv();
    const tabs: readonly { readonly id: PlatformTabId; readonly label: string }[] = [
      { id: 'calendar', label: 'Calendar' },
      { id: 'tasks', label: 'Task board' },
      { id: 'analytics', label: 'Analytics' },
      { id: 'partners', label: 'Partners and channels' },
      { id: 'modules', label: 'Modules' },
      { id: 'backup', label: 'Backup' },
      { id: 'doctor', label: 'Doctor' },
    ];
    for (const tab of tabs) {
      const btn = nav.createEl('button', { text: tab.label, attr: { type: 'button' } });
      btn.addEventListener('click', () => {
        this.activeTab = tab.id;
        this.render();
      });
    }

    if (this.activeTab === 'calendar') {
      const bar = contentEl.createDiv();
      for (const mode of ['day', 'week', 'month'] as const) {
        const btn = bar.createEl('button', { text: mode, attr: { type: 'button' } });
        btn.addEventListener('click', () => {
          this.calendarView = mode;
          this.render();
        });
      }
      const icsBtn = bar.createEl('button', { text: 'Export calendar file', attr: { type: 'button' } });
      icsBtn.addEventListener('click', () => {
        this.outputText = this.port.exportCalendarIcs();
        this.render();
      });

      const items = this.port.getProjectedCalendar(new Date().toISOString(), this.calendarView);
      const ul = contentEl.createEl('ul');
      for (const item of items.slice(0, 20)) {
        ul.createEl('li', { text: `[${item.source}] ${item.startIso.slice(0, 10)} — ${item.title}` });
      }
    } else if (this.activeTab === 'tasks') {
      const row = contentEl.createDiv();
      const input = row.createEl('input', { attr: { type: 'text', placeholder: 'New study task' } });
      const addBtn = row.createEl('button', { text: 'Add task', attr: { type: 'button' } });
      addBtn.addEventListener('click', () => {
        const title = input.value.trim();
        if (!title) return;
        void this.port.createTask(title).then(() => this.render());
      });
      const tasks = this.port.listTasks();
      const ul = contentEl.createEl('ul');
      for (const t of tasks.slice(0, 15)) {
        const li = ul.createEl('li', { text: `[${t.status}] ${t.title} ` });
        const nextStatus: TaskStatus = t.status === 'todo'
          ? 'in_progress'
          : t.status === 'in_progress'
            ? 'review'
            : 'done';
        if (t.status !== 'done') {
          const moveBtn = li.createEl('button', { text: `Move to ${nextStatus}`, attr: { type: 'button' } });
          moveBtn.addEventListener('click', () => {
            void this.port.transitionTaskStatus(t.id, nextStatus).then(() => this.render());
          });
        }
      }
    } else if (this.activeTab === 'analytics') {
      const snap = this.port.getAnalyticsSnapshot();
      contentEl.createEl('p', {
        text: `Topics: ${snap.totalTopics} | Objectives mastered: ${snap.masteredObjectives}/${snap.totalObjectives} | Attempts: ${snap.totalAttempts} (${Math.round(snap.attemptAccuracy * 100)}%)`,
      });
      contentEl.createEl('p', {
        text: `Due reviews — Mastery path: ${snap.srsSummary.masteryPathDue}, Practice: ${snap.srsSummary.practiceSm2Due}, Flashcards: ${snap.srsSummary.noteFlashcardsDue}/${snap.srsSummary.noteFlashcardsTotal}`,
      });
      contentEl.createEl('p', {
        text: `Reading: ${snap.readingSummary.completedItems}/${snap.readingSummary.totalItems} completed (${snap.readingSummary.totalMinutesSpent} min) | Journal entries: ${snap.journalEntryCount}`,
      });
    } else if (this.activeTab === 'partners') {
      const activeProfile = this.port.getActiveProfile();
      contentEl.createEl('p', { text: `Active learner profile: ${activeProfile.displayName} (${activeProfile.id})` });
      const channels = this.port.listChannels();
      contentEl.createEl('p', {
        text: `External channels (${channels.length}): ${channels.map(c => `${c.channelId}:${c.connected ? 'on' : 'off'}`).join(', ')}`,
      });
    } else if (this.activeTab === 'modules') {
      const mods = this.port.listModules();
      const ul = contentEl.createEl('ul');
      for (const m of mods) {
        const li = ul.createEl('li', { text: `${m.name} (${m.id}) — ${m.readinessStatus} ` });
        const toggleBtn = li.createEl('button', {
          text: m.enabled ? 'Disable' : 'Enable',
          attr: { type: 'button' },
        });
        toggleBtn.addEventListener('click', () => {
          void this.port.setModuleEnabled(m.id, !m.enabled).then(() => this.render());
        });
      }
    } else if (this.activeTab === 'backup') {
      const bkpBtn = contentEl.createEl('button', { text: 'Create backup snapshot', attr: { type: 'button' } });
      bkpBtn.addEventListener('click', () => {
        void this.port.createBackupSnapshot().then(snap => {
          this.outputText = JSON.stringify(snap, null, 2);
          new Notice(`Created backup (${snap.fileCount} files).`);
          this.render();
        });
      });
    } else {
      const report = this.port.runDoctor();
      contentEl.createEl('p', { text: `Overall health: ${report.overallStatus}` });
      const ul = contentEl.createEl('ul');
      for (const check of report.checks) {
        ul.createEl('li', { text: `[${check.status}] (${check.category}) ${check.message}` });
      }
    }

    if (this.outputText) {
      contentEl.createEl('pre', { text: this.outputText });
    }
  }
}
