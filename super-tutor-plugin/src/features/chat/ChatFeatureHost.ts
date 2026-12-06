import type { MultiAgentOrchestrator } from '@/core/agents/MultiAgentOrchestrator';
import type {
  BoundedSemanticVerdict,
  DeterministicGradeOutcome,
  InteractiveQuestionCard,
} from '@/core/assessment/DeterministicGrader';
import type { CapabilityRegistry } from '@/core/capabilities/CapabilityRegistry';
import type { RagPipelineId } from '@/core/knowledge/Bm25RrfRetriever';
import type {
  EvidenceRef,
  EvidenceVerificationResult,
} from '@/core/knowledge/EvidenceRef';
import type {
  KnowledgeBaseRecord,
  KnowledgeBaseType,
  ParserEngineStatus,
} from '@/core/knowledge/KnowledgeBaseTypes';
import type { KnowledgeScopePolicy } from '@/core/knowledge/ScopePolicy';
import type {
  CurriculumDraft,
  LearningGoal,
  LearningTopic,
  TopicSource,
} from '@/core/learning/CurriculumModels';
import type { MasteryEvaluation } from '@/core/learning/MasteryEngine';
import type { NextObjectiveDecision } from '@/core/learning/TutorPolicy';
import type {
  ConsolidationMode,
  ConsolidationRunRecord,
  MemoryExportBundle,
  MemoryProvenanceGraph,
  MemorySearchHit,
} from '@/core/memory/MemoryDocument';
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import type {
  BackupSnapshotManifest,
  CalendarViewMode,
  ChannelStatusRecord,
  DoctorReport,
  LearnerProfileRecord,
  LearningAnalyticsSnapshot,
  ProjectedCalendarItem,
  TaskBoardItem,
  TaskStatus,
} from '@/core/platform/PlatformModels';
import type {
  CompactionWatermark,
  ContextCompactionOptions,
  HistorySourceRecord,
} from '@/core/prompt/ContextCompactor';
import type { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import type { ProviderId } from '@/core/providers/types';
import type { AdaptiveReviewQueueItem } from '@/core/review/AdaptiveExponentialSrs';
import type { NoteFlashcardItem } from '@/core/review/NoteFlashcardSrs';
import type { Sm2Rating } from '@/core/review/Sm2Scheduler';
import type {
  SessionToolConsultSubagentArgs,
  SessionToolConsultSubagentResult,
  SessionToolReadMemoryArgs,
  SessionToolReadMemoryResult,
  SessionToolReadSourceArgs,
  SessionToolReadSourceResult,
  SessionToolSearchKnowledgeArgs,
  SessionToolSearchKnowledgeResult,
  SessionToolWriteMemoryArgs,
  SessionToolWriteMemoryResult,
} from '@/core/session-tools/sessionToolSpecs';
import type {
  DeepQuestionType,
  DeepResearchRun,
  DeepSolveSession,
  GeneratedDeepQuestion,
  InteractiveBookRecord,
  LearningJournalEntry,
  ReadingAnalyticsSummary,
  ReadingSessionRecord,
  VisualizationArtifact,
  VisualizerId,
} from '@/core/surfaces/SurfaceModels';
import type {
  Conversation,
  ConversationMeta,
  ConversationMetadataSnapshot,
  ConversationMutablePatch,
  ConversationOrigin,
  ConversationSummary,
  ProjectMemoryOperations,
  ProjectMutations,
  ProjectReader,
  StoredChatModelSelection,
} from '@/core/types';
import type { ConversationLifecycle } from '@/features/chat/conversation/ConversationLifecycle';
import type { ChatExecutionPersistence } from '@/features/chat/execution/ChatExecutionCoordinator';
import type { SessionToolBinding } from '@/features/chat/execution/ChatExecutionCoordinator';
import type { FallbackProviderCandidate } from '@/features/chat/execution/turnFailover';
import type { SessionRuntimePool } from '@/features/chat/sessions/SessionRuntimePool';
import type { ChatTab, TabManagerViewHost } from '@/features/chat/tabs/ChatTab';
import type { TabIdentity } from '@/features/chat/tabs/TabIdentity';
import type { ZenModeSource } from '@/features/chat/zen/types';
import type { FeatureHost } from '@/features/FeatureHost';

/** Tab identifier type. */
export type TabId = string;

export interface ChatModelSelectionPort {
  beginIntent(): number;
  commitIntent(
    intent: number,
    selection: StoredChatModelSelection,
    isStillValid: () => boolean,
  ): Promise<boolean>;
}

export interface ChatViewRefreshHost {
  notifyConversationListChanged(): void;
  /** Session status (open, running, attention) changed without changing the sessions listed. */
  notifySessionStatusChanged(): void;
  refreshModelSelector(providerId?: ProviderId): void;
  refreshTabControls(): void;
  refreshDualPaneLayout(): void;
  updateHiddenCommands(): void;
  /** Re-renders shortcut hints that depend on the send-key setting. */
  refreshSendKeyHints(): void;
  invalidateProviderCommandCaches(providerIds?: ProviderId[]): void;
  invalidateProviderResources(providerIds: ProviderId[], generation: number): void;
}

export interface ChatTabManagerHost {
  canCreateTab(): boolean;
  resetConversationTabs(conversationId: string): Promise<void>;
  getAllTabs(): ChatTab[];
  getTabIdentities(): readonly Readonly<TabIdentity>[];
  getTab(tabId: TabId): ChatTab | null;
  getActiveTab(): ChatTab | null;
  getActiveTabId(): TabId | null;
  /** Replaces the active tab's conversation with a blank draft. */
  createNewConversation(): Promise<void>;
  isTabWorking(tabId: TabId): boolean;
  /** Owned, without an admitted close, and the manager is live: the tab may receive new work. */
  isTabLive(tabId: TabId): boolean;
  switchToTab(tabId: TabId): Promise<void>;
  /** Shows a tab's session the layout's way: the wide viewer for a narrow tab, otherwise the tab. */
  focusTab(tabId: TabId): Promise<void>;
  closeTab(tabId: TabId): Promise<boolean>;
  invalidateProviderResources(providerIds: ProviderId | ProviderId[], generation: number): void;
}

export interface ChatViewHost extends ChatViewRefreshHost, TabManagerViewHost {
  getActiveTab(): ChatTab | null;
  getTabManager(): ChatTabManagerHost | null;
  /** The tabs that replace and close commands target; null while the wide layout owns navigation. */
  getCompactTabManager(): ChatTabManagerHost | null;
  /** Starts a new conversation the active layout's way: a slot draft when wide, else a new tab. */
  startNewConversation(): Promise<void>;
  focusActiveInput(): void;
  /** Whether the compact tab bar is shown, counting restored tabs that are not assembled yet. */
  isTabBarVisible(): boolean;
  /** Closes the active compact tab as the tab bar does, offering Undo for a saved conversation. */
  closeActiveTab(): void;
  /** Whether a remembered user-closed tab can be reopened. */
  canReopenClosedTab(): boolean;
  /** Reopens the most recently closed tab that still has its conversation. */
  reopenClosedTab(): void;
  /** Starts inline renaming of the active tab's badge; false when no badge is shown for it. */
  renameActiveTab(): boolean;
}

/** Session attachment and lookup; retirement and shutdown stay with the pool's main-owned callers. */
export type ChatSessionRuntimes = Pick<SessionRuntimePool, 'awaitConversationCreations' | 'awaitNativeHistoryBaseline' | 'acquire' | 'revalidate' | 'ensure' | 'release' | 'get' | 'getAttachment' | 'holdDraft'>;

/** Live project records, their mutations and memory; membership is written through `ConversationLifecycle`. */
export type ChatProjects = ProjectReader & ProjectMutations & ProjectMemoryOperations;

export interface PartnerGroupApprovalItem {
  readonly invocationId: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly requesterId: string;
  readonly targetSubagentId: string;
  readonly prompt: string;
}

export interface PartnerGroupApprovalPort {
  listPendingApprovals(): readonly PartnerGroupApprovalItem[];
  approveInvocation(invocationId: string, signal?: AbortSignal): Promise<void>;
  rejectInvocation(invocationId: string, reason: string): void;
}

export interface TutorConversationContextSnapshot {
  readonly compactionWatermark?: CompactionWatermark | null;
  readonly foldedHistorySources?: readonly HistorySourceRecord[];
  readonly emittedSnapshots?: Readonly<Record<string, string>>;
}

export interface TutorConversationContextPort {
  getConversationContext(conversationId: string): TutorConversationContextSnapshot | undefined;
  saveConversationContext(
    conversationId: string,
    patch: TutorConversationContextSnapshot,
  ): Promise<void>;
  clearConversationContext(conversationId: string): Promise<void>;
}

export interface TutorSubagentSummary {
  readonly id: string;
  readonly name: string;
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly maxConsultsPerTurn?: number;
}

export interface TutorPartnerGroupSummary {
  readonly id: string;
  readonly name: string;
  readonly members: readonly { readonly subagentId: string; readonly role: string }[];
  readonly whiteboard: readonly {
    readonly id: string;
    readonly authorId: string;
    readonly content: string;
  }[];
}

export interface TutorAgentsManagementPort extends PartnerGroupApprovalPort {
  listAvailableProviderIds(): readonly ProviderId[];
  listSubagents(): readonly TutorSubagentSummary[];
  registerSubagent(descriptor: TutorSubagentSummary): void;
  runDelegatedTask(
    subagentId: string,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<SessionToolConsultSubagentResult>;
  runOrchestratedPipeline(
    goal: string,
    stageSubagentIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<Readonly<Record<string, unknown>>>;
  listPartnerGroups(): readonly TutorPartnerGroupSummary[];
  createPartnerGroup(options: {
    readonly id: string;
    readonly name: string;
    readonly memberSubagentIds: readonly string[];
    readonly requirePeerApproval?: boolean;
  }): void;
  pinWhiteboard(groupId: string, authorId: string, content: string): void;
  unpinWhiteboard(groupId: string, entryId: string): void;
  requestPeerInvocation(
    groupId: string,
    requesterId: string,
    targetSubagentId: string,
    prompt: string,
  ): Promise<void>;
}

export interface TutorMemoryManagementPort {
  readSlotMarkdown(layer: 'L2' | 'L3', slotOrSurface: string): Promise<string>;
  saveSlotMarkdown(layer: 'L2' | 'L3', slotOrSurface: string, markdown: string): Promise<void>;
  addPreference(text: string): Promise<{ readonly status: string; readonly message: string }>;
  searchMemory(query: string): Promise<readonly MemorySearchHit[]>;
  startConsolidation(
    mode: ConsolidationMode,
    onProgress?: (stage: string, progress: number) => void,
  ): Promise<ConsolidationRunRecord>;
  cancelConsolidation(runId: string): boolean;
  undoConsolidation(runId: string): Promise<boolean>;
  listRuns(): readonly ConsolidationRunRecord[];
  buildProvenanceGraph(): Promise<MemoryProvenanceGraph>;
  exportBundle(): Promise<MemoryExportBundle>;
  importBundle(bundle: MemoryExportBundle, mode: 'merge' | 'replace'): Promise<void>;
  deleteTarget(target: { readonly layer: 'L2' | 'L3'; readonly slotOrSurface: string } | 'all'): Promise<void>;
}

export interface TutorKnowledgeManagementPort {
  getVaultScope(): KnowledgeScopePolicy;
  updateVaultScope(scope: KnowledgeScopePolicy): void;
  syncVaultIndex(): Promise<{ readonly indexed: number; readonly removed: number; readonly chunks: number }>;
  listKnowledgeBases(): readonly KnowledgeBaseRecord[];
  createKnowledgeBase(options: {
    readonly id: string;
    readonly name: string;
    readonly type: KnowledgeBaseType;
  }): Promise<KnowledgeBaseRecord>;
  listParserEngines(): readonly ParserEngineStatus[];
  searchRag(options: {
    readonly query: string;
    readonly pipeline?: RagPipelineId;
    readonly enableQueryRewrite?: boolean;
    readonly enableRerank?: boolean;
  }): Promise<{
    readonly evidence: readonly EvidenceRef[];
    readonly warning?: string;
  }>;
  verifyEvidence(evidenceId: string): Promise<EvidenceVerificationResult>;
}

export interface TutorPracticeQuestionSummary {
  readonly questionId: string;
  readonly prompt: string;
  readonly referenceAnswer: string;
}

export interface TutorLearningManagementPort {
  listTopics(): readonly LearningTopic[];
  createCurriculumDraft(input: {
    readonly goal: LearningGoal;
    readonly sources: readonly TopicSource[];
  }): Promise<CurriculumDraft>;
  commitCurriculumDraft(draftId: string, expectedDigest?: string): Promise<LearningTopic>;
  getNextObjective(topicId: string): NextObjectiveDecision;
  evaluateTopicMastery(topicId: string): readonly MasteryEvaluation[];
  setLearnerOverride(topicId: string, kpId: string, enabled: boolean): Promise<void>;
  getPendingCard(topicId: string): InteractiveQuestionCard | null;
  submitQuestionAnswer(topicId: string, interactionId: string, userAnswer: string): Promise<{
    readonly finalResult: 'correct' | 'partial' | 'incorrect' | 'ungraded';
    readonly deterministic: DeterministicGradeOutcome;
    readonly semantic?: BoundedSemanticVerdict;
  }>;
  listAdaptiveReviewQueue(topicId: string): readonly AdaptiveReviewQueueItem[];
  addTeachingPreference(topicId: string, text: string): Promise<void>;
  listDuePracticeQuestions(): readonly TutorPracticeQuestionSummary[];
  reviewPracticeQuestion(questionId: string, rating: Sm2Rating): Promise<void>;
  listDueNoteFlashcards(): readonly NoteFlashcardItem[];
  reviewNoteFlashcard(cardId: string, remembered: boolean): Promise<NoteFlashcardItem>;
  exportFlashcardsAnkiTsv(): string;
}

export interface TutorSurfacesManagementPort {
  listReadingSessions(): readonly ReadingSessionRecord[];
  getReadingAnalytics(): ReadingAnalyticsSummary;
  listBooks(): readonly InteractiveBookRecord[];
  generateBook(input: { readonly id: string; readonly title: string; readonly goal: string }): Promise<InteractiveBookRecord>;
  exportBookMarkdown(bookId: string): string;
  generateQuestions(input: {
    readonly topic: string;
    readonly questionTypes?: readonly DeepQuestionType[];
    readonly count?: number;
  }): Promise<readonly GeneratedDeepQuestion[]>;
  startSolve(problem: string): Promise<DeepSolveSession>;
  recordJournalEntry(title: string, reflection: string): Promise<LearningJournalEntry>;
  listJournalEntries(): readonly LearningJournalEntry[];
  runDeepResearch(topic: string): Promise<DeepResearchRun>;
  createVisualization(visualizerId: VisualizerId, title: string, payload: string): Promise<VisualizationArtifact>;
}

export interface TutorModuleStatusItem {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly readinessStatus: 'ready' | 'disabled' | 'blocked' | 'unavailable';
  readonly readinessReason?: string;
}

export interface TutorPlatformManagementPort {
  getProjectedCalendar(anchorIso: string, view: CalendarViewMode): readonly ProjectedCalendarItem[];
  exportCalendarIcs(): string;
  listTasks(): readonly TaskBoardItem[];
  createTask(title: string): Promise<TaskBoardItem>;
  transitionTaskStatus(taskId: string, toStatus: TaskStatus): Promise<TaskBoardItem>;
  getAnalyticsSnapshot(): LearningAnalyticsSnapshot;
  getActiveProfile(): LearnerProfileRecord;
  listChannels(): readonly ChannelStatusRecord[];
  listModules(): readonly TutorModuleStatusItem[];
  setModuleEnabled(moduleId: string, enabled: boolean): Promise<readonly TutorModuleStatusItem[]>;
  createBackupSnapshot(): Promise<BackupSnapshotManifest>;
  runDoctor(): DoctorReport;
}

export interface TutorRuntimeServices {
  readonly moduleRegistry: ModuleRegistry;
  readonly capabilityRegistry: CapabilityRegistry;
  readonly providerHealthTracker: ProviderHealthTracker;
  readonly orchestrator: MultiAgentOrchestrator;
  readonly defaultCapabilityIds: readonly string[];
  readonly contextCompaction: ContextCompactionOptions;
  readonly fallbackProviders?: readonly FallbackProviderCandidate[];
  getFallbackProviders?(): readonly FallbackProviderCandidate[];
  readonly contextPersistence: TutorConversationContextPort;
  readonly partnerApprovals: PartnerGroupApprovalPort;
  readonly agentsManagement?: TutorAgentsManagementPort;
  readonly memoryManagement?: TutorMemoryManagementPort;
  readonly knowledgeManagement?: TutorKnowledgeManagementPort;
  readonly learningManagement?: TutorLearningManagementPort;
  readonly surfacesManagement?: TutorSurfacesManagementPort;
  readonly platformManagement?: TutorPlatformManagementPort;
  consultSubagent(
    conversationId: string,
    args: SessionToolConsultSubagentArgs,
    signal: AbortSignal,
    turnId?: string,
  ): Promise<SessionToolConsultSubagentResult>;
  readMemory?(
    args: SessionToolReadMemoryArgs,
    signal: AbortSignal,
  ): Promise<SessionToolReadMemoryResult>;
  writeMemory?(
    args: SessionToolWriteMemoryArgs,
    signal: AbortSignal,
  ): Promise<SessionToolWriteMemoryResult>;
  readSource?(
    conversationId: string,
    args: SessionToolReadSourceArgs,
    signal: AbortSignal,
  ): Promise<SessionToolReadSourceResult>;
  searchKnowledge?(
    args: SessionToolSearchKnowledgeArgs,
    signal: AbortSignal,
  ): Promise<SessionToolSearchKnowledgeResult>;
  recordChatTurnTrace?(
    conversationId: string,
    promptSummary: string,
  ): Promise<void>;
}

/** Application capabilities chat needs on top of the feature-neutral `FeatureHost`. */
export interface ChatFeatureHost extends FeatureHost {
  readonly restrictNativeTools?: boolean;
  readonly tutorRuntime?: TutorRuntimeServices;
  /** Advances when vault skills change, invalidating provider command caches. */
  getAgentSkillResourceGeneration(): number;
  readonly sessionRuntimes: ChatSessionRuntimes;
  bindSessionTools(conversationId: string): SessionToolBinding;
  readonly chatModelSelection: ChatModelSelectionPort;
  createConversation(options?: {
    providerId?: ProviderId;
    sessionId?: string;
    selectedModel?: string;
    linkedContentPath?: string;
    /** Kept only when it names a live project at creation. */
    projectId?: string;
    origin?: ConversationOrigin;
  }): Promise<Conversation>;
  switchConversation(id: string): Promise<Conversation | null>;
  assignConversationToCurrentDevice(id: string): Promise<boolean>;
  /** Removes a record without tab policy; only for rolling back a conversation the caller created. */
  deleteConversation(id: string): Promise<void>;
  /** The single owner of user archive, restore, pin, and delete intents. */
  readonly conversationLifecycle: ConversationLifecycle;
  renameConversation(id: string, title: string): Promise<void>;
  /** Completes generation atomically; null records failure. A changed title takes precedence. */
  completeConversationTitleGeneration(id: string, expectedTitle: string, title: string | null): Promise<void>;
  setLinkedContentPinned(contentPath: string, isPinned: boolean): Promise<void>;
  /** Sessions held by any chat pane's tabs, including unloaded panes and pending restoration. */
  getWorkspaceConversationIds(): ReadonlySet<string>;
  /**
   * `messages` is the saving session's transcript, which it keeps owning. `retainHistory` stores them instead as
   * history for a conversation no session has saved yet.
   */
  updateConversation(id: string, updates: ConversationMutablePatch, options?: { retainHistory?: boolean }): Promise<void>;
  /** An open session's live transcript, or history read from storage; nothing keeps the returned messages. */
  getConversationById(id: string): Promise<Conversation | null>;
  /** History for the session that will own it; the repository keeps no copy. */
  loadConversationForSession(id: string): Promise<Conversation | null>;
  /** Metadata after the native binding was checked and the model recovered, without reading history. */
  getReconciledConversation(id: string): Promise<ConversationMetadataSnapshot | null>;
  getConversationSummary(id: string): ConversationSummary | null;
  /** A detached copy without message history or any check of the native binding. */
  getConversationMetadata(id: string): ConversationMetadataSnapshot | null;
  getConversationList(): ConversationMeta[];
  ensureConversationMetadataLoaded(conversationIds: readonly string[]): Promise<void>;

  readonly executionPersistence: ChatExecutionPersistence;
  /** Resolve a conversation's raw `projectId` through `projects.get`; null means no project. */
  readonly projects: ChatProjects;

  /** Offers a view's presentation to the single zen workspace owner; returns its unregistration. */
  registerZenModeSource(source: ZenModeSource): () => void;

  getView(): ChatViewHost | null;
  getAllViews(): ChatViewHost[];
  findConversationAcrossViews(
    conversationId: string,
  ): { view: ChatViewHost; tabId: TabId } | null;
}
