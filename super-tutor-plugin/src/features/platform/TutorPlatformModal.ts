import { type App, Modal, Notice } from 'obsidian';

import type {
  BackupSnapshotManifest,
  CalendarViewMode,
  MessagingChannelId,
  RestorePreviewReport,
  TaskStatus,
} from '@/core/platform/PlatformModels';
import type { TutorPlatformManagementPort } from '@/features/chat/ChatFeatureHost';

type PlatformTabId = 'calendar' | 'tasks' | 'analytics' | 'partners' | 'modules' | 'backup' | 'doctor';

/**
 * Obsidian-native Productivity, Collaboration & Platform Control Center:
 * Calendar (all 3 SRS projections + create/delete/ICS import & export), Kanban Tasks
 * (including AI breakdown), Real-Evidence Analytics, Partners/Profiles (isolated) &
 * 16 Channels with live health probes, Module Activation, Backup/Restore, and Doctor.
 */
export class TutorPlatformModal extends Modal {
  private activeTab: PlatformTabId = 'calendar';
  private calendarView: CalendarViewMode = 'week';
  private outputText = '';
  private lastBackup: BackupSnapshotManifest | null = null;
  private lastRestorePreview: RestorePreviewReport | null = null;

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
      this.renderCalendarTab(contentEl);
    } else if (this.activeTab === 'tasks') {
      this.renderTasksTab(contentEl);
    } else if (this.activeTab === 'analytics') {
      this.renderAnalyticsTab(contentEl);
    } else if (this.activeTab === 'partners') {
      this.renderPartnersTab(contentEl);
    } else if (this.activeTab === 'modules') {
      this.renderModulesTab(contentEl);
    } else if (this.activeTab === 'backup') {
      this.renderBackupTab(contentEl);
    } else {
      this.renderDoctorTab(contentEl);
    }

    if (this.outputText) {
      contentEl.createEl('pre', { text: this.outputText });
    }
  }

  private renderCalendarTab(contentEl: HTMLElement): void {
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

    const addRow = contentEl.createDiv();
    const titleInput = addRow.createEl('input', { attr: { type: 'text', placeholder: 'New study event title' } });
    const addBtn = addRow.createEl('button', { text: 'Create event', attr: { type: 'button' } });
    addBtn.addEventListener('click', () => {
      const title = titleInput.value.trim();
      if (!title) return;
      const start = new Date();
      const end = new Date(start.getTime() + 45 * 60 * 1000);
      void this.port.createCalendarEvent({
        title,
        startIso: start.toISOString(),
        endIso: end.toISOString(),
      }).then(() => {
        new Notice(`Created event "${title}".`);
        this.render();
      }).catch((err: unknown) => {
        new Notice(err instanceof Error ? err.message : String(err));
      });
    });

    const items = this.port.getProjectedCalendar(new Date().toISOString(), this.calendarView);
    const ul = contentEl.createEl('ul');
    for (const item of items.slice(0, 20)) {
      const li = ul.createEl('li', { text: `[${item.source}] ${item.startIso.slice(0, 10)} — ${item.title} ` });
      if (item.source === 'manual') {
        const delBtn = li.createEl('button', { text: 'Delete', attr: { type: 'button' } });
        delBtn.addEventListener('click', () => {
          void this.port.deleteCalendarEvent(item.id).then(() => this.render());
        });
      }
    }
  }

  private renderTasksTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const input = row.createEl('input', { attr: { type: 'text', placeholder: 'New study task or objective' } });
    const addBtn = row.createEl('button', { text: 'Add task', attr: { type: 'button' } });
    addBtn.addEventListener('click', () => {
      const title = input.value.trim();
      if (!title) return;
      void this.port.createTask(title).then(() => this.render()).catch((err: unknown) => {
        new Notice(err instanceof Error ? err.message : String(err));
      });
    });
    const aiBtn = row.createEl('button', { text: 'Break down objective', attr: { type: 'button' } });
    aiBtn.addEventListener('click', () => {
      const objectiveTitle = input.value.trim();
      if (!objectiveTitle) return;
      void this.port.generateAiTasksForObjective({
        topicId: 'active',
        objectiveTitle,
      }).then(created => {
        new Notice(`Created ${created.length} study task(s).`);
        this.render();
      }).catch((err: unknown) => {
        new Notice(err instanceof Error ? err.message : String(err));
      });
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
  }

  private renderAnalyticsTab(contentEl: HTMLElement): void {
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
  }

  private renderPartnersTab(contentEl: HTMLElement): void {
    const activeProfile = this.port.getActiveProfile();
    contentEl.createEl('h3', { text: 'Learner profiles (isolated storage)' });
    contentEl.createEl('p', { text: `Active learner profile: ${activeProfile.displayName} (${activeProfile.id})` });

    const profRow = contentEl.createDiv();
    const profInput = profRow.createEl('input', { attr: { type: 'text', placeholder: 'New learner profile name' } });
    const createProfBtn = profRow.createEl('button', { text: 'Create profile', attr: { type: 'button' } });
    createProfBtn.addEventListener('click', () => {
      const name = profInput.value.trim();
      if (!name) return;
      const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      void this.port.createLearnerProfile(id, name).then(() => {
        new Notice(`Created profile "${name}".`);
        this.render();
      });
    });

    const profList = contentEl.createEl('ul');
    for (const prof of this.port.listLearnerProfiles()) {
      const li = profList.createEl('li', { text: `${prof.displayName} (${prof.id})${prof.active ? ' [active]' : ''} ` });
      if (!prof.active) {
        const swBtn = li.createEl('button', { text: 'Switch', attr: { type: 'button' } });
        swBtn.addEventListener('click', () => {
          void this.port.switchLearnerProfile(prof.id).then(() => {
            new Notice(`Switched to profile "${prof.displayName}".`);
            this.render();
          });
        });
      }
    }

    contentEl.createEl('h3', { text: 'External messaging channels' });
    const channels = this.port.listChannels();
    const chRow = contentEl.createDiv();
    const chSelect = chRow.createEl('select');
    for (const c of channels) {
      chSelect.createEl('option', {
        text: `${c.channelId} (${c.healthStatus})`,
        attr: { value: c.channelId },
      });
    }
    const probeBtn = chRow.createEl('button', { text: 'Probe channel health', attr: { type: 'button' } });
    probeBtn.addEventListener('click', () => {
      const cid = chSelect.value as MessagingChannelId;
      void this.port.probeChannelHealth(cid).then(status => {
        this.outputText = `Channel ${status.channelId}: connected=${String(status.connected)}, health=${status.healthStatus}${status.lastError ? ` (${status.lastError})` : ''}`;
        this.render();
      });
    });
    contentEl.createEl('p', {
      text: `External channels (${channels.length}): ${channels.map(c => `${c.channelId}:${c.healthStatus}`).join(', ')}`,
    });
  }

  private renderModulesTab(contentEl: HTMLElement): void {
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
  }

  private renderBackupTab(contentEl: HTMLElement): void {
    const bar = contentEl.createDiv();
    const bkpBtn = bar.createEl('button', { text: 'Create backup snapshot', attr: { type: 'button' } });
    bkpBtn.addEventListener('click', () => {
      void this.port.createBackupSnapshot().then(snap => {
        this.lastBackup = snap;
        this.lastRestorePreview = null;
        this.outputText = `Backup ${snap.backupId}: ${snap.fileCount} files (${snap.totalBytes} bytes), checksum ${snap.checksumHex.slice(0, 16)}... (credentials excluded).`;
        new Notice(`Created backup (${snap.fileCount} files).`);
        this.render();
      });
    });

    if (this.lastBackup) {
      const snap = this.lastBackup;
      const previewBtn = bar.createEl('button', { text: 'Preview restore', attr: { type: 'button' } });
      previewBtn.addEventListener('click', () => {
        void this.port.previewRestore(snap).then(report => {
          this.lastRestorePreview = report;
          this.outputText = `Restore preview: checksumValid=${String(report.checksumValid)}, create=${report.filesToCreate.length}, overwrite=${report.filesToOverwrite.length}, errors=${report.integrityErrors.length}`;
          this.render();
        });
      });

      if (this.lastRestorePreview?.checksumValid && this.lastRestorePreview.integrityErrors.length === 0) {
        const restoreBtn = bar.createEl('button', { text: 'Authorize and restore', attr: { type: 'button' } });
        restoreBtn.addEventListener('click', () => {
          void this.port.applyRestore(snap, { authorized: true }).then(res => {
            new Notice(`Restored ${res.restoredCount} plugin files.`);
            this.render();
          });
        });
      }
    }
  }

  private renderDoctorTab(contentEl: HTMLElement): void {
    const report = this.port.runDoctor();
    contentEl.createEl('p', { text: `Overall health: ${report.overallStatus}` });
    const ul = contentEl.createEl('ul');
    for (const check of report.checks) {
      ul.createEl('li', { text: `[${check.status}] (${check.category}) ${check.message}` });
    }
  }
}
