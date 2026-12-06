import { PartnerGroupService } from '@/app/agents/PartnerGroupService';
import {
  SubagentDelegationService,
  type SubagentExecutionInput,
  type SubagentExecutionOutput,
  type SubagentExecutionPort,
} from '@/app/agents/SubagentDelegationService';
import { LearnerMemoryStore } from '@/app/memory/LearnerMemoryStore';
import { MemoryConsolidator } from '@/app/memory/MemoryConsolidator';
import { MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import { TutorRuntimeStateStore } from '@/app/storage/TutorRuntimeStateStore';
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
  TutorMemoryManagementPort,
  TutorRuntimeServices,
} from '@/features/chat/ChatFeatureHost';
import type { FallbackProviderCandidate } from '@/features/chat/execution/turnFailover';

export interface TutorRuntimeComposition {
  readonly stateStore: TutorRuntimeStateStore;
  readonly memoryTraces: MemoryTraceStore;
  readonly learnerMemory: LearnerMemoryStore;
  readonly memoryConsolidator: MemoryConsolidator;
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
    tools: ['claudian_read_memory', 'claudian_write_memory', 'claudian_read_source'],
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

export async function createTutorRuntimeComposition(options: {
  readonly storage: Pick<SharedAppStorage, 'getAdapter'>;
  readonly providerHost: ProviderHost;
  readonly subagentPort?: SubagentExecutionPort;
  readonly getFallbackProviders?: () => readonly FallbackProviderCandidate[];
}): Promise<TutorRuntimeComposition> {
  const stateStore = new TutorRuntimeStateStore(options.storage.getAdapter());
  const persisted = await stateStore.load();
  const memoryTraces = new MemoryTraceStore(options.storage.getAdapter());
  const learnerMemory = new LearnerMemoryStore(options.storage.getAdapter(), memoryTraces);
  const memoryConsolidator = new MemoryConsolidator(
    options.storage.getAdapter(),
    memoryTraces,
    learnerMemory,
  );

  const moduleRegistry = createDefaultModuleRegistry();
  const capabilityRegistry = createDefaultCapabilityRegistry();
  const providerHealthTracker = new ProviderHealthTracker();
  const orchestrator = new MultiAgentOrchestrator();

  const subagentPort = options.subagentPort ?? createProviderSubagentExecutionPort(options.providerHost);
  const subagentDelegation = new SubagentDelegationService(subagentPort, providerHealthTracker, {
    onStateChanged: (snapshot) => stateStore.saveSubagentState(snapshot),
  });
  subagentDelegation.hydrateState(persisted.subagents);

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

  const services: TutorRuntimeServices = {
    moduleRegistry,
    capabilityRegistry,
    providerHealthTracker,
    orchestrator,
    defaultCapabilityIds: ['tutor-runtime'],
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
    consultSubagent: (conversationId, args, signal, turnId) =>
      subagentDelegation.consult({
        parentConversationId: conversationId,
        turnId: turnId ?? 'active-turn',
        subagentId: args.subagentId,
        prompt: args.prompt,
        contextSummary: args.contextSummary,
        signal,
      }),
    readMemory: async (args) => {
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
    writeMemory: async (args) => learnerMemory.writePreference(args.text, { section: args.section }),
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
      return { found: false, sourceId: id, errorMessage: `Unsupported or unknown source "${id}".` };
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
