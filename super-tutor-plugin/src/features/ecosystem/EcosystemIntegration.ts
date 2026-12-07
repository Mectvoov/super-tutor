import { type App, Modal, TFile, TFolder } from 'obsidian';

import { type EcosystemRequest, type EcosystemResult, type EcosystemTarget, vaultPath } from '@/core/session-tools/EcosystemTool';
import { t } from '@/i18n/i18n';

import { CanvasIntegration } from './CanvasIntegration';
import { EcosystemConflict } from './EcosystemRevision';
import { EXCALIDRAW_ID, ExcalidrawIntegration, getAutomateFactory } from './ExcalidrawIntegration';
import { PdfIntegration, type PdfIntegrationHooks } from './PdfIntegration';
import {
  type LearningDeckLink,
  type SpacedRepetitionDeckStore,
  type SpacedRepetitionHooks,
  SpacedRepetitionIntegration,
} from './SpacedRepetitionIntegration';
import {
  type LearningTaskLink,
  type TaskNotesEventPayload,
  TaskNotesIntegration,
  type TaskNotesLinkStore,
} from './TaskNotesIntegration';

interface PluginInventory {
  plugins?: { manifests?: Record<string, { version: string }>; enabledPlugins?: Set<string> };
  internalPlugins?: { plugins?: Record<string, { enabled?: boolean }> };
  viewRegistry?: { getTypeByExtension?(extension: string): string | undefined };
}

type Confirm = (session: string, request: EcosystemRequest, signal: AbortSignal) => Promise<boolean>;
const result = (data: unknown): EcosystemResult => ({ status: 'ok', data });

export class EcosystemIntegration {
  private readonly canvas: CanvasIntegration;
  private readonly excalidraw: ExcalidrawIntegration;
  private readonly pdf: PdfIntegration;
  readonly tasknotes: TaskNotesIntegration;
  readonly spacedRepetition: SpacedRepetitionIntegration;
  private readonly writing = new Set<string>();
  private readonly originByPath = new Map<string, { session: string; profile: string }>();

  constructor(private readonly app: App, private readonly activeProfile: () => string,
    private readonly confirm: Confirm = (session, request, signal) => confirmInObsidian(app, session, request, signal),
    pdfHooks: PdfIntegrationHooks = {},
    taskNotesLinkStore?: TaskNotesLinkStore,
    srDeckStore?: SpacedRepetitionDeckStore,
    srHooks: SpacedRepetitionHooks = {}) {
    this.canvas = new CanvasIntegration(app);
    this.excalidraw = new ExcalidrawIntegration(app);
    this.pdf = new PdfIntegration(app, pdfHooks);
    this.tasknotes = new TaskNotesIntegration(app, taskNotesLinkStore);
    this.spacedRepetition = new SpacedRepetitionIntegration(app, srDeckStore, srHooks);
  }

  loadTaskNotes(): Promise<void> {
    return this.tasknotes.load();
  }

  loadSpacedRepetition(): Promise<void> {
    return this.spacedRepetition.load();
  }

  listSpacedRepetitionDecks(topicId?: string): readonly LearningDeckLink[] {
    return this.spacedRepetition.listDeckLinks(topicId);
  }

  subscribeTaskNotesEvents(onEvent?: (payload: TaskNotesEventPayload) => void): () => void {
    return this.tasknotes.subscribeTaskEvents(onEvent);
  }

  listTaskNotesLinks(topicId?: string): readonly LearningTaskLink[] {
    return this.tasknotes.listLearningLinks(topicId);
  }

  dispose(): void {
    this.tasknotes.dispose();
  }

  readActivePdf(targetPath?: string) {
    return this.pdf.readActiveContext(targetPath);
  }

  origin(path: string): string | undefined {
    const entry = this.originByPath.get(path);
    return entry?.profile === this.activeProfile() ? entry.session : undefined;
  }

  status(target: EcosystemTarget) {
    if (target === 'pdf') return this.pdf.status();
    if (target === 'tasknotes') return this.tasknotes.detectAvailability();
    if (target === 'spaced_repetition') return this.spacedRepetition.detectAvailability();
    // Obsidian does not publish a plugin inventory API. Use host metadata only as a fail-closed availability signal.
    const inventory = this.app as App & PluginInventory;
    const manifest = inventory.plugins?.manifests?.[EXCALIDRAW_ID];
    const installed = target === 'canvas' ? !!inventory.internalPlugins?.plugins?.canvas : !!manifest;
    const enabled = target === 'canvas' ? inventory.internalPlugins?.plugins?.canvas?.enabled === true
      : inventory.plugins?.enabledPlugins?.has(EXCALIDRAW_ID) === true;
    const version = target === 'canvas' ? 'JSON Canvas 1.0' : manifest?.version;
    const compatible = target === 'canvas' || /^2\.29\.([4-9]|[1-9]\d+)$/.test(version ?? '');
    const api = target === 'canvas' ? typeof this.app.vault.process === 'function'
      && inventory.viewRegistry?.getTypeByExtension?.('canvas') === 'canvas' : !!getAutomateFactory();
    const available = installed && enabled && compatible && api;
    return { installed, enabled, version, compatible, api, available, capabilities: available ? ['open', 'read', 'create', 'patch'] : [] };
  }

  async invoke(session: string, request: EcosystemRequest, signal: AbortSignal): Promise<EcosystemResult> {
    const { action, target, path, operations, revision } = request;
    const availability = this.status(target);
    if (action === 'status') return result(availability);
    if (target === 'spaced_repetition') {
      return this.invokeSpacedRepetition(session, request, signal);
    }
    if (!availability.available) return { status: 'unavailable', message: `${target} unavailable. Use the inline Super Tutor whiteboard or diagram.` };

    if (target === 'pdf') {
      return this.invokePdf(session, request, signal);
    }
    if (target === 'tasknotes') {
      return this.invokeTaskNotes(session, request, signal);
    }
    const canvas = target === 'canvas';
    if (!vaultPath(path) || !(canvas ? path.endsWith('.canvas') : path.endsWith('.md') || (action !== 'create' && path.endsWith('.excalidraw')))) {
      return { status: 'error', message: 'Use a supported Vault-relative file path.' };
    }
    const writing = action === 'create' || action === 'patch';
    const profile = this.activeProfile();
    if (writing && this.writing.has(path)) return { status: 'conflict', message: 'Another request already holds this file.' };
    if (writing) this.writing.add(path);
    try {
      signal.throwIfAborted();
      if (!await this.confirm(session, request, signal)) return signal.aborted
        ? { status: 'cancelled', message: 'The operation was cancelled.' } : { status: 'denied', message: 'The learner declined the operation.' };
      signal.throwIfAborted();
      if (profile !== this.activeProfile()) return { status: 'cancelled', message: 'The learner profile changed.' };
      if (!this.status(target).available) return { status: 'unavailable', message: `${target} is no longer available.` };
      const file = this.app.vault.getAbstractFileByPath(path);
      let data: unknown;
      let originPath = path;
      if (action === 'create') {
        const folder = path.includes('/') ? this.app.vault.getAbstractFileByPath(path.slice(0, path.lastIndexOf('/'))) : this.app.vault.getRoot();
        if (!(folder instanceof TFolder) || file) throw new Error('Choose a new filename in an existing Vault folder.');
        const created = canvas ? { path: (await this.canvas.create(path, operations)).path }
          : await this.excalidraw.create(path, operations, signal);
        data = created;
        originPath = created.path;
      } else {
        if (!(file instanceof TFile)) throw new Error('File not found.');
        if (action === 'open') {
          const leaf = canvas ? this.app.workspace.getLeaf('tab') : await this.excalidraw.open(file);
          if (canvas) await leaf.openFile(file);
          await this.app.workspace.revealLeaf(leaf);
          data = { path };
        } else if (action === 'read') {
          data = { path, ...await (canvas ? this.canvas.read(file) : this.excalidraw.read(file, signal)) };
        } else {
          if (!revision) throw new Error('Read the current revision before updating.');
          const canWriteCanvas = () => !this.app.workspace.getLeavesOfType('canvas').some(leaf => leaf.getViewState().state?.file === path);
          data = canvas ? { path, revision: await this.canvas.patch(file, revision, operations, signal, canWriteCanvas) }
            : await this.excalidraw.patch(file, revision, operations, signal);
        }
      }
      this.originByPath.set(originPath, { session, profile });
      return result(data);
    } catch (error) {
      return { status: signal.aborted ? 'cancelled' : error instanceof EcosystemConflict ? 'conflict' : 'error',
        message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (writing) this.writing.delete(path);
    }
  }

  private async invokePdf(session: string, request: EcosystemRequest, signal: AbortSignal): Promise<EcosystemResult> {
    const { action, path, page, notePath, quote, annotation } = request;
    const profile = this.activeProfile();
    const lockKey = action === 'annotate' ? (notePath ?? path ?? 'pdf-annotate') : '';
    if (lockKey && this.writing.has(lockKey)) return { status: 'conflict', message: 'Another request already holds this study note.' };
    if (lockKey) this.writing.add(lockKey);
    try {
      signal.throwIfAborted();
      if (action === 'annotate') {
        if (!await this.confirm(session, request, signal)) {
          return signal.aborted
            ? { status: 'cancelled', message: 'The operation was cancelled.' }
            : { status: 'denied', message: 'The learner declined the annotation write.' };
        }
        signal.throwIfAborted();
        if (profile !== this.activeProfile()) return { status: 'cancelled', message: 'The learner profile changed.' };
        if (!path || typeof page !== 'number') throw new Error('PDF path and 1-based page number are required.');
        const saved = await this.pdf.createAnnotationNote({ pdfPath: path, page, notePath, quote, annotation });
        this.originByPath.set(saved.pdfPath, { session, profile });
        return result(saved);
      }
      if (action === 'open') {
        if (!path) throw new Error('PDF path is required to open a page.');
        const opened = await this.pdf.openAtPage(path, page ?? 1);
        this.originByPath.set(opened.path, { session, profile });
        return result(opened);
      }
      if (action === 'read') {
        const ctx = await this.pdf.readActiveContext(path);
        this.originByPath.set(ctx.path, { session, profile });
        return result(ctx);
      }
      return { status: 'error', message: `Unsupported PDF action: ${action}` };
    } catch (error) {
      return {
        status: signal.aborted ? 'cancelled' : error instanceof EcosystemConflict ? 'conflict' : 'error',
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (lockKey) this.writing.delete(lockKey);
    }
  }

  private async invokeTaskNotes(session: string, request: EcosystemRequest, signal: AbortSignal): Promise<EcosystemResult> {
    const { action, path, view, topicId, kpId, title, priority, due, scheduled, statusValue, timerAction } = request;
    const profile = this.activeProfile();
    const isMutating = action === 'create' || action === 'patch' || action === 'complete' || action === 'timer';
    const lockKey = isMutating ? `tasknotes:${path ?? title ?? timerAction ?? 'op'}` : '';
    if (lockKey && this.writing.has(lockKey)) return { status: 'conflict', message: 'Another TaskNotes operation is already in progress.' };
    if (lockKey) this.writing.add(lockKey);
    try {
      signal.throwIfAborted();
      if (isMutating) {
        if (!await this.confirm(session, request, signal)) {
          return signal.aborted
            ? { status: 'cancelled', message: 'The operation was cancelled.' }
            : { status: 'denied', message: 'The learner declined the TaskNotes operation.' };
        }
        signal.throwIfAborted();
        if (profile !== this.activeProfile()) return { status: 'cancelled', message: 'The learner profile changed.' };
      }

      if (action === 'read') {
        const tasks = await this.tasknotes.listTasks({ view, topicId, limit: 50 });
        const caps = this.tasknotes.getCapabilities();
        const timeInfo = path && caps['time.read'] ? await this.tasknotes.getTaskTime(path) : undefined;
        const pomodoro = caps['pomodoro.read'] ? await this.tasknotes.getPomodoroStatus() : undefined;
        return result({
          tasks,
          ...(topicId ? { objectiveProgress: this.tasknotes.getObjectiveTaskProgress(topicId) } : {}),
          ...(timeInfo ? { time: timeInfo } : {}),
          ...(pomodoro ? { pomodoro } : {}),
        });
      }
      if (action === 'open') {
        if (!path) throw new Error('TaskNotes task path is required.');
        await this.tasknotes.openTaskNote(path);
        this.originByPath.set(path, { session, profile });
        return result({ path });
      }
      if (action === 'create') {
        if (!title) throw new Error('Task title is required.');
        const created = await this.tasknotes.createTask({
          title,
          priority,
          due,
          scheduled,
          topicId,
          kpId,
          objectiveTitle: title,
        });
        this.originByPath.set(created.task.path, { session, profile });
        return result(created);
      }
      if (action === 'patch') {
        if (!path) throw new Error('Task path is required.');
        const updated = await this.tasknotes.updateTask(path, {
          ...(title ? { title } : {}),
          ...(priority ? { priority } : {}),
          ...(due ? { due } : {}),
          ...(scheduled ? { scheduled } : {}),
          ...(statusValue ? { status: statusValue } : {}),
        });
        return result(updated);
      }
      if (action === 'complete') {
        if (!path) throw new Error('Task path is required.');
        const completed = await this.tasknotes.completeTask(path);
        return result({ task: completed, masteryNote: 'Task completion updates task progress only; knowledge mastery requires assessment evidence.' });
      }
      if (action === 'timer') {
        if (timerAction === 'start' && path) return result(await this.tasknotes.startTaskTimer(path));
        if (timerAction === 'stop' && path) return result(await this.tasknotes.stopTaskTimer(path));
        if (timerAction === 'pomodoro_start') return result(await this.tasknotes.startPomodoro({ taskPath: path }));
        if (timerAction === 'pomodoro_stop') return result(await this.tasknotes.stopPomodoro());
        throw new Error('Invalid TaskNotes timer action.');
      }
      return { status: 'error', message: `Unsupported TaskNotes action: ${action}` };
    } catch (error) {
      return {
        status: signal.aborted ? 'cancelled' : error instanceof EcosystemConflict ? 'conflict' : 'error',
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (lockKey) this.writing.delete(lockKey);
    }
  }

  private async invokeSpacedRepetition(session: string, request: EcosystemRequest, signal: AbortSignal): Promise<EcosystemResult> {
    const { action, path, deckTag, cards, topicId, kpId } = request;
    const profile = this.activeProfile();
    if (action === 'review') {
      const exec = this.spacedRepetition.executeReviewCommand();
      return exec.executed ? result(exec) : { status: 'unavailable', message: exec.error ?? 'Spaced Repetition plugin is unavailable.' };
    }
    const lockKey = action === 'create' && path ? `sr:${path}` : '';
    if (lockKey && this.writing.has(lockKey)) return { status: 'conflict', message: 'Another flashcard write is already in progress.' };
    if (lockKey) this.writing.add(lockKey);
    try {
      signal.throwIfAborted();
      if (action === 'create') {
        if (!await this.confirm(session, request, signal)) {
          return signal.aborted
            ? { status: 'cancelled', message: 'The operation was cancelled.' }
            : { status: 'denied', message: 'The learner declined creating flashcards.' };
        }
        signal.throwIfAborted();
        if (profile !== this.activeProfile()) return { status: 'cancelled', message: 'The learner profile changed.' };
        if (!path || !cards || cards.length === 0) throw new Error('Deck note path and flashcards are required.');
        const saved = await this.spacedRepetition.createCardsInDeck({
          notePath: path,
          deckTag: deckTag ?? '#flashcards',
          cards,
          topicId,
          kpId,
        });
        this.originByPath.set(saved.notePath, { session, profile });
        return result(saved);
      }
      if (action === 'read') {
        if (!path) throw new Error('Deck note path is required.');
        const deck = await this.spacedRepetition.readDeckNote(path);
        return result(deck);
      }
      if (action === 'open') {
        if (!path) throw new Error('Deck note path is required.');
        await this.spacedRepetition.openDeckNote(path);
        this.originByPath.set(path, { session, profile });
        return result({ path });
      }
      return { status: 'error', message: `Unsupported Spaced Repetition action: ${action}` };
    } catch (error) {
      return {
        status: signal.aborted ? 'cancelled' : error instanceof EcosystemConflict ? 'conflict' : 'error',
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (lockKey) this.writing.delete(lockKey);
    }
  }
}

function confirmInObsidian(app: App, session: string, request: EcosystemRequest, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    class Confirmation extends Modal {
      private confirmed = false;
      private readonly cancel = () => this.close();

      onOpen() {
        this.titleEl.setText(t('ecosystem.confirmTitle'));
        this.contentEl.createEl('p', { text: t('ecosystem.confirmTarget', {
          action: request.action, path: request.path ?? '', session,
        }) });
        if (request.operations.length) this.contentEl.createEl('pre', { text: JSON.stringify(request.operations, null, 2) });
        if (request.target === 'pdf' && request.action === 'annotate') {
          this.contentEl.createEl('pre', {
            text: JSON.stringify({
              pdfPath: request.path,
              page: request.page,
              notePath: request.notePath ?? request.path?.replace(/\.pdf$/i, ' - Annotations.md'),
              quote: request.quote,
              annotation: request.annotation,
            }, null, 2),
          });
        }
        if (request.target === 'tasknotes') {
          this.contentEl.createEl('pre', {
            text: JSON.stringify({
              action: request.action,
              path: request.path,
              title: request.title,
              priority: request.priority,
              due: request.due,
              scheduled: request.scheduled,
              statusValue: request.statusValue,
              topicId: request.topicId,
              kpId: request.kpId,
              timerAction: request.timerAction,
            }, null, 2),
          });
        }
        if (request.target === 'spaced_repetition') {
          this.contentEl.createEl('pre', {
            text: JSON.stringify({
              path: request.path,
              deckTag: request.deckTag,
              topicId: request.topicId,
              kpId: request.kpId,
              cards: request.cards,
            }, null, 2),
          });
        }
        const cancel = this.contentEl.createEl('button', { text: t('ecosystem.deny'), attr: { type: 'button' } });
        const allow = this.contentEl.createEl('button', { text: t('ecosystem.allowOnce'), attr: { type: 'button' } });
        cancel.onclick = this.cancel;
        allow.onclick = () => { this.confirmed = true; this.close(); };
        cancel.focus();
        signal.addEventListener('abort', this.cancel, { once: true });
        if (signal.aborted) this.close();
      }

      onClose() {
        signal.removeEventListener('abort', this.cancel);
        this.contentEl.empty();
        resolve(this.confirmed && !signal.aborted);
      }
    }
    new Confirmation(app).open();
  });
}
