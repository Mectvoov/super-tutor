// Must stay the first import: starts the startup profiler and patches Electron's events realm.
import './startupPrelude';
import './providers';

import { addIcon, type EventRef, Notice, Plugin, removeIcon, TFile } from 'obsidian';

import type { NativeSessionArchiveSync } from './app/conversations/NativeSessionArchiveSync';
import type { SessionMetadataLoader } from './app/conversations/SessionMetadataLoader';
import type { ProjectService } from './app/projects/ProjectService';
import { createDefaultClaudianSettings } from './app/settings/defaultSettings';
import { EnvironmentSettingsService } from './app/settings/EnvironmentSettingsService';
import { ProviderChatOptionsReconciler } from './app/settings/ProviderChatOptionsReconciler';
import { migrateSelectedModelMetadata } from './app/settings/SelectedModelMetadataMigration';
import type { SettingsCoordinator } from './app/settings/SettingsCoordinator';
import { startApplication } from './app/startup/ApplicationStartup';
import type { SharedStorageService } from './app/storage/SharedStorageService';
import { AgentSkillResources } from './composition/AgentSkillResources';
import { ClaudianChatFeatureHost, ClaudianFeatureHost } from './composition/ClaudianFeatureHosts';
import { ClaudianProviderHost } from './composition/ClaudianProviderHost';
import { ClaudianViews } from './composition/ClaudianViews';
import {
  createTutorRuntimeComposition,
  type TutorRuntimeComposition,
} from './composition/TutorRuntimeComposition';
import { ProviderExecutionLifecycleRegistry } from './core/execution';
import { SURFACE_FENCE } from './core/interactive/SurfaceProtocol';
import { StartupProfiler } from './core/performance/StartupProfiler';
import { terminateAppProcesses } from './core/process/appLifetimeProcesses';
import { resolveLoginShellPath } from './core/process/loginShellPath';
import { ProviderRegistry } from './core/providers/ProviderRegistry';
import { ProviderSettingsCoordinator } from './core/providers/ProviderSettingsCoordinator';
import { ProviderWorkspaceRegistry } from './core/providers/ProviderWorkspaceRegistry';
import type { ProviderId } from './core/providers/types';
import { LoopbackSessionToolServer } from './core/session-tools/LoopbackSessionToolServer';
import type { ClaudianSettings } from './core/types';
import { VIEW_TYPE_CLAUDIAN } from './core/types';
import { ClaudianView } from './features/chat/ClaudianView';
import { ConversationLifecycle } from './features/chat/conversation/ConversationLifecycle';
import { InactiveSessionArchiver } from './features/chat/conversation/InactiveSessionArchiver';
import {
  CLAUDIAN_TURN_ENDED_EVENT,
  type ClaudianAPI,
  type ClaudianTurnEndedEvent,
  createClaudianAPI,
  toClaudianWorkspaceEvent,
} from './features/chat/session-messaging/ClaudianAPI';
import { SessionMessagingService } from './features/chat/session-messaging/SessionMessagingService';
import { createChatSessionRuntime } from './features/chat/sessions/createChatSessionRuntime';
import { SessionRuntimePool } from './features/chat/sessions/SessionRuntimePool';
import { ChatFontScale } from './features/chat/view/ChatFontScale';
import { createChatFocusCommand } from './features/chat/workspace/ChatFocusCommand';
import { createChatTabCommands } from './features/chat/workspace/ChatTabCommands';
import { ChatViewPublisher } from './features/chat/workspace/ChatViewPublisher';
import { registerFileMenu } from './features/chat/workspace/fileMenu';
import { VaultContentEvents } from './features/chat/workspace/VaultContentEvents';
import { ZenModeController } from './features/chat/zen/ZenModeController';
import { EcosystemIntegration } from './features/ecosystem/EcosystemIntegration';
import { buildUntrustedPdfPromptContext } from './features/ecosystem/PdfIntegration';
import type { LearningDeckLink } from './features/ecosystem/SpacedRepetitionIntegration';
import type { LearningTaskLink } from './features/ecosystem/TaskNotesIntegration';
import { createInlineEditCommand } from './features/inline-edit/inlineEditCommand';
import { InlineEditSessionOwner } from './features/inline-edit/InlineEditSessionOwner';
import { InteractiveSurfaceRuntime, InteractiveSurfaceView, SURFACE_VIEW } from './features/interactive/InteractiveSurfaceRuntime';
import { KnowledgeGraphModal } from './features/interactive/KnowledgeGraphModal';
import { StudyContext } from './features/interactive/StudyContext';
import { TutorKnowledgeModal } from './features/knowledge/TutorKnowledgeModal';
import { TutorLearningModal } from './features/learning/TutorLearningModal';
import { TutorMemoryModal } from './features/memory/TutorMemoryModal';
import { PartnerGroupApprovalModal } from './features/partner-groups/PartnerGroupApprovalModal';
import { TutorAgentsModal } from './features/partner-groups/TutorAgentsModal';
import { TutorPlatformModal } from './features/platform/TutorPlatformModal';
import { ClaudianSettingTab } from './features/settings/ClaudianSettings';
import { TutorSurfacesModal } from './features/surfaces/TutorSurfacesModal';
import { t } from './i18n/i18n';
import { getBuiltInProviderDefaultConfigs } from './providers/defaultProviderConfigs';
import { SUPER_TUTOR_ICON, SUPER_TUTOR_ICON_SVG } from './shared/icons';

// Runs after every import above has evaluated.
StartupProfiler.finishModuleEvaluation();

export default class ClaudianPlugin extends Plugin {
  readonly executionLifecycleRegistry = new ProviderExecutionLifecycleRegistry();
  providerHost!: ClaudianProviderHost;
  private featureHost!: ClaudianFeatureHost;
  private chatHost!: ClaudianChatFeatureHost;
  private sessionRuntimes!: SessionRuntimePool;
  private sessionMessaging!: SessionMessagingService;
  /** Experimental API for other plugins; see `ClaudianAPI`. */
  api!: ClaudianAPI;
  /** Live committed settings, following Obsidian's plugin convention. */
  settings!: Readonly<ClaudianSettings>;
  private settingsCoordinator!: SettingsCoordinator<ClaudianSettings>;
  private storage!: SharedStorageService;
  private sessionMetadata!: SessionMetadataLoader;
  private nativeSessionArchives!: NativeSessionArchiveSync;
  private projects!: ProjectService;
  private providerChatOptions!: ProviderChatOptionsReconciler;
  private inactiveSessionArchiver!: InactiveSessionArchiver;
  private conversationLifecycle!: ConversationLifecycle;
  private vaultContentEvents!: VaultContentEvents;
  private tutorRuntime!: TutorRuntimeComposition;
  private ecosystem?: EcosystemIntegration;
  private lessonSession(): string | null {
    const focused = this.api.getActiveSessionId();
    if (focused) return focused;
    const sessions = new Set(this.app.workspace.getLeavesOfType(VIEW_TYPE_CLAUDIAN)
      .map(({ view }) => view instanceof ClaudianView ? view.getActiveTab()?.conversationId : null)
      .filter((session): session is string => typeof session === 'string' && !!session));
    return sessions.size === 1 ? [...sessions][0] : null;
  }

  private lessonSender() {
    const session = this.lessonSession();
    const profile = this.tutorRuntime.services.platformManagement?.getActiveProfile().id;
    return async (prompt: string) => {
      if (!session || session !== this.lessonSession()
        || profile !== this.tutorRuntime.services.platformManagement?.getActiveProfile().id) {
        throw new Error(t('ecosystem.lessonSession'));
      }
      const result = await this.sessionMessaging.sendAsUser(session, { text: prompt });
      if (result !== 'started' && result !== 'queued' && result !== 'steered') {
        throw new Error(t('ecosystem.lessonSession'));
      }
    };
  }

  private interactiveSurfaces?: InteractiveSurfaceRuntime;
  private settingsTab: ClaudianSettingTab | null = null;
  private readonly views = new ClaudianViews(
    this.app.workspace,
    () => this.settings.chatViewPlacement,
  );
  private readonly agentSkills = new AgentSkillResources(() => this.views.getAllViews());
  private readonly sessionToolEndpoint = new LoopbackSessionToolServer();
  private readonly inlineEditSessions = new InlineEditSessionOwner();
  private readonly zenMode = new ZenModeController({
    app: this.app,
    isEnabled: () => this.settings.enableZenMode,
    getPosition: () => this.settings.zenModePosition,
    savePosition: (position) => {
      // A failed write restores the committed position; the panel stays where it was dropped.
      void this.settingsCoordinator.mutate((draft) => { draft.zenModePosition = position; }).catch(() => undefined);
    },
  });
  private readonly fontScale = new ChatFontScale({
    workspace: this.app.workspace,
    getPercent: () => this.settings.chatFontScale,
  });
  private readonly chatViews = new ChatViewPublisher({
    views: this.views,
    zenMode: this.zenMode,
    fontScale: this.fontScale,
    inactiveSessions: { request: () => this.inactiveSessionArchiver.request() },
    hasLoadedAllSessionMetadata: () => this.sessionMetadata.hasLoadedAll,
  });
  /** Aborted once by `onunload`; the single record that the plugin is unloading. */
  private readonly lifetime = new AbortController();
  /** Set only while `onload` awaits the application domains. */
  private applicationLoad: Promise<void> | null = null;
  private applicationShutdownPromise: Promise<void> | null = null;
  private modelMetadataMigration: Promise<void> | null = null;
  /** Startup's reconciliation waiting for the default WSL distro; the model metadata migration starts after it. */
  private deferredReconciliation: Promise<void> | null = null;
  private sessionInputCleanup: Promise<void> | null = null;
  private sessionInputCleanupTimer: number | null = null;
  private appProcessQuitRef: EventRef | null = null;

  async onload() {
    StartupProfiler.startOnload();
    // Obsidian unloads no plugin on quit or reload, so launched processes end from hooks that still run.
    // `pagehide` runs at both, unlike `beforeunload`, which also fires for a link navigation Obsidian cancels;
    // workspace `quit` covers a quit whose save task never settles, where the page is never hidden.
    window.addEventListener('pagehide', terminateAppProcesses);
    this.appProcessQuitRef = this.app.workspace.on('quit', () => {
      this.interactiveSurfaces?.freezeWorkspace();
      terminateAppProcesses();
    });
    try {
      this.applicationLoad = StartupProfiler.runAsync('settings-load', () => this.loadApplication());
      try {
        await this.applicationLoad;
      } finally {
        this.applicationLoad = null;
      }
      // Unloaded while loading: shutdown owns the domains just built, and nothing may register after cleanup ran.
      if (this.isUnloading) return;
      this.zenMode.start();
      this.fontScale.start();
      // Provider workspace services are initialized lazily on first use.

      addIcon(SUPER_TUTOR_ICON, SUPER_TUTOR_ICON_SVG);
      const getTaskNotesLinkPath = (): string => {
        const pid = this.tutorRuntime.services.platformManagement?.getActiveProfile().id ?? 'default';
        return pid === 'default'
          ? '.super-tutor/platform/tasknotes-links.json'
          : `.super-tutor/profiles/${pid}/platform/tasknotes-links.json`;
      };
      const getSrDeckLinkPath = (): string => {
        const pid = this.tutorRuntime.services.platformManagement?.getActiveProfile().id ?? 'default';
        return pid === 'default'
          ? '.super-tutor/platform/sr-deck-links.json'
          : `.super-tutor/profiles/${pid}/platform/sr-deck-links.json`;
      };
      this.ecosystem = new EcosystemIntegration(
        this.app,
        () => this.tutorRuntime.services.platformManagement?.getActiveProfile().id ?? 'default',
        undefined,
        {
          onProgress: async ({ path, title, page, totalPages }) => {
            const pct = totalPages && totalPages > 0 ? Math.min(100, Math.round((page / totalPages) * 100)) : 0;
            await this.tutorRuntime.services.surfacesManagement?.upsertReadingSession({
              id: `pdf:${path}`,
              title,
              mediaKind: 'pdf',
              sourcePath: path,
              progressPercent: pct,
              lastLocation: `page ${page}`,
            });
          },
          onHighlight: async ({ path, title, page, quote, annotation }) => {
            const sm = this.tutorRuntime.services.surfacesManagement;
            if (!sm) return;
            const sessionId = `pdf:${path}`;
            if (!sm.listReadingSessions().some(s => s.id === sessionId)) {
              await sm.upsertReadingSession({
                id: sessionId,
                title,
                mediaKind: 'pdf',
                sourcePath: path,
                lastLocation: `page ${page}`,
              });
            }
            await sm.addReadingHighlight(sessionId, { quote, annotation, location: `page ${page}` });
          },
          onEvidence: ({ path, page, excerpt }) => {
            const reg = this.tutorRuntime.sourceGrounding.registerPdfEvidence({
              sourcePath: path,
              pageIndex: page,
              excerpt,
            });
            return { evidenceId: reg.ref.evidenceId, deduplicated: reg.deduplicated };
          },
        },
        {
          read: async () => {
            const p = getTaskNotesLinkPath();
            if (!(await this.app.vault.adapter.exists(p))) return [];
            const parsed = JSON.parse(await this.app.vault.adapter.read(p)) as { links?: LearningTaskLink[] };
            return Array.isArray(parsed.links) ? parsed.links : [];
          },
          write: async (links) => {
            const p = getTaskNotesLinkPath();
            const dir = p.slice(0, p.lastIndexOf('/'));
            if (!(await this.app.vault.adapter.exists(dir))) {
              await this.app.vault.adapter.mkdir(dir);
            }
            await this.app.vault.adapter.write(p, JSON.stringify({ version: 1, links }, null, 2));
          },
        },
        {
          read: async () => {
            const p = getSrDeckLinkPath();
            if (!(await this.app.vault.adapter.exists(p))) return [];
            const parsed = JSON.parse(await this.app.vault.adapter.read(p)) as { links?: LearningDeckLink[] };
            return Array.isArray(parsed.links) ? parsed.links : [];
          },
          write: async (links) => {
            const p = getSrDeckLinkPath();
            const dir = p.slice(0, p.lastIndexOf('/'));
            if (!(await this.app.vault.adapter.exists(dir))) {
              await this.app.vault.adapter.mkdir(dir);
            }
            await this.app.vault.adapter.write(p, JSON.stringify({ version: 1, links }, null, 2));
          },
        },
        {
          onRecallTrace: async ({ deckTag, notePath, reviewedCards, dueCards }) => {
            await this.tutorRuntime.memoryTraces.appendTrace({
              surface: 'quiz',
              kind: 'sr:self_reported_recall',
              entityId: notePath,
              summary: `Observed Spaced Repetition self-reported review progress on ${deckTag} (${reviewedCards} reviewed, ${dueCards} due; mastery unchanged).`,
            });
          },
        },
      );
      await this.ecosystem.loadTaskNotes();
      await this.ecosystem.loadSpacedRepetition();
      this.ecosystem.subscribeTaskNotesEvents();
      const surfaceFolder = '.super-tutor/interactive-surfaces';
      const study = new StudyContext(this.app, {
        register: ref => this.tutorRuntime.sourceGrounding.registerLesson(ref),
        pdf: async path => this.ecosystem?.readActivePdf(path),
        read: async key => {
          const adapter = this.storage.getAdapter();
          const path = `${surfaceFolder}/${key}.json`;
          return await adapter.verifyManagedPath(path, { expectedType: 'file', allowMissing: true })
            ? JSON.parse(await adapter.readManagedFile(path)) as unknown : undefined;
        },
        write: async (key, state) => {
          const adapter = this.storage.getAdapter();
          await adapter.ensureManagedFolder(surfaceFolder);
          await adapter.writeManagedFile(`${surfaceFolder}/${key}.json`, JSON.stringify(state));
        },
      });
      const interactive = new InteractiveSurfaceRuntime(this.app, {
        study,
        errorFor: (topic, attempt) => this.tutorRuntime.learningEngine.ledger.listErrors(topic)
          .find(error => error.attemptId === attempt)?.category,
        activeSession: () => this.lessonSession(),
        readReply: session => this.sessionMessaging.readLastReply(session),
        sessions: async () => (await this.api.listSessions()).sessions.map(session => ({
          id: session.sessionId, title: session.title,
        })),
        activeProfile: () => this.tutorRuntime.services.platformManagement?.getActiveProfile().id ?? 'default',
        learning: () => this.tutorRuntime.services.learningManagement,
        read: key => study.access.read(key),
        write: (key, value) => study.access.write(key, value),
        exportBoard: async (session, path, drawing, signal) => {
          const operations = drawing.nodes.map(node => ({ action: 'add' as const, id: node.id, x: node.x, y: node.y,
            text: node.text, shape: node.shape === 'circle' ? 'ellipse' as const : 'rectangle' as const }));
          const connections = drawing.links.map(({ from, to }, index) => ({ action: 'connect' as const, id: `board-link-${index}`, from, to }));
          return this.ecosystem?.invoke(session, { target: 'excalidraw', action: 'create', path, operations: [...operations, ...connections] }, signal);
        },
        openLearning: () => {
          const port = this.tutorRuntime.services.learningManagement;
          if (port) new TutorLearningModal(this.app, port, this.ecosystem, this.lessonSender()).open();
        },
        cancel: async session => { await this.sessionMessaging.sendAsUser(session, { mode: 'interrupt' }); },
        send: async (session, text) => {
          const result = await this.sessionMessaging.sendAsUser(session, { text });
          if (result !== 'started' && result !== 'queued' && result !== 'steered') {
            throw new Error(`The chat did not confirm delivery (${result}).`);
          }
        },
      });
      this.interactiveSurfaces = interactive;
      this.addCommand({
        id: 'return-from-learning-visual',
        name: t('ecosystem.returnToChat'),
        checkCallback: checking => {
          const file = this.app.workspace.getActiveFile();
          const session = file && this.ecosystem?.origin(file.path);
          if (!session) return false;
          if (!checking) void this.api.openSession(session, { focus: true });
          return true;
        },
      });
      this.addCommand({
        id: 'ask-about-pdf-selection',
        name: 'Ask about current PDF selection',
        callback: () => {
          void (async () => {
            try {
              const ctx = await this.ecosystem?.readActivePdf();
              if (!ctx) return;
              const activeSession = this.api.getActiveSessionId();
              if (!activeSession) {
                new Notice(`Captured ${ctx.wikilink}. Open or start a chat session to ask.`);
                return;
              }
              const prompt = [
                'Please explain the following PDF excerpt, retrieve related knowledge from my Vault if helpful, cite the exact PDF page using the provided wikilink, and offer a quick practice question or diagram.',
                '',
                buildUntrustedPdfPromptContext(ctx),
              ].join('\n');
              await this.sessionMessaging.sendAsUser(activeSession, { text: prompt });
              await this.api.openSession(activeSession, { focus: true });
            } catch (err) {
              new Notice(err instanceof Error ? err.message : 'Unable to read active PDF context.');
            }
          })();
        },
      });
      this.registerDomEvent(window, 'pagehide', () => interactive.freezeWorkspace());
      this.registerView(SURFACE_VIEW, leaf => new InteractiveSurfaceView(leaf, interactive));
      this.app.workspace.onLayoutReady(() => { void interactive.restoreWorkspace().catch(() => undefined); });
      this.registerMarkdownCodeBlockProcessor(SURFACE_FENCE, (text, el, context) => context.addChild(interactive.createInline(el, text)));
      this.addCommand({
        id: 'open-saved-interactive',
        name: 'Open saved interactive components',
        callback: () => { void interactive.openSaved().catch(() => new Notice('Open a chat session to recover its saved components.')); },
      });
      this.registerView(
        VIEW_TYPE_CLAUDIAN,
        (leaf) => new ClaudianView(leaf, this.chatHost, {
          study,
          bookRuntime: interactive,
          latestBookReply: session => this.sessionMessaging.readLastReply(session),
          send: async (session, text) => {
            const result = await this.sessionMessaging.sendAsUser(session, { text });
            if (result !== 'started' && result !== 'queued' && result !== 'steered') {
              throw new Error(t('ecosystem.lessonSession'));
            }
          },
          dashboard: () => {
            const port = this.tutorRuntime.services.learningManagement;
            if (port) new TutorLearningModal(this.app, port, this.ecosystem, this.lessonSender()).open();
          },
          inspect: topic => {
            const { ledger } = this.tutorRuntime.learningEngine;
            return {
              last: ledger.getMasterySamples(topic).filter(sample => !sample.voided).at(-1),
              errors: ledger.listErrors(topic).slice(0, 3).map(error => error.category),
              evidence: ledger.listEvidence(topic).length,
              sources: ledger.listEvidence(topic).flatMap(record => record.material ? [record.material] : []).slice(-5),
              hints: ledger.getMasterySamples(topic).reduce((sum, sample) => sum + sample.hintsUsed, 0),
            };
          },
          memory: async topic => {
            const traces = await this.tutorRuntime.memoryTraces.readTraces({ surface: 'quiz', limit: 100 });
            return traces.filter(trace => trace.entityId.startsWith(topic + ':')).slice(-3).map(trace => trace.summary);
          },
        })
      );
      registerFileMenu({
        app: this.app,
        activateView: () => this.views.activateView(),
        getView: () => this.views.getView(),
        registerEvent: eventRef => this.registerEvent(eventRef),
      });
      this.vaultContentEvents.register(eventRef => this.registerEvent(eventRef));

      this.addRibbonIcon(SUPER_TUTOR_ICON, 'Open chat view', () => {
        void this.views.activateView();
      });

      this.addCommand({
        id: 'open-view',
        name: 'Toggle chat view',
        callback: () => {
          void this.views.toggleView(this.zenMode);
        },
      });

      this.addCommand(createInlineEditCommand({
        host: this.featureHost,
        component: this,
        sessions: this.inlineEditSessions,
      }));

      for (const command of createChatTabCommands({ workspace: this.app.workspace, views: this.views })) {
        this.addCommand(command);
      }
      this.addCommand(createChatFocusCommand({
        getComposer: () => this.views.getInputFocusView(this.zenMode.getActiveLeaf())?.getActiveTab()?.composer ?? null,
        getBackgroundChat: () => this.views.getBackgroundSidebarLeaf(),
        revealChat: (leaf, focus) => this.views.activateView(leaf, focus),
      }));
      this.addCommand(this.zenMode.createToggleHistoryCommand());

      this.addCommand({
        id: 'partner-group-approvals',
        name: 'Review partner group approvals',
        callback: () => {
          new PartnerGroupApprovalModal(this.app, this.tutorRuntime.services.partnerApprovals).open();
        },
      });

      this.addCommand({
        id: 'manage-agents-and-groups',
        name: 'Manage subagents, pipelines, and partner groups',
        callback: () => {
          if (this.tutorRuntime.services.agentsManagement) {
            new TutorAgentsModal(this.app, this.tutorRuntime.services.agentsManagement).open();
          }
        },
      });

      this.addCommand({
        id: 'manage-memory',
        name: 'Manage learner memory',
        callback: () => {
          if (this.tutorRuntime.services.memoryManagement) {
            new TutorMemoryModal(this.app, this.tutorRuntime.services.memoryManagement).open();
          }
        },
      });

      this.addCommand({
        id: 'manage-knowledge-and-rag',
        name: 'Manage knowledge bases, retrieval, and sources',
        callback: () => {
          if (this.tutorRuntime.services.knowledgeManagement) {
            new TutorKnowledgeModal(this.app, this.tutorRuntime.services.knowledgeManagement).open();
          }
        },
      });

      this.addCommand({
        id: 'open-knowledge-graph',
        name: 'Open knowledge graph and collaborative mind maps',
        callback: async () => {
          try {
            await this.views.activateView();
            if (this.views.getView()?.focusKnowledgeGraph()) return;
          } catch {
            // Keep the standalone command usable when the workspace cannot mount.
          }
          new KnowledgeGraphModal(this.app, this.tutorRuntime.services, {
            onOpenLearningDashboard: () => {
              if (this.tutorRuntime.services.learningManagement) {
                new TutorLearningModal(this.app, this.tutorRuntime.services.learningManagement, this.ecosystem, this.lessonSender()).open();
              }
            },
          }).open();
        },
      });

      this.addCommand({
        id: 'open-coding-practice',
        name: 'Open coding practice workspace',
        callback: async () => {
          await this.views.activateView();
          if (!this.views.getView()?.focusCodingPractice()) {
            new Notice('Open the learning workspace to use coding practice.');
          }
        },
      });

      this.addCommand({
        id: 'open-interactive-lab',
        name: 'Open interactive laboratory workspace',
        callback: async () => {
          await this.views.activateView();
          if (!this.views.getView()?.focusInteractiveLab()) {
            new Notice('Open the learning workspace to use the interactive laboratory.');
          }
        },
      });

      this.addCommand({
        id: 'locate-in-knowledge-graph',
        name: 'Locate active note in knowledge graph',
        callback: async () => {
          const active = this.app.workspace.getActiveFile();
          if (!active) {
            new Notice('Open a note first to locate it in a knowledge graph.');
            return;
          }
          const profileId = this.tutorRuntime.services.platformManagement?.getActiveProfile().id ?? 'default';
          const graphs = this.tutorRuntime.services.knowledgeGraph?.listGraphs({ profileId }) ?? [];
          for (const g of graphs) {
            const hit = g.nodes.find(n => n.sourcePath === active.path || n.evidenceRefs?.some(r => r.sourcePath === active.path));
            if (hit) {
              await this.views.activateView();
              if (!this.views.getView()?.focusKnowledgeGraph(g.id, hit.id)) {
                new KnowledgeGraphModal(this.app, this.tutorRuntime.services, {
                  initialViewState: { activeGraphId: g.id, selectedNodeId: hit.id },
                }).open();
              }
              new Notice(`Located "${hit.label}" in "${g.title}".`);
              return;
            }
          }
          new Notice(`No knowledge graph node links to "${active.path}" yet.`);
        },
      });

      this.addCommand({
        id: 'learning-dashboard',
        name: 'Open learning dashboard and mastery path',
        callback: () => {
          if (this.tutorRuntime.services.learningManagement) {
            new TutorLearningModal(this.app, this.tutorRuntime.services.learningManagement, this.ecosystem, this.lessonSender()).open();
          }
        },
      });

      this.addCommand({
        id: 'learning-surfaces',
        name: 'Open learning surfaces hub',
        callback: () => {
          if (this.tutorRuntime.services.surfacesManagement) {
            new TutorSurfacesModal(this.app, this.tutorRuntime.services.surfacesManagement).open();
          }
        },
      });

      this.addCommand({
        id: 'productivity-and-platform',
        name: 'Open productivity, collaboration, and platform hub',
        callback: () => {
          if (this.tutorRuntime.services.platformManagement) {
            new TutorPlatformModal(this.app, this.tutorRuntime.services.platformManagement).open();
          }
        },
      });

      this.addCommand({
        id: 'doctor',
        name: 'Run diagnostics',
        callback: () => {
          if (this.tutorRuntime.services.platformManagement) {
            const report = this.tutorRuntime.services.platformManagement.runDoctor();
            new Notice(`Diagnostics: ${report.overallStatus} (${report.checks.length} checks).`);
          }
        },
      });

      this.tutorRuntime.platformOperations.registerUriHandler('dashboard', () => {
        if (this.tutorRuntime.services.learningManagement) {
          new TutorLearningModal(this.app, this.tutorRuntime.services.learningManagement, this.ecosystem, this.lessonSender()).open();
        }
      });
      this.tutorRuntime.platformOperations.registerUriHandler('platform', () => {
        if (this.tutorRuntime.services.platformManagement) {
          new TutorPlatformModal(this.app, this.tutorRuntime.services.platformManagement).open();
        }
      });
      this.registerObsidianProtocolHandler('super-tutor', (params) => {
        this.tutorRuntime.platformOperations.dispatchUriAction(params);
      });

      this.addCommand({
        id: 'copy-startup-diagnostics',
        name: 'Copy startup diagnostics',
        callback: async () => {
          const copied = await StartupProfiler.copyToClipboard();
          new Notice(copied ? 'Startup diagnostics copied to clipboard.' : 'Failed to copy startup diagnostics.');
        },
      });

      this.settingsTab = new ClaudianSettingTab(this.app, this, this.featureHost);
      this.addSettingTab(this.settingsTab);
      this.sessionMetadata.scheduleRemainingLoad();
      this.app.workspace.onLayoutReady(() => {
        if (this.isUnloading || this.sessionInputCleanup || this.sessionInputCleanupTimer !== null) return;
        this.sessionInputCleanupTimer = window.setTimeout(() => {
          this.sessionInputCleanupTimer = null;
          if (this.isUnloading) return;
          this.sessionInputCleanup = this.storage.cleanupObsoleteSessionInputs(this.lifetime.signal);
        }, 0);
      });
      // Started early so the first provider launch rarely waits for the shell.
      this.app.workspace.onLayoutReady(() => { void resolveLoginShellPath(); });
      this.app.workspace.onLayoutReady(() => {
        if (this.isUnloading || this.modelMetadataMigration) return;
        this.modelMetadataMigration = migrateSelectedModelMetadata(
          this.providerHost, this.lifetime.signal, this.deferredReconciliation,
        );
      });
    } finally {
      StartupProfiler.finishOnload();
    }
  }

  private get isUnloading(): boolean {
    return this.lifetime.signal.aborted;
  }

  onunload(): void {
    this.ecosystem?.dispose();
    this.interactiveSurfaces?.freezeWorkspace();
    this.lifetime.abort();
    removeIcon(SUPER_TUTOR_ICON);
    window.removeEventListener('pagehide', terminateAppProcesses);
    if (this.appProcessQuitRef) this.app.workspace.offref(this.appProcessQuitRef);
    this.appProcessQuitRef = null;
    this.fenceLoadedDomains();
    // Return any zen presentation to its view before asynchronous shutdown.
    this.zenMode.dispose();
    this.fontScale.dispose();
    if (this.sessionInputCleanupTimer !== null) {
      window.clearTimeout(this.sessionInputCleanupTimer);
      this.sessionInputCleanupTimer = null;
    }
    this.inlineEditSessions.dispose();
    StartupProfiler.freeze();
    this.applicationShutdownPromise ??= this.shutdownApplication();
    void this.applicationShutdownPromise.catch(() => undefined);
  }

  /** Loads the application domains, then assembles the provider, feature, and chat hosts from them. */
  private async loadApplication(): Promise<void> {
    const domains = await startApplication({
      plugin: this,
      defaultSettings: createDefaultClaudianSettings(getBuiltInProviderDefaultConfigs()),
      providers: ProviderRegistry,
      providerSettings: ProviderSettingsCoordinator,
      isUnloading: () => this.isUnloading,
      publishCommittedSettings: async (settings, previous) => this.chatViews.publishSettings(settings, previous),
      // No chat view can hold tabs before loading completes and assigns the lifecycle.
      onConversationDeleted: conversationId => this.conversationLifecycle.resetDeletedConversationTabs(conversationId),
      onConversationListChanged: () => this.chatViews.notifyConversationListChanged(),
      onAllMetadataLoaded: () => this.inactiveSessionArchiver.request(),
      ensureProviderWorkspace: providerId => (
        ProviderWorkspaceRegistry.ensureInitialized(this.providerHost, providerId, 'history')
      ),
      getSessionArchive: providerId => this.providerHost.getSessionArchive(providerId),
    });
    const settings = domains.settings;
    this.settings = settings.getCommittedSettings();
    this.settingsCoordinator = settings;
    this.storage = domains.storage;
    this.sessionMetadata = domains.sessionMetadata;
    this.nativeSessionArchives = domains.nativeSessionArchives;
    this.projects = domains.projects;
    this.deferredReconciliation = domains.deferredReconciliation;
    // Project sections and chips render from live records, so record changes refresh session lists.
    domains.projects.onChanged(() => this.chatViews.notifyConversationListChanged());

    this.providerChatOptions = new ProviderChatOptionsReconciler({
      settings,
      providers: ProviderRegistry,
      providerSettings: ProviderSettingsCoordinator,
      reconcileConversationModels: providerId => domains.conversationRepository.reconcileSelectedModels(providerId),
      onSettingsReconciled: () => this.settingsTab?.refreshModelOptions(),
      onConversationsChanged: () => this.chatViews.notifyConversationListChanged(),
      onReconciled: providerId => this.chatViews.refreshModelSelector(providerId),
    });
    const notifyProviderChatOptionsChanged = (providerId: ProviderId): Promise<void> => (
      this.providerChatOptions.notifyChanged(providerId)
    );
    const environment = new EnvironmentSettingsService({
      getSettings: () => settings.getCommittedSettings(),
      runtimeSettings: domains.runtimeSettings,
      executionLifecycle: this.executionLifecycleRegistry,
      providers: ProviderRegistry,
      providerSettings: ProviderSettingsCoordinator,
      onEnvironmentApplied: async (providerIds) => {
        this.chatViews.invalidateProviderCommandCaches(providerIds);
        await Promise.all(providerIds.map(notifyProviderChatOptionsChanged));
      },
    });
    this.providerHost = new ClaudianProviderHost({
      app: this.app,
      manifest: this.manifest,
      executionLifecycleRegistry: this.executionLifecycleRegistry,
      sessionToolEndpoint: this.sessionToolEndpoint,
      storage: domains.storage,
      settings,
      environment,
      notifyProviderChatOptionsChanged,
    });
    const featureDomains = {
      app: this.app,
      providerHost: this.providerHost,
      storage: domains.storage,
      settings,
      environment,
      agentSkills: this.agentSkills,
      conversations: domains.conversations,
      views: this.views,
      notifyProviderChatOptionsChanged,
    };
    this.featureHost = new ClaudianFeatureHost(featureDomains);
    this.sessionRuntimes = new SessionRuntimePool({
      createRuntime: identity => createChatSessionRuntime(this.chatHost, identity),
      releaseHistory: (id, canRelease) => domains.conversationRepository.releaseHistory(id, canRelease),
      readNativeHistoryRevision: id => domains.conversationRepository.readNativeHistoryRevision(id),
      // Returning to a recent session skips reloading and parsing its transcript.
      retainedDetachedSessions: 3,
      onChanged: () => this.chatViews.notifyConversationListChanged(),
      onStatusChanged: () => this.chatViews.notifySessionStatusChanged(),
      onSessionSettled: sessionId => {
        this.interactiveSurfaces?.finishTurn(sessionId);
        this.app.workspace.trigger(CLAUDIAN_TURN_ENDED_EVENT, { sessionId } satisfies ClaudianTurnEndedEvent);
      },
      onSessionSignal: (sessionId, signal) => {
        this.interactiveSurfaces?.noteTurnSignal(sessionId);
        const event = toClaudianWorkspaceEvent(sessionId, signal);
        this.app.workspace.trigger(event.name, event.payload);
      },
      onError: () => { new Notice('Session state could not be saved. It remains in memory.'); },
    });
    this.sessionMessaging = new SessionMessagingService({
      getHost: () => this.chatHost,
      obsidian: async (session, args, signal) => this.ecosystem?.invoke(session, args, signal)
        ?? { status: 'unavailable', message: 'Obsidian integration is still starting.' },
      getActiveConversationId: () => this.views.getInputFocusView(this.zenMode.getActiveLeaf())?.getActiveTab()?.conversationId ?? null,
      refreshModelControls: providerId => this.chatViews.refreshModelSelector(providerId),
    });
    this.api = createClaudianAPI(
      this.sessionMessaging,
      { openSession: (id, options) => this.views.openSession(id, options) },
      () => this.settings,
    );
    this.conversationLifecycle = new ConversationLifecycle({
      conversations: domains.conversations,
      projects: domains.projects,
      views: this.views,
      sessions: this.sessionRuntimes,
    });
    this.vaultContentEvents = new VaultContentEvents({
      sessions: this.sessionRuntimes,
      vault: this.app.vault,
      conversations: domains.conversations,
      notifyConversationListChanged: () => this.chatViews.notifyConversationListChanged(),
    });
    this.tutorRuntime = await createTutorRuntimeComposition({
      onLearnerProfileChanging: () => {
        this.interactiveSurfaces?.profileChanged('');
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CLAUDIAN)) {
          if (leaf.view instanceof ClaudianView) leaf.view.suspendLearning();
        }
      },
      onLearnerProfileChanged: profile => {
        this.interactiveSurfaces?.profileChanged(profile);
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CLAUDIAN)) {
          if (leaf.view instanceof ClaudianView) leaf.view.refreshLearning();
        }
        void this.ecosystem?.loadTaskNotes();
        void this.ecosystem?.loadSpacedRepetition();
      },
      storage: domains.storage,
      providerHost: this.providerHost,
      getFallbackProviders: () => settings.getCommittedSettings().tutorFallbackProviders ?? [],
      vaultConfigDir: this.app.vault.configDir,
      fileExists: (path) => this.app.vault.getAbstractFileByPath(path) instanceof TFile,
      vaultPort: {
        listMarkdownFiles: () => this.app.vault.getMarkdownFiles().map(f => ({
          path: f.path,
          basename: f.basename,
          mtime: f.stat.mtime,
          size: f.stat.size,
        })),
        readFile: (path) => this.app.vault.adapter.read(path),
        exists: (path) => this.app.vault.adapter.exists(path),
        createFile: async (path, content) => { await this.app.vault.create(path, content); },
        modifyFile: async (path, content) => { await this.app.vault.adapter.write(path, content); },
      },
    });
    if (this.tutorRuntime.vaultSource) {
      const vaultSrc = this.tutorRuntime.vaultSource;
      const rag = this.tutorRuntime.ragService;
      const syncVaultRag = (): void => { void rag.syncObsidianVault(vaultSrc); };
      this.registerEvent(this.app.vault.on('create', (file) => {
        if (file.path.endsWith('.md')) void vaultSrc.indexNote(file.path).then(syncVaultRag);
      }));
      this.registerEvent(this.app.vault.on('modify', (file) => {
        if (file.path.endsWith('.md')) void vaultSrc.indexNote(file.path).then(syncVaultRag);
      }));
      this.registerEvent(this.app.vault.on('delete', (file) => {
        if (file.path.endsWith('.md')) {
          vaultSrc.onFileDeleted(file.path);
          rag.removeDocumentFromIndex('obsidian-vault', file.path);
        }
      }));
      this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
        if (file.path.endsWith('.md') || oldPath.endsWith('.md')) {
          rag.removeDocumentFromIndex('obsidian-vault', oldPath);
          void vaultSrc.onFileRenamed(oldPath, file.path).then(syncVaultRag);
        }
      }));
    }
    this.chatHost = new ClaudianChatFeatureHost({
      ...featureDomains,
      sessionRuntimes: this.sessionRuntimes,
      sessionMessaging: this.sessionMessaging,
      conversationLifecycle: this.conversationLifecycle,
      executionPersistence: domains.conversationRepository,
      chatModelSelection: domains.chatModelSelection,
      zenMode: this.zenMode,
      projects: domains.projects,
      tutorRuntime: this.tutorRuntime.services,
      getTeachingContext: conversationId => this.views.getView()?.getTeachingContext(conversationId),
    });
    this.inactiveSessionArchiver = new InactiveSessionArchiver(this.chatHost);
  }

  /** Synchronously stops admission into domains that loading has built so far; idempotent. */
  private fenceLoadedDomains(): void {
    this.sessionMessaging?.beginShutdown();
    this.sessionRuntimes?.beginShutdown();
    this.vaultContentEvents?.dispose();
    this.inactiveSessionArchiver?.dispose();
    this.tutorRuntime?.dispose();
  }

  private async shutdownApplication(): Promise<void> {
    if (this.applicationLoad) {
      // Domains finished by a load still in flight at unload are fenced and torn down like loaded ones.
      await this.applicationLoad.catch(() => undefined);
      this.fenceLoadedDomains();
    }
    try {
      await Promise.allSettled([
        this.sessionMetadata?.dispose(),
        this.sessionInputCleanup,
        ...this.views.getAllViews().map(view => view.prepareForPluginUnload()),
      ]);
      // Admitted native archive work needs provider services that are disposed below.
      await this.sessionMessaging?.dispose();
      await this.sessionRuntimes?.dispose().catch(() => undefined);
      await this.nativeSessionArchives?.dispose();
      await this.projects?.dispose();
    } finally {
      try {
        await this.executionLifecycleRegistry.dispose();
      } catch {
        // Continue releasing provider workspaces even if execution cleanup fails.
      }
      try {
        await ProviderWorkspaceRegistry.disposeInitialized();
      } catch {
        // Obsidian teardown has no error channel; workspace cleanup is best effort.
      } finally {
        await this.sessionToolEndpoint.close();
      }
    }
    await this.modelMetadataMigration;
  }
}
