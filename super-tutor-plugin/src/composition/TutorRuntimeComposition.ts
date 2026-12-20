import { PartnerGroupService } from '@/app/agents/PartnerGroupService';
import {
  SubagentDelegationService,
  type SubagentExecutionInput,
  type SubagentExecutionOutput,
  type SubagentExecutionPort,
} from '@/app/agents/SubagentDelegationService';
import { CodingLabService } from '@/app/coding/CodingLabService';
import { PartnersAndProfilesService } from '@/app/collaboration/PartnersAndProfilesService';
import { DocumentParserService } from '@/app/knowledge/DocumentParserService';
import { HybridRetrievalService } from '@/app/knowledge/HybridRetrievalService';
import { KnowledgeBaseManager } from '@/app/knowledge/KnowledgeBaseManager';
import { KnowledgeGraphService } from '@/app/knowledge/KnowledgeGraphService';
import {
  type ObsidianVaultPort,
  ObsidianVaultSource,
} from '@/app/knowledge/ObsidianVaultSource';
import { SourceGroundingService } from '@/app/knowledge/SourceGroundingService';
import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import { AssessmentLedger } from '@/app/learning/AssessmentLedger';
import { LearningEngineCoordinator } from '@/app/learning/LearningEngineCoordinator';
import { LearningPathStore } from '@/app/learning/LearningPathStore';
import { LearnerMemoryStore } from '@/app/memory/LearnerMemoryStore';
import { MemoryConsolidator } from '@/app/memory/MemoryConsolidator';
import { type MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import { PlatformOperationsService } from '@/app/platform/PlatformOperationsService';
import { CalendarAndTaskService } from '@/app/productivity/CalendarAndTaskService';
import { LearningAnalyticsService } from '@/app/productivity/LearningAnalyticsService';
import { PracticeBankService } from '@/app/review/PracticeBankService';
import { TutorRuntimeStateStore } from '@/app/storage/TutorRuntimeStateStore';
import { JournalAndResearchService } from '@/app/surfaces/JournalAndResearchService';
import { NotebookAndFlashcardsService } from '@/app/surfaces/NotebookAndFlashcardsService';
import { QuestionAndSolveService } from '@/app/surfaces/QuestionAndSolveService';
import { ReadingAndBooksService } from '@/app/surfaces/ReadingAndBooksService';
import { VisualizerAndMediaService } from '@/app/surfaces/VisualizerAndMediaService';
import { MultiAgentOrchestrator } from '@/core/agents/MultiAgentOrchestrator';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { CapabilityRegistry } from '@/core/capabilities/CapabilityRegistry';
import type { ProviderInteractionPort } from '@/core/execution';
import {
  L3_MEMORY_SLOTS,
  type L3MemorySlot,
  MEMORY_SURFACES,
  type MemorySurface,
  parseMemoryDocument,
  serializeMemoryDocument,
} from '@/core/memory/MemoryDocument';
import { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import { ProviderRegistry } from '@/core/providers/ProviderRegistry';
import type {
  PartnerGroupApprovalItem,
  TutorAgentsManagementPort,
  TutorKnowledgeManagementPort,
  TutorLearningManagementPort,
  TutorMemoryManagementPort,
  TutorPlatformManagementPort,
  TutorRuntimeServices,
  TutorSurfacesManagementPort,
} from '@/features/chat/ChatFeatureHost';
import type { FallbackProviderCandidate } from '@/features/chat/execution/turnFailover';

export interface TutorRuntimeComposition {
  readonly stateStore: TutorRuntimeStateStore;
  readonly memoryTraces: MemoryTraceStore;
  readonly learnerMemory: LearnerMemoryStore;
  readonly memoryConsolidator: MemoryConsolidator;
  readonly vaultSource?: ObsidianVaultSource;
  readonly documentParser: DocumentParserService;
  readonly knowledgeBases: KnowledgeBaseManager;
  readonly ragService: HybridRetrievalService;
  readonly sourceGrounding: SourceGroundingService;
  readonly learningEngine: LearningEngineCoordinator;
  readonly knowledgeGraph: KnowledgeGraphService;
  readonly codingLab: CodingLabService;
  readonly readingAndBooks: ReadingAndBooksService;
  readonly notebooksAndFlashcards: NotebookAndFlashcardsService;
  readonly questionsAndSolve: QuestionAndSolveService;
  readonly journalAndResearch: JournalAndResearchService;
  readonly visualizerAndMedia: VisualizerAndMediaService;
  readonly calendarAndTasks: CalendarAndTaskService;
  readonly learningAnalytics: LearningAnalyticsService;
  readonly partnersAndProfiles: PartnersAndProfilesService;
  readonly platformOperations: PlatformOperationsService;
  readonly moduleRegistry: ModuleRegistry;
  readonly capabilityRegistry: CapabilityRegistry;
  readonly providerHealthTracker: ProviderHealthTracker;
  readonly orchestrator: MultiAgentOrchestrator;
  readonly subagentDelegation: SubagentDelegationService;
  readonly partnerGroups: PartnerGroupService;
  readonly services: TutorRuntimeServices;
  dispose(): void;
}

const DEFAULT_CONTEXT_COMPACTION = {
  maxHistoryChars: 48_000,
  minRecentMessages: 6,
  snipToolResultsOverChars: 2_000,
} as const;

const SUBAGENT_PASSIVE_INTERACTION_PORT: ProviderInteractionPort = {
  requestApproval: async ({ interactionId }) => ({
    interactionId,
    value: null,
  }),
  askUserQuestion: async ({ interactionId }) => ({ interactionId, answers: null }),
  dismissInteraction: () => undefined,
};

function createProviderSubagentExecutionPort(
  providerHost: ProviderHost,
): SubagentExecutionPort {
  let runSeq = 0;
  return {
    async runSubagentTurn(input: SubagentExecutionInput): Promise<SubagentExecutionOutput> {
      const backend = ProviderRegistry.createExecutionBackend(
        providerHost,
        input.subagent.providerId,
      );
      const sessionInstanceId = `subagent-${input.subagent.id}-${++runSeq}`;
      const session = backend.createSession({
        lifecycle: 'ephemeral',
        nativePersistence: 'provider-default',
        workingDirectory: providerHost.workingDirectory ?? '.',
        interactionPort: SUBAGENT_PASSIVE_INTERACTION_PORT,
        resumeSeed: input.existingSessionId
          ? { providerSessionId: input.existingSessionId }
          : undefined,
      });

      const promptParts = [
        input.contextSummary ? `[Delegated context]\n${input.contextSummary}` : '',
        input.prompt,
      ].filter(Boolean);

      const signal = input.signal ?? new AbortController().signal;
      const run = session.execute({
        inputId: `sub-turn-${runSeq}`,
        input: [{ type: 'text', text: promptParts.join('\n\n') }],
        configuration: {
          model: input.subagent.modelId,
          systemInstructions: {
            kind: 'main-agent',
            instructions: input.subagent.systemInstructions ?? '',
          },
        },
        toolPolicy: { kind: 'passive' },
        signal,
      });

      const onAbort = () => run.cancel();
      input.signal?.addEventListener('abort', onAbort, { once: true });
      if (input.signal?.aborted) run.cancel();

      let outputText = '';
      let observedOutput = false;
      try {
        for await (const event of run.events) {
          if (event.type === 'text_delta') {
            outputText += event.text;
            observedOutput = true;
          } else if (event.type === 'execution_error') {
            throw new Error(event.message);
          } else if (event.type === 'cancelled') {
            break;
          }
        }
        const snapshot = session.getSnapshot();
        return {
          text: outputText,
          sessionId: snapshot.providerSessionId ?? input.existingSessionId ?? sessionInstanceId,
          observedOutput,
        };
      } finally {
        input.signal?.removeEventListener('abort', onAbort);
        await session.dispose();
      }
    },
  };
}

function createDefaultModuleRegistry(): ModuleRegistry {
  const registry = new ModuleRegistry();
  registry.register({
    id: 'core-chat',
    name: 'Core Chat Runtime',
    description: 'Baseline Super Tutor chat execution and prompt assembly',
    capabilities: ['tutor-runtime'],
  });
  registry.register({
    id: 'context-compaction',
    name: 'Context Compaction',
    description: 'Branch-aware conversation history compaction and folded sources',
    requires: ['core-chat'],
  });
  registry.register({
    id: 'provider-failover',
    name: 'Provider Failover',
    description: 'Health cooldown ladder and no-splice provider fallback',
    requires: ['core-chat'],
  });
  registry.register({
    id: 'multi-agent',
    name: 'Multi-Agent Orchestrator',
    description: 'Bounded labeled loops and staged multi-agent pipelines',
    requires: ['core-chat'],
  });
  registry.register({
    id: 'subagent-delegation',
    name: 'Subagent Delegation',
    description: 'Cross-turn subagent consultation and direct handoff',
    requires: ['multi-agent'],
    tools: ['claudian_consult_subagent'],
  });
  registry.register({
    id: 'partner-groups',
    name: 'Partner Groups',
    description: 'Multi-agent discussion rooms with approval-gated peer invocations',
    requires: ['subagent-delegation'],
  });
  registry.register({
    id: 'openai-compat',
    name: 'OpenAI-Compatible Provider',
    description: 'Custom OpenAI-compatible HTTP/SSE endpoints with API KeyPool',
    requires: ['provider-failover'],
  });
  registry.register({
    id: 'memory-l1-l3',
    name: 'L1–L3 Learner Memory',
    description: 'Zero-vector ULID-footnote Markdown learner memory separated from chat history',
    requires: ['core-chat'],
    tools: ['claudian_read_memory', 'claudian_write_memory'],
  });
  registry.register({
    id: 'obsidian-knowledge',
    name: 'Obsidian Knowledge Source',
    description: 'Native Vault note search, links, backlinks, tags, properties, and explicit-auth writes',
    requires: ['core-chat'],
  });
  registry.register({
    id: 'hybrid-rag',
    name: 'Hybrid RAG & Source Grounding',
    description: 'All 9 DeepTutor RAG pipelines, 7 document parsers, and digest-verified source grounding',
    requires: ['obsidian-knowledge'],
    tools: ['claudian_read_source', 'claudian_search_knowledge'],
  });
  registry.register({
    id: 'learning-engine',
    name: 'Learning Engine, Mastery & 3 SRS Schedulers',
    description: 'Curriculum DAG, MasteryEngine, TutorPolicy, Assessment & Adaptive/SM-2/Flashcard SRS',
    requires: ['memory-l1-l3', 'hybrid-rag'],
  });
  registry.register({
    id: 'learning-surfaces',
    name: 'All 14 Learning Surfaces',
    description: 'Reading, Books (19 blocks), Notebooks/Co-Writer, Flashcards, Deep Questions/Mimic, Solve, Journal, Research, Visualizers & Media',
    requires: ['learning-engine', 'multi-agent'],
  });
  registry.register({
    id: 'productivity-platform',
    name: 'Productivity, Collaboration & Platform',
    description: 'Calendar, Kanban Tasks, Real-Evidence Analytics, Partners/Profiles, 16 Channels, Backup & Doctor',
    requires: ['learning-surfaces', 'partner-groups'],
  });
  registry.validateDependencyGraph();
  return registry;
}

function createDefaultCapabilityRegistry(): CapabilityRegistry {
  const registry = new CapabilityRegistry();
  registry.register({
    id: 'tutor-runtime',
    runtimeSnapshot: (ctx) => {
      const provider = typeof ctx.metadata.providerId === 'string' ? ctx.metadata.providerId : null;
      if (!provider) return null;
      return {
        name: 'tutor_session',
        content: `provider=${provider}`,
      };
    },
  });
  return registry;
}

const GLOBAL_PLATFORM_FILES = new Set([
  '.super-tutor/platform/collaboration.json',
  '.super-tutor/platform/modules.json',
  '.super-tutor/platform/cli-apps.json',
]);

/**
 * Wraps the Vault adapter so non-default learner profiles read and write strictly
 * inside `.super-tutor/profiles/<profileId>/...`, providing real storage isolation
 * across Memory, Knowledge, Learning, Surfaces, Calendar, Tasks, and Runtime state (G-12).
 */
function createProfileScopedAdapter(
  base: MemoryFileAdapter,
  getActiveProfileId: () => string,
): MemoryFileAdapter {
  const scopePath = (rawPath: string): string => {
    const profileId = getActiveProfileId();
    if (!profileId || profileId === 'default') return rawPath;
    const norm = rawPath.replace(/\\/g, '/');
    if (!norm.startsWith('.super-tutor/')) return rawPath;
    if (norm.startsWith('.super-tutor/profiles/')) return norm;
    if (GLOBAL_PLATFORM_FILES.has(norm)) return norm;
    const rest = norm.slice('.super-tutor/'.length);
    return `.super-tutor/profiles/${profileId}/${rest}`;
  };

  const unscopePath = (fullPath: string): string => {
    const profileId = getActiveProfileId();
    if (!profileId || profileId === 'default') return fullPath;
    const prefix = `.super-tutor/profiles/${profileId}/`;
    return fullPath.startsWith(prefix) ? `.super-tutor/${fullPath.slice(prefix.length)}` : fullPath;
  };

  return {
    exists: (p: string) => base.exists(scopePath(p)),
    read: (p: string) => base.read(scopePath(p)),
    write: (p: string, data: string) => base.write(scopePath(p), data),
    ...(base.mkdir ? { mkdir: (p: string) => base.mkdir!(scopePath(p)) } : {}),
    ...(base.remove ? { remove: (p: string) => base.remove!(scopePath(p)) } : {}),
    ...(base.list
      ? {
        list: async (p: string) => {
          const res = await base.list!(scopePath(p));
          return {
            files: res.files.map(unscopePath),
            folders: res.folders.map(unscopePath),
          };
        },
      }
      : {}),
  };
}

export async function createTutorRuntimeComposition(options: {
  readonly storage: Pick<SharedAppStorage, 'getAdapter'>;
  readonly providerHost: ProviderHost;
  readonly subagentPort?: SubagentExecutionPort;
  readonly getFallbackProviders?: () => readonly FallbackProviderCandidate[];
  readonly vaultPort?: ObsidianVaultPort;
  readonly vaultConfigDir?: string;
  readonly fileExists?: (path: string) => boolean;
  readonly tutorModelExecutor?: TutorModelExecutor;
  readonly onLearnerProfileChanging?: () => void;
  readonly onLearnerProfileChanged?: (profileId: string) => void;
}): Promise<TutorRuntimeComposition> {
  const baseAdapter = options.storage.getAdapter();
  const moduleRegistry = createDefaultModuleRegistry();
  const providerHealthTracker = new ProviderHealthTracker();
  const platformOperations = new PlatformOperationsService(baseAdapter, moduleRegistry, providerHealthTracker);
  await platformOperations.recoverPendingRestore();
  let activeProfileId = 'default';
  if (await baseAdapter.exists('.super-tutor/platform/collaboration.json')) {
    try {
      const col = JSON.parse(await baseAdapter.read('.super-tutor/platform/collaboration.json')) as {
        activeProfileId?: string;
        profiles?: readonly { readonly id: string }[];
      };
      const id = col.activeProfileId;
      if (id && /^[a-z0-9_-]+$/i.test(id) && col.profiles?.some(profile => profile.id === id)) activeProfileId = id;
    } catch {
      // Keep default profile
    }
  }
  const scopedAdapter = createProfileScopedAdapter(baseAdapter, () => activeProfileId);

  const stateStore = new TutorRuntimeStateStore(scopedAdapter);
  const persisted = await stateStore.load();
  const memoryTraces = new MemoryTraceStore(scopedAdapter);
  const learnerMemory = new LearnerMemoryStore(scopedAdapter, memoryTraces);
  const vaultSource = options.vaultPort
    ? new ObsidianVaultSource(options.vaultPort, {
      configDir: options.vaultConfigDir,
      allowWrites: false,
    })
    : undefined;
  const documentParser = new DocumentParserService(scopedAdapter);
  const knowledgeBases = new KnowledgeBaseManager(scopedAdapter, documentParser);
  await knowledgeBases.load();
  const ragService = new HybridRetrievalService(knowledgeBases);
  const sourceGrounding = new SourceGroundingService(vaultSource, knowledgeBases, options.fileExists);

  const learningPathStore = new LearningPathStore(scopedAdapter);
  const assessmentLedger = new AssessmentLedger(scopedAdapter);
  const practiceBank = new PracticeBankService(scopedAdapter);
  const tutorModelExecutor: TutorModelExecutor = options.tutorModelExecutor ?? (async ({
    systemPrompt,
    userPrompt,
    signal,
  }) => {
    const providerId = ProviderRegistry.resolveSettingsProviderId(options.providerHost.settings);
    const modelPolicy = ProviderRegistry.getModelPolicy(providerId);
    const defaultModel = modelPolicy.getDefaultModel?.(options.providerHost.settings) ?? undefined;
    const backend = ProviderRegistry.createExecutionBackend(options.providerHost, providerId);
    const session = backend.createSession({
      lifecycle: 'ephemeral',
      nativePersistence: 'provider-default',
      workingDirectory: options.providerHost.workingDirectory ?? '.',
      interactionPort: SUBAGENT_PASSIVE_INTERACTION_PORT,
    });
    const runSignal = signal ?? new AbortController().signal;
    const run = session.execute({
      inputId: `tutor-learn-${Date.now()}`,
      input: [{ type: 'text', text: userPrompt }],
      configuration: {
        ...(defaultModel ? { model: defaultModel } : {}),
        systemInstructions: {
          kind: 'main-agent',
          instructions: systemPrompt,
        },
      },
      toolPolicy: { kind: 'passive' },
      signal: runSignal,
    });
    let text = '';
    try {
      for await (const ev of run.events) {
        if (ev.type === 'text_delta') {
          text += ev.text;
        } else if (ev.type === 'execution_error') {
          throw new Error(ev.message);
        }
      }
    } finally {
      await session.dispose();
    }
    return text.trim();
  });
  const memoryConsolidator = new MemoryConsolidator(
    scopedAdapter,
    memoryTraces,
    learnerMemory,
    undefined,
    tutorModelExecutor,
  );
  const learningEngine = new LearningEngineCoordinator(
    scopedAdapter,
    learningPathStore,
    assessmentLedger,
    practiceBank,
    tutorModelExecutor,
    ragService,
    memoryTraces,
    undefined,
    sourceGrounding,
  );
  await learningEngine.load();

  const knowledgeGraph = new KnowledgeGraphService(
    scopedAdapter,
    learningEngine,
    learningPathStore,
    tutorModelExecutor,
    sourceGrounding,
  );
  await knowledgeGraph.load();

  const codingLab = new CodingLabService(
    scopedAdapter,
    tutorModelExecutor,
    memoryTraces,
  );
  await codingLab.load();

  const readingAndBooks = new ReadingAndBooksService(
    scopedAdapter,
    tutorModelExecutor,
    assessmentLedger,
    memoryTraces,
  );
  await readingAndBooks.load();

  const notebooksAndFlashcards = new NotebookAndFlashcardsService(
    scopedAdapter,
    tutorModelExecutor,
    learningEngine,
    vaultSource,
    memoryTraces,
  );
  await notebooksAndFlashcards.load();

  const questionsAndSolve = new QuestionAndSolveService(
    scopedAdapter,
    tutorModelExecutor,
    ragService,
    practiceBank,
  );
  await questionsAndSolve.load();

  const orchestrator = new MultiAgentOrchestrator();
  const journalAndResearch = new JournalAndResearchService(
    scopedAdapter,
    tutorModelExecutor,
    orchestrator,
    ragService,
    memoryTraces,
  );
  await journalAndResearch.load();

  const visualizerAndMedia = new VisualizerAndMediaService(
    scopedAdapter,
    tutorModelExecutor,
  );

  const calendarAndTasks = new CalendarAndTaskService(
    scopedAdapter,
    learningEngine,
    tutorModelExecutor,
  );
  await calendarAndTasks.load();

  const learningAnalytics = new LearningAnalyticsService(
    learningEngine,
    readingAndBooks,
    journalAndResearch,
  );

  const capabilityRegistry = createDefaultCapabilityRegistry();
  capabilityRegistry.register({
    id: 'knowledge-rag',
    runtimeSnapshot: () => {
      const kbCount = knowledgeBases.listKnowledgeBases().length;
      const noteCount = vaultSource ? vaultSource.listNotes().length : 0;
      if (kbCount === 0 && noteCount === 0) return null;
      return {
        name: 'knowledge_context',
        content: `vault_notes=${noteCount}, knowledge_bases=${kbCount}`,
      };
    },
  });
  capabilityRegistry.register({
    id: 'mastery-learning',
    runtimeSnapshot: () => {
      const topics = learningPathStore.listTopics();
      if (topics.length === 0) return null;
      const primary = topics[0];
      const next = learningEngine.getNextObjective(primary.id);
      return {
        name: 'mastery_learning',
        content: `topic=${primary.goal.title}, next_action=${next.action}${next.objective ? `, objective=${next.objective.title}` : ''}`,
      };
    },
  });

  const subagentPort = options.subagentPort ?? createProviderSubagentExecutionPort(options.providerHost);
  const subagentDelegation = new SubagentDelegationService(subagentPort, providerHealthTracker, {
    onStateChanged: (snapshot) => stateStore.saveSubagentState(snapshot),
  });
  subagentDelegation.hydrateState(persisted.subagents);

  const partnersAndProfiles = new PartnersAndProfilesService(
    options.storage.getAdapter(),
    subagentDelegation,
    memoryTraces,
  );
  await partnersAndProfiles.load();

  await platformOperations.load();

  const partnerGroups = new PartnerGroupService(
    subagentDelegation,
    () => Date.now(),
    (snapshot) => stateStore.savePartnerGroupState(snapshot),
  );
  partnerGroups.hydrateState(persisted.partnerGroups);

  const partnerApprovals = {
    listPendingApprovals: (): readonly PartnerGroupApprovalItem[] =>
      partnerGroups.listPendingInvocations().map((inv) => ({
        invocationId: inv.id,
        groupId: inv.groupId,
        groupName: partnerGroups.getGroup(inv.groupId)?.name ?? inv.groupId,
        requesterId: inv.requesterId,
        targetSubagentId: inv.targetSubagentId,
        prompt: inv.prompt,
      })),
    approveInvocation: async (invocationId: string, signal?: AbortSignal) => {
      await partnerGroups.approvePeerInvocation(invocationId, signal);
    },
    rejectInvocation: (invocationId: string, reason: string) => {
      partnerGroups.rejectPeerInvocation(invocationId, reason);
    },
  };

  const agentsManagement: TutorAgentsManagementPort = {
    ...partnerApprovals,
    listAvailableProviderIds: () => ProviderRegistry.getRegisteredProviderIds(),
    listSubagents: () => subagentDelegation.listSubagents(),
    registerSubagent: (descriptor) => { subagentDelegation.registerSubagent(descriptor); },
    runDelegatedTask: (subagentId, prompt, signal) =>
      subagentDelegation.handoff({
        parentConversationId: 'agents-modal',
        subagentId,
        prompt,
        signal,
      }),
    runOrchestratedPipeline: async (goal, stageSubagentIds, signal) => {
      const stages = stageSubagentIds.map((subagentId) => [
        {
          id: subagentId,
          name: subagentId,
          run: async ({ goal: stageGoal, priorOutputs, signal: stageSignal }: {
            readonly goal: string;
            readonly priorOutputs: Readonly<Record<string, unknown>>;
            readonly signal?: AbortSignal;
          }) => {
            const contextSummary = Object.keys(priorOutputs).length > 0
              ? `Prior stage outputs:\n${JSON.stringify(priorOutputs, null, 2)}`
              : undefined;
            const res = await subagentDelegation.handoff({
              parentConversationId: 'orchestrator-pipeline',
              subagentId,
              prompt: stageGoal,
              contextSummary,
              signal: stageSignal,
            });
            return res.text ?? res.errorMessage ?? res.status;
          },
        },
      ]);
      const outcome = await orchestrator.runStagedPipeline(goal, stages, signal);
      return outcome.outputs;
    },
    listPartnerGroups: () => partnerGroups.listGroups(),
    createPartnerGroup: (groupOptions) => {
      partnerGroups.createGroup({
        id: groupOptions.id,
        name: groupOptions.name,
        requirePeerApproval: groupOptions.requirePeerApproval ?? true,
        members: groupOptions.memberSubagentIds.map((subagentId) => ({
          subagentId,
          role: 'member',
        })),
      });
    },
    pinWhiteboard: (groupId, authorId, content) => {
      partnerGroups.pinToWhiteboard(groupId, authorId, content);
    },
    unpinWhiteboard: (groupId, entryId) => {
      partnerGroups.unpinFromWhiteboard(groupId, entryId);
    },
    requestPeerInvocation: async (groupId, requesterId, targetSubagentId, prompt) => {
      await partnerGroups.requestPeerInvocation({
        groupId,
        requesterId,
        targetSubagentId,
        prompt,
      });
    },
  };

  const memoryManagement: TutorMemoryManagementPort = {
    readSlotMarkdown: async (layer, slotOrSurface) => {
      const doc = layer === 'L3'
        ? await learnerMemory.readL3(slotOrSurface as L3MemorySlot)
        : await learnerMemory.readL2(slotOrSurface as MemorySurface);
      return serializeMemoryDocument(doc);
    },
    saveSlotMarkdown: async (layer, slotOrSurface, markdown) => {
      const parsed = parseMemoryDocument(markdown);
      if (layer === 'L3') {
        await learnerMemory.writeL3Manual(slotOrSurface as L3MemorySlot, parsed);
      } else {
        await learnerMemory.writeL2(slotOrSurface as MemorySurface, parsed);
      }
    },
    addPreference: (text) => learnerMemory.writePreference(text),
    searchMemory: (query) => learnerMemory.searchMemory(query),
    startConsolidation: (mode, onProgress) => memoryConsolidator.startRun(mode, {
      onProgress: onProgress ? (ev) => onProgress(ev.stage, ev.progress) : undefined,
    }),
    cancelConsolidation: (runId) => memoryConsolidator.cancelRun(runId),
    undoConsolidation: (runId) => memoryConsolidator.undoRun(runId),
    listRuns: () => memoryConsolidator.listRuns(),
    buildProvenanceGraph: () => memoryConsolidator.buildProvenanceGraph(),
    exportBundle: () => memoryConsolidator.exportMemoryBundle(),
    importBundle: async (bundle, mode) => {
      await memoryConsolidator.importMemoryBundle(bundle, mode);
    },
    deleteTarget: async (target) => {
      await memoryConsolidator.deleteMemoryWithCheckpoint(target);
    },
  };

  const knowledgeManagement: TutorKnowledgeManagementPort = {
    getVaultScope: () => vaultSource?.getScope() ?? { allowWrites: false },
    updateVaultScope: (scope) => {
      if (!vaultSource) return;
      vaultSource.setScope({ ...scope, configDir: options.vaultConfigDir });
      void ragService.syncObsidianVault(vaultSource);
    },
    syncVaultIndex: async () => {
      if (!vaultSource) return { indexed: 0, removed: 0, chunks: 0 };
      const syncStats = await vaultSource.syncAll();
      const chunks = await ragService.syncObsidianVault(vaultSource);
      return { ...syncStats, chunks };
    },
    listKnowledgeBases: () => knowledgeBases.listKnowledgeBases(),
    createKnowledgeBase: (kbOpts) => knowledgeBases.createKnowledgeBase(kbOpts),
    listParserEngines: () => documentParser.listEngines(),
    searchRag: async (ragOpts) => {
      const res = await ragService.query({
        query: ragOpts.query,
        pipeline: ragOpts.pipeline,
        enableQueryRewrite: ragOpts.enableQueryRewrite,
        enableRerank: ragOpts.enableRerank,
      });
      const evidence = res.hits.map(hit => sourceGrounding.registerHit(hit));
      return { evidence, warning: res.warning };
    },
    verifyEvidence: (evidenceId) => sourceGrounding.verifyEvidence(evidenceId),
    verifyEvidenceRef: (ref) => sourceGrounding.verifyEvidence(ref),
    registerSourceEvidence: (ref) => sourceGrounding.registerLesson(ref),
    registerPdfEvidence: (pdfInput) => sourceGrounding.registerPdfEvidence(pdfInput),
  };

  const learningManagement: TutorLearningManagementPort = {
    listTopics: () => learningEngine.pathStore.listTopics(),
    addObjectiveToTopic: (topicId, input) => {
      if (!moduleRegistry.isModuleReady('learning-engine')) {
        return Promise.reject(new Error('Module "learning-engine" is currently disabled.'));
      }
      return learningEngine.addObjectiveToTopic(topicId, input);
    },
    getKpDiagnostics: (topicId, kpId) => learningEngine.getKpDiagnostics(topicId, kpId),
    addNoteFlashcard: (cardInput) => learningEngine.addNoteFlashcard(cardInput),
    listNoteFlashcards: (onlyDue) => learningEngine.listNoteFlashcards(onlyDue),
    createCurriculumDraft: (input) => {
      if (!moduleRegistry.isModuleReady('learning-engine')) {
        return Promise.reject(new Error('Module "learning-engine" is currently disabled.'));
      }
      return learningEngine.createCurriculumDraft(input);
    },
    commitCurriculumDraft: (draftId, expectedDigest) => {
      if (!moduleRegistry.isModuleReady('learning-engine')) {
        return Promise.reject(new Error('Module "learning-engine" is currently disabled.'));
      }
      return learningEngine.commitCurriculumDraft(draftId, expectedDigest);
    },
    getNextObjective: (topicId) => learningEngine.getNextObjective(topicId),
    evaluateTopicMastery: (topicId) => learningEngine.evaluateTopicMastery(topicId),
    setLearnerOverride: (topicId, kpId, enabled) =>
      learningEngine.setLearnerOverride(topicId, kpId, enabled),
    getPendingCard: (topicId) => learningEngine.getPendingCard(topicId),
    runInteractiveTutorStep: async (input) => {
      if (!moduleRegistry.isModuleReady('learning-engine')) {
        throw new Error('Module "learning-engine" is currently disabled.');
      }
      const res = await learningEngine.runInteractiveTutorStep(input);
      return {
        decision: res.decision,
        ...(res.explanationText ? { explanationText: res.explanationText } : {}),
        ...(res.questionCard ? { questionCard: res.questionCard } : {}),
        turnEnded: res.turnEnded,
        ...(res.turnEndReason ? { turnEndReason: res.turnEndReason } : {}),
        ...(res.answerResult
          ? {
            answerFeedback: `${res.answerResult.finalResult}: ${res.answerResult.semantic?.feedback ?? res.answerResult.deterministic.explanation}`,
          }
          : {}),
      };
    },
    generateAndPresentQuestionCard: (input) => {
      if (!moduleRegistry.isModuleReady('learning-engine')) {
        return Promise.reject(new Error('Module "learning-engine" is currently disabled.'));
      }
      return learningEngine.generateAndPresentQuestionCard(input);
    },
    generateSurfaceQuestion: (topicId, kpId, signal, evidence) => moduleRegistry.isModuleReady('learning-engine')
      ? learningEngine.generateAndPresentQuestionCard({ topicId, kpId, signal, detached: true, evidence, sourceText: evidence?.excerpt })
      : Promise.reject(new Error('The learning module is disabled.')),
    generateTemporaryQuestion: (subject, signal) => moduleRegistry.isModuleReady('learning-engine')
      ? learningEngine.generateTemporaryQuestion(subject, signal)
      : Promise.reject(new Error('The learning module is disabled.')),
    gradeTemporaryQuestion: (card, answer, signal) => learningEngine.gradeTemporaryQuestion(card, answer, signal),
    submitSurfaceQuestion: (card, answer, hints, signal, options) =>
      learningEngine.submitSurfaceQuestionAnswer(card, answer, hints, signal, options),
    promoteTemporaryQuestion: (subject, card, answer, hints, signal) => moduleRegistry.isModuleReady('learning-engine')
      ? learningEngine.promoteTemporaryQuestion(subject, card, answer, hints, signal)
      : Promise.reject(new Error('The learning module is disabled.')),
    submitQuestionAnswer: (topicId, interactionId, userAnswer) =>
      learningEngine.submitQuestionAnswer({ topicId, interactionId, userAnswer }),
    repairQuestion: (input) => learningEngine.repairQuestion(input),
    listAdaptiveReviewQueue: (topicId) => learningEngine.listAdaptiveReviewQueue(topicId),
    addTeachingPreference: (topicId, text) => learningEngine.addTeachingPreference(topicId, {
      kind: 'preference',
      text,
      source: 'system_observation',
    }),
    listDuePracticeQuestions: () => learningEngine.practiceBank.getDueQueue(),
    reviewPracticeQuestion: (questionId, rating) =>
      learningEngine.reviewPracticeQuestion(questionId, rating),
    listDueNoteFlashcards: () => learningEngine.listNoteFlashcards(true),
    reviewNoteFlashcard: (cardId, remembered) =>
      learningEngine.reviewNoteFlashcard(cardId, remembered),
    exportFlashcardsAnkiTsv: () => learningEngine.exportFlashcardsAnkiTsv(),
  };

  const surfacesManagement: TutorSurfacesManagementPort = {
    listReadingSessions: () => readingAndBooks.listReadingSessions(),
    upsertReadingSession: (input) => readingAndBooks.upsertReadingSession(input),
    addReadingHighlight: (sessionId, input) => readingAndBooks.addHighlight(sessionId, input),
    explainReadingExcerpt: async (sessionId, excerpt, question) => {
      const res = await readingAndBooks.explainExcerpt(sessionId, excerpt, question);
      return `${res.explanation} (${res.citation})`;
    },
    getReadingAnalytics: () => readingAndBooks.getReadingAnalytics(),
    listBooks: () => readingAndBooks.listBooks(),
    generateBook: (input) => readingAndBooks.generateInteractiveBook(input),
    editBookBlock: (bookId, blockId, content) =>
      readingAndBooks.editBookBlock(bookId, blockId, content),
    bookPageChat: (bookId, pageId, userQuestion) =>
      readingAndBooks.pageChat(bookId, pageId, userQuestion),
    exportBookMarkdown: (bookId) => readingAndBooks.exportBookToMarkdown(bookId),
    listNotebooks: () => notebooksAndFlashcards.listNotebooks(),
    createNotebook: (id, title) => notebooksAndFlashcards.createNotebook(id, title),
    saveNotebookEntry: (notebookId, input) => notebooksAndFlashcards.saveNotebookEntry(notebookId, {
      ...input,
      favorite: false,
      tags: input.tags ?? [],
    }),
    proposeCoWriterEdit: (input) => notebooksAndFlashcards.proposeCoWriterEdit(input),
    applyCoWriterProposal: (proposalId, authorization) =>
      notebooksAndFlashcards.applyCoWriterProposal(proposalId, authorization),
    generateFlashcardsFromSource: (input) => notebooksAndFlashcards.generateFlashcardsFromSource(input),
    generateQuestions: (input) => questionsAndSolve.generateQuestions(input),
    mimicExamWorksheet: (input) => questionsAndSolve.mimicExamWorksheet(input),
    startSolve: (problem) => questionsAndSolve.startSolveSession({ problem }),
    listSolveSessions: () => questionsAndSolve.listSolveSessions(),
    revealNextSolveHint: (sessionId) => questionsAndSolve.revealNextHint(sessionId),
    askSolveFollowup: (sessionId, question) => questionsAndSolve.askSolveFollowup(sessionId, question),
    recordJournalEntry: (title, reflection) => journalAndResearch.recordJournalEntry({
      title,
      activitySummary: 'Logged from Super Tutor Learning Surfaces Hub',
      reflection,
    }),
    listJournalEntries: () => journalAndResearch.listJournalEntries(),
    runDeepResearch: (topic) => journalAndResearch.runDeepResearch({ topic }),
    cancelResearch: (runId) => journalAndResearch.cancelResearch(runId),
    createVisualization: (visualizerId, title, payload) =>
      visualizerAndMedia.createVisualization({ visualizerId, title, payload }),
    testMediaSidecarHealth: (endpointUrl) => visualizerAndMedia.testSidecarHealth(endpointUrl),
  };

  const reloadProfileScopedStores = async (): Promise<void> => {
    await stateStore.load();
    await knowledgeBases.load();
    await learningEngine.load();
    await knowledgeGraph.reload();
    await codingLab.reload();
    await readingAndBooks.load();
    await notebooksAndFlashcards.load();
    await questionsAndSolve.load();
    await journalAndResearch.load();
    await calendarAndTasks.load();
  };

  const platformManagement: TutorPlatformManagementPort = {
    getProjectedCalendar: (anchorIso, view) => calendarAndTasks.getProjectedCalendar(anchorIso, view),
    createCalendarEvent: (input) => {
      if (!moduleRegistry.isModuleReady('productivity-platform')) {
        return Promise.reject(new Error('Module "productivity-platform" is currently disabled.'));
      }
      return calendarAndTasks.upsertEvent({
        title: input.title,
        startIso: input.startIso,
        endIso: input.endIso,
        allDay: input.allDay ?? false,
        recurrence: 'none',
      });
    },
    deleteCalendarEvent: (eventId) => calendarAndTasks.deleteEvent(eventId),
    exportCalendarIcs: () => calendarAndTasks.exportToIcs(),
    importCalendarIcs: (icsText) => calendarAndTasks.importFromIcs(icsText),
    listTasks: () => calendarAndTasks.listTasks(),
    createTask: (title) => {
      if (!moduleRegistry.isModuleReady('productivity-platform')) {
        return Promise.reject(new Error('Module "productivity-platform" is currently disabled.'));
      }
      return calendarAndTasks.createTask({ title });
    },
    transitionTaskStatus: (taskId, toStatus) => calendarAndTasks.transitionTaskStatus(taskId, toStatus),
    generateAiTasksForObjective: (input) => {
      if (!moduleRegistry.isModuleReady('productivity-platform')) {
        return Promise.reject(new Error('Module "productivity-platform" is currently disabled.'));
      }
      return calendarAndTasks.generateAiTasksForObjective(
        input.topicId,
        input.objectiveTitle,
        input.dueDateIso ?? new Date(Date.now() + 86_400_000).toISOString(),
      );
    },
    getAnalyticsSnapshot: () => learningAnalytics.computeSnapshot(),
    getActiveProfile: () => partnersAndProfiles.getActiveProfile(),
    listLearnerProfiles: () => partnersAndProfiles.listLearnerProfiles(),
    createLearnerProfile: (id, displayName) => partnersAndProfiles.createLearnerProfile(id, displayName),
    switchLearnerProfile: async (profileId) => {
      const switched = await partnersAndProfiles.switchLearnerProfile(profileId);
      activeProfileId = switched.id;
      options.onLearnerProfileChanging?.();
      await reloadProfileScopedStores();
      options.onLearnerProfileChanged?.(activeProfileId);
      return switched;
    },
    listPartners: () => partnersAndProfiles.listPartners(),
    upsertPartner: (input) => partnersAndProfiles.upsertPartner(input),
    sendPartnerMessage: (partnerId, userText) => {
      if (!moduleRegistry.isModuleReady('productivity-platform')) {
        return Promise.reject(new Error('Module "productivity-platform" is currently disabled.'));
      }
      return partnersAndProfiles.sendPartnerMessage(partnerId, userText);
    },
    listChannels: () => partnersAndProfiles.listChannels(),
    configureChannel: (config) => partnersAndProfiles.configureChannel(config),
    probeChannelHealth: (channelId) => partnersAndProfiles.probeChannelHealth(channelId),
    listModules: () => platformOperations.listModules(),
    setModuleEnabled: (moduleId, enabled) => platformOperations.setModuleEnabled(moduleId, enabled),
    createBackupSnapshot: () => platformOperations.createBackupSnapshot(),
    previewRestore: (manifest) => platformOperations.previewRestore(manifest),
    applyRestore: async (manifest, auth) => {
      const res = await platformOperations.applyRestore(manifest, auth);
      await partnersAndProfiles.load();
      activeProfileId = partnersAndProfiles.getActiveProfile().id;
      await platformOperations.load();
      await reloadProfileScopedStores();
      return res;
    },
    runDoctor: () => platformOperations.runDoctor({
      vaultWriteEnabled: Boolean(vaultSource?.getScope().allowWrites),
      configuredSidecarCount: partnersAndProfiles.listChannels().filter(c => c.connected).length,
    }),
  };

  const services: TutorRuntimeServices = {
    moduleRegistry,
    capabilityRegistry,
    providerHealthTracker,
    orchestrator,
    defaultCapabilityIds: ['tutor-runtime', 'knowledge-rag', 'mastery-learning'],
    contextCompaction: DEFAULT_CONTEXT_COMPACTION,
    getFallbackProviders: () => options.getFallbackProviders?.() ?? [],
    contextPersistence: {
      getConversationContext: (conversationId) => stateStore.getConversationContext(conversationId),
      saveConversationContext: (conversationId, patch) =>
        stateStore.updateConversationContext(conversationId, patch),
      clearConversationContext: (conversationId) =>
        stateStore.clearConversationContext(conversationId),
    },
    partnerApprovals,
    agentsManagement,
    memoryManagement,
    knowledgeManagement,
    learningManagement,
    surfacesManagement,
    platformManagement,
    knowledgeGraph,
    codingLab,
    consultSubagent: (conversationId, args, signal, turnId) => {
      if (!moduleRegistry.isModuleReady('subagent-delegation')) {
        return Promise.resolve({
          status: 'unavailable' as const,
          subagentId: args.subagentId,
          errorMessage: 'Module "subagent-delegation" is currently disabled.',
        });
      }
      return subagentDelegation.consult({
        parentConversationId: conversationId,
        turnId: turnId ?? 'active-turn',
        subagentId: args.subagentId,
        prompt: args.prompt,
        contextSummary: args.contextSummary,
        signal,
      });
    },
    readMemory: async (args) => {
      if (!moduleRegistry.isModuleReady('memory-l1-l3')) {
        return { content: '' };
      }
      if (args.query) {
        const layers: ('L2' | 'L3')[] = args.layer === 'L2'
          ? ['L2']
          : args.layer === 'L3'
            ? ['L3']
            : ['L3', 'L2'];
        const hits = await learnerMemory.searchMemory(args.query, {
          layers,
          limit: args.limit ?? 20,
        });
        const content = hits.map(h => `[${h.layer}/${h.slotOrSurface}] (${h.entryId}) ${h.text}`).join('\n');
        return {
          content,
          hits: hits.map(h => ({
            layer: h.layer,
            slotOrSurface: h.slotOrSurface,
            entryId: h.entryId,
            text: h.text,
            refs: h.refs,
          })),
        };
      }
      if (args.slot) {
        if ((L3_MEMORY_SLOTS as readonly string[]).includes(args.slot)) {
          const doc = await learnerMemory.readL3(args.slot as L3MemorySlot);
          return { content: serializeMemoryDocument(doc) };
        }
        if ((MEMORY_SURFACES as readonly string[]).includes(args.slot)) {
          const doc = await learnerMemory.readL2(args.slot as MemorySurface);
          return { content: serializeMemoryDocument(doc) };
        }
      }
      const content = await learnerMemory.readL3Concat();
      return { content };
    },
    writeMemory: async (args) => {
      if (!moduleRegistry.isModuleReady('memory-l1-l3')) {
        return { status: 'rejected', message: 'Module "memory-l1-l3" is currently disabled.' };
      }
      return learnerMemory.writePreference(args.text, { section: args.section });
    },
    readSource: async (conversationId, args) => {
      const id = args.sourceId.trim();
      if (id.startsWith('history:')) {
        const ctx = stateStore.getConversationContext(conversationId);
        const found = ctx?.foldedHistorySources?.find(s => s.sourceId === id);
        if (!found) {
          return { found: false, sourceId: id, errorMessage: `History source "${id}" not found.` };
        }
        return {
          found: true,
          sourceId: id,
          kind: 'history',
          title: `Folded conversation exchange (${found.sourceId})`,
          content: found.content,
        };
      }
      const anchorId = id.startsWith('memory:') ? id.slice('memory:'.length) : id;
      if (anchorId.startsWith('m_')) {
        const resolved = await learnerMemory.resolveAnchor(anchorId);
        if (!resolved) {
          return { found: false, sourceId: id, errorMessage: `Memory anchor "${anchorId}" not found.` };
        }
        return {
          found: true,
          sourceId: id,
          kind: 'memory',
          title: `${resolved.layer}/${resolved.slotOrSurface} — ${resolved.entry.section}`,
          content: resolved.entry.text,
          refs: resolved.entry.refs,
        };
      }
      if (id.startsWith('src:')) {
        const ref = sourceGrounding.getEvidence(id);
        if (!ref) {
          return { found: false, sourceId: id, errorMessage: `Evidence "${id}" not found.` };
        }
        const verification = await sourceGrounding.verifyEvidence(ref);
        return {
          found: verification.status !== 'deleted',
          sourceId: id,
          kind: ref.kbId === 'obsidian-vault' ? 'vault' : 'kb',
          title: `${ref.obsidianLinkText} [${verification.status}]`,
          content: ref.excerpt,
          refs: [ref.obsidianLinkText],
          ...(verification.status === 'deleted' ? { errorMessage: verification.reason } : {}),
        };
      }
      if (id.startsWith('vault:') && vaultSource) {
        const notePath = id.slice('vault:'.length).trim();
        const note = await vaultSource.readNote(notePath);
        if (!note) {
          return { found: false, sourceId: id, errorMessage: `Vault note "${notePath}" not found or out of scope.` };
        }
        return {
          found: true,
          sourceId: id,
          kind: 'vault',
          title: note.path,
          content: note.body,
          refs: note.tags,
        };
      }
      return { found: false, sourceId: id, errorMessage: `Unsupported or unknown source "${id}".` };
    },
    searchKnowledge: async (args, signal) => {
      if (!moduleRegistry.isModuleReady('hybrid-rag')) {
        return { hits: [], warning: 'Module "hybrid-rag" is currently disabled.' };
      }
      const res = await ragService.query({
        query: args.query,
        pipeline: args.pipeline as Parameters<typeof ragService.query>[0]['pipeline'],
        topK: args.topK ?? 6,
        signal,
      });
      const hits = res.hits.map(hit => {
        const ref = sourceGrounding.registerHit(hit);
        return {
          evidenceId: ref.evidenceId,
          sourcePath: ref.sourcePath,
          obsidianLinkText: ref.obsidianLinkText,
          excerpt: ref.excerpt,
        };
      });
      return { hits, ...(res.warning ? { warning: res.warning } : {}) };
    },
    recordChatTurnTrace: async (conversationId, promptSummary) => {
      await memoryTraces.appendTrace({
        surface: 'chat',
        kind: 'chat:query',
        entityId: conversationId,
        summary: promptSummary,
      });
    },
  };

  return {
    stateStore,
    memoryTraces,
    learnerMemory,
    memoryConsolidator,
    vaultSource,
    documentParser,
    knowledgeBases,
    ragService,
    sourceGrounding,
    learningEngine,
    knowledgeGraph,
    codingLab,
    readingAndBooks,
    notebooksAndFlashcards,
    questionsAndSolve,
    journalAndResearch,
    visualizerAndMedia,
    calendarAndTasks,
    learningAnalytics,
    partnersAndProfiles,
    platformOperations,
    moduleRegistry,
    capabilityRegistry,
    providerHealthTracker,
    orchestrator,
    subagentDelegation,
    partnerGroups,
    services,
    dispose: () => {
      for (const group of partnerGroups.listGroups()) {
        partnerGroups.cancelGroup(group.id);
      }
    },
  };
}
