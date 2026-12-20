import type { MultiAgentOrchestrator } from '@/core/agents/MultiAgentOrchestrator';
import type {
  BoundedSemanticVerdict,
  DeterministicGradeOutcome,
  ErrorCategory,
  InteractiveQuestionCard,
} from '@/core/assessment/DeterministicGrader';
import type { CapabilityRegistry } from '@/core/capabilities/CapabilityRegistry';
import type { TutorCodingLabPort } from '@/core/coding/CodingLabModels';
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
import type { TutorKnowledgeGraphPort } from '@/core/knowledge/KnowledgeGraphModels';
import type { KnowledgeScopePolicy } from '@/core/knowledge/ScopePolicy';
import type {
  CurriculumDraft,
  LearningGoal,
  LearningObjective,
  LearningTopic,
  TopicSource,
} from '@/core/learning/CurriculumModels';
import type { MasteryAttemptSample, MasteryEvaluation } from '@/core/learning/MasteryEngine';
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
  CalendarEvent,
  CalendarViewMode,
  ChannelBridgeConfig,
  ChannelStatusRecord,
  DoctorReport,
  LearnerProfileRecord,
  LearningAnalyticsSnapshot,
  MessagingChannelId,
  PartnerMessageRecord,
  PartnerProfileRecord,
  ProjectedCalendarItem,
  RestorePreviewReport,
  RestoreResult,
  SidecarHealthCheckResult,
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
  CoWriterProposal,
  DeepQuestionType,
  DeepResearchRun,
  DeepSolveSession,
  GeneratedDeepQuestion,
  InteractiveBookRecord,
  LearningJournalEntry,
  NotebookCollection,
  NotebookEntry,
  ReadingAnalyticsSummary,
  ReadingHighlight,
  ReadingMediaKind,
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
  verifyEvidenceRef?(ref: EvidenceRef): Promise<EvidenceVerificationResult>;
  registerSourceEvidence?(ref: EvidenceRef): EvidenceRef;
  registerPdfEvidence?(input: {
    readonly sourcePath: string;
    readonly pageIndex: number;
    readonly excerpt: string;
    readonly selection?: string;
  }): { readonly ref: EvidenceRef; readonly deduplicated: boolean };
}

export interface TutorPracticeQuestionSummary {
  readonly questionId: string;
  readonly prompt: string;
  readonly referenceAnswer: string;
}

export interface TutorInteractiveStepSummary {
  readonly decision: NextObjectiveDecision;
  readonly explanationText?: string;
  readonly questionCard?: InteractiveQuestionCard;
  readonly turnEnded: boolean;
  readonly turnEndReason?: 'question_card_presented' | 'answered' | 'completed';
  readonly answerFeedback?: string;
}

export interface TutorSurfaceGrade {
  readonly finalResult: 'correct' | 'partial' | 'incorrect' | 'ungraded';
  readonly deterministic: DeterministicGradeOutcome;
  readonly semantic?: BoundedSemanticVerdict;
  readonly attemptId?: string;
  readonly mastery?: MasteryEvaluation | null;
}

export interface TutorKpErrorSummary {
  readonly errorId: string;
  readonly attemptId: string;
  readonly questionId: string;
  readonly category: ErrorCategory;
  readonly userAnswer: string;
  readonly referenceAnswer: string;
  readonly resolved: boolean;
  readonly createdAtMs: number;
}

export interface TutorKpDiagnostics {
  readonly objective: LearningObjective;
  readonly mastery: MasteryEvaluation | null;
  readonly attempts: readonly MasteryAttemptSample[];
  readonly errors: readonly TutorKpErrorSummary[];
  readonly evidenceCount: number;
  readonly sources: readonly EvidenceRef[];
  readonly nextReviewAtMs: number | null;
}

export interface TutorLearningManagementPort {
  listTopics(): readonly LearningTopic[];
  addObjectiveToTopic?(
    topicId: string,
    input: {
      readonly id?: string;
      readonly title: string;
      readonly description: string;
      readonly knowledgeType?: 'CONCEPT' | 'MEMORY' | 'PROCEDURE' | 'DESIGN';
      readonly prerequisiteIds?: readonly string[];
      readonly moduleId?: string;
    },
  ): Promise<{ readonly topic: LearningTopic; readonly objective: LearningObjective }>;
  getKpDiagnostics?(topicId: string, kpId: string): TutorKpDiagnostics | null;
  addNoteFlashcard?(input: {
    readonly cardId: string;
    readonly notePath: string;
    readonly front: string;
    readonly back: string;
    readonly tags?: readonly string[];
  }): Promise<NoteFlashcardItem>;
  listNoteFlashcards?(onlyDue?: boolean): readonly NoteFlashcardItem[];
  createCurriculumDraft(input: {
    readonly goal: LearningGoal;
    readonly sources: readonly TopicSource[];
  }): Promise<CurriculumDraft>;
  commitCurriculumDraft(draftId: string, expectedDigest?: string): Promise<LearningTopic>;
  getNextObjective(topicId: string): NextObjectiveDecision;
  evaluateTopicMastery(topicId: string): readonly MasteryEvaluation[];
  setLearnerOverride(topicId: string, kpId: string, enabled: boolean): Promise<void>;
  getPendingCard(topicId: string): InteractiveQuestionCard | null;
  runInteractiveTutorStep(input: {
    readonly topicId: string;
    readonly learnerMessage?: string;
    readonly sourceText?: string;
  }): Promise<TutorInteractiveStepSummary>;
  generateAndPresentQuestionCard(input: {
    readonly topicId: string;
    readonly kpId: string;
    readonly sourceText?: string;
  }): Promise<InteractiveQuestionCard>;
  generateSurfaceQuestion?(topicId: string, kpId: string, signal: AbortSignal, evidence?: EvidenceRef): Promise<InteractiveQuestionCard>;
  generateTemporaryQuestion?(subject: string, signal: AbortSignal): Promise<InteractiveQuestionCard>;
  gradeTemporaryQuestion?(card: InteractiveQuestionCard, answer: string, signal: AbortSignal): Promise<TutorSurfaceGrade>;
  submitSurfaceQuestion?(
    card: InteractiveQuestionCard,
    answer: string,
    hints: number,
    signal: AbortSignal,
    options?: { readonly baselineOnly?: boolean },
  ): Promise<TutorSurfaceGrade>;
  promoteTemporaryQuestion?(subject: string, card: InteractiveQuestionCard, answer: string, hints: number, signal: AbortSignal): Promise<LearningTopic>;
  submitQuestionAnswer(topicId: string, interactionId: string, userAnswer: string): Promise<{
    readonly finalResult: 'correct' | 'partial' | 'incorrect' | 'ungraded';
    readonly deterministic: DeterministicGradeOutcome;
    readonly semantic?: BoundedSemanticVerdict;
  }>;
  repairQuestion(input: {
    readonly topicId?: string;
    readonly questionId: string;
    readonly action: 'void' | 'correct';
    readonly newReferenceAnswer?: string;
    readonly reason: string;
  }): Promise<{ readonly affectedAttempts: number }>;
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
  upsertReadingSession(input: {
    readonly id: string;
    readonly title: string;
    readonly mediaKind: ReadingMediaKind;
    readonly sourcePath: string;
    readonly progressPercent?: number;
    readonly lastLocation?: string;
    readonly addedMinutes?: number;
  }): Promise<ReadingSessionRecord>;
  addReadingHighlight(
    sessionId: string,
    input: { readonly quote: string; readonly annotation?: string; readonly location: string },
  ): Promise<ReadingHighlight>;
  explainReadingExcerpt(sessionId: string, excerpt: string, question?: string): Promise<string>;
  getReadingAnalytics(): ReadingAnalyticsSummary;
  listBooks(): readonly InteractiveBookRecord[];
  generateBook(input: { readonly id: string; readonly title: string; readonly goal: string }): Promise<InteractiveBookRecord>;
  editBookBlock(bookId: string, blockId: string, content: string): Promise<InteractiveBookRecord>;
  bookPageChat(bookId: string, pageId: string, userQuestion: string): Promise<string>;
  exportBookMarkdown(bookId: string): string;
  listNotebooks(): readonly NotebookCollection[];
  createNotebook(id: string, title: string): Promise<NotebookCollection>;
  saveNotebookEntry(
    notebookId: string,
    input: { readonly title: string; readonly content: string; readonly sourceRef?: string; readonly tags?: readonly string[] },
  ): Promise<NotebookEntry>;
  proposeCoWriterEdit(input: {
    readonly targetNotePath: string;
    readonly mode: CoWriterProposal['mode'];
    readonly instruction: string;
    readonly existingContext?: string;
  }): Promise<CoWriterProposal>;
  applyCoWriterProposal(proposalId: string, authorization: { readonly authorized: boolean }): Promise<CoWriterProposal>;
  generateFlashcardsFromSource(input: {
    readonly notePath: string;
    readonly sourceContent: string;
    readonly count?: number;
  }): Promise<readonly NoteFlashcardItem[]>;
  generateQuestions(input: {
    readonly topic: string;
    readonly questionTypes?: readonly DeepQuestionType[];
    readonly count?: number;
  }): Promise<readonly GeneratedDeepQuestion[]>;
  mimicExamWorksheet(input: {
    readonly worksheetTitle: string;
    readonly worksheetText: string;
    readonly targetTopic?: string;
  }): Promise<readonly GeneratedDeepQuestion[]>;
  startSolve(problem: string): Promise<DeepSolveSession>;
  listSolveSessions(): readonly DeepSolveSession[];
  revealNextSolveHint(sessionId: string): Promise<{ readonly hint: string | null; readonly revealedHints: number }>;
  askSolveFollowup(sessionId: string, question: string): Promise<string>;
  recordJournalEntry(title: string, reflection: string): Promise<LearningJournalEntry>;
  listJournalEntries(): readonly LearningJournalEntry[];
  runDeepResearch(topic: string): Promise<DeepResearchRun>;
  cancelResearch(runId: string): boolean;
  createVisualization(visualizerId: VisualizerId, title: string, payload: string): Promise<VisualizationArtifact>;
  testMediaSidecarHealth(endpointUrl: string): Promise<SidecarHealthCheckResult>;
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
  createCalendarEvent(input: {
    readonly title: string;
    readonly startIso: string;
    readonly endIso: string;
    readonly allDay?: boolean;
  }): Promise<CalendarEvent>;
  deleteCalendarEvent(eventId: string): Promise<boolean>;
  exportCalendarIcs(): string;
  importCalendarIcs(icsText: string): Promise<number>;
  listTasks(): readonly TaskBoardItem[];
  createTask(title: string): Promise<TaskBoardItem>;
  transitionTaskStatus(taskId: string, toStatus: TaskStatus): Promise<TaskBoardItem>;
  generateAiTasksForObjective(input: {
    readonly topicId: string;
    readonly objectiveTitle: string;
    readonly dueDateIso?: string;
  }): Promise<readonly TaskBoardItem[]>;
  getAnalyticsSnapshot(): LearningAnalyticsSnapshot;
  getActiveProfile(): LearnerProfileRecord;
  listLearnerProfiles(): readonly LearnerProfileRecord[];
  createLearnerProfile(id: string, displayName: string): Promise<LearnerProfileRecord>;
  switchLearnerProfile(profileId: string): Promise<LearnerProfileRecord>;
  listPartners(): readonly PartnerProfileRecord[];
  upsertPartner(input: {
    readonly id: string;
    readonly name: string;
    readonly persona: string;
    readonly subagentId: string;
  }): Promise<PartnerProfileRecord>;
  sendPartnerMessage(partnerId: string, userText: string): Promise<PartnerMessageRecord>;
  listChannels(): readonly ChannelStatusRecord[];
  configureChannel(config: ChannelBridgeConfig): Promise<ChannelStatusRecord>;
  probeChannelHealth(channelId: MessagingChannelId): Promise<ChannelStatusRecord>;
  listModules(): readonly TutorModuleStatusItem[];
  setModuleEnabled(moduleId: string, enabled: boolean): Promise<readonly TutorModuleStatusItem[]>;
  createBackupSnapshot(): Promise<BackupSnapshotManifest>;
  previewRestore(manifest: BackupSnapshotManifest): Promise<RestorePreviewReport>;
  applyRestore(
    manifest: BackupSnapshotManifest,
    auth: { readonly authorized: boolean },
  ): Promise<RestoreResult>;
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
  readonly knowledgeGraph?: TutorKnowledgeGraphPort;
  readonly codingLab?: TutorCodingLabPort;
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
  getTeachingContext?(conversationId: string | null): string | undefined;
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
