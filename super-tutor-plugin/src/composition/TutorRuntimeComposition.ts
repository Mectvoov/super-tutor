import { PartnerGroupService } from '@/app/agents/PartnerGroupService';
import {
  SubagentDelegationService,
  type SubagentExecutionInput,
  type SubagentExecutionOutput,
  type SubagentExecutionPort,
} from '@/app/agents/SubagentDelegationService';
import { TutorRuntimeStateStore } from '@/app/storage/TutorRuntimeStateStore';
import { MultiAgentOrchestrator } from '@/core/agents/MultiAgentOrchestrator';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { CapabilityRegistry } from '@/core/capabilities/CapabilityRegistry';
import type { ProviderInteractionPort } from '@/core/execution';
import { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import { ProviderRegistry } from '@/core/providers/ProviderRegistry';
import type {
  PartnerGroupApprovalItem,
  TutorRuntimeServices,
} from '@/features/chat/ChatFeatureHost';

export interface TutorRuntimeComposition {
  readonly stateStore: TutorRuntimeStateStore;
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
}): Promise<TutorRuntimeComposition> {
  const stateStore = new TutorRuntimeStateStore(options.storage.getAdapter());
  const persisted = await stateStore.load();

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

  let consultSeq = 0;

  const services: TutorRuntimeServices = {
    moduleRegistry,
    capabilityRegistry,
    providerHealthTracker,
    orchestrator,
    defaultCapabilityIds: ['tutor-runtime'],
    contextCompaction: DEFAULT_CONTEXT_COMPACTION,
    contextPersistence: {
      getConversationContext: (conversationId) => stateStore.getConversationContext(conversationId),
      saveConversationContext: (conversationId, patch) =>
        stateStore.updateConversationContext(conversationId, patch),
      clearConversationContext: (conversationId) =>
        stateStore.clearConversationContext(conversationId),
    },
    partnerApprovals: {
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
    },
    consultSubagent: (conversationId, args, signal) =>
      subagentDelegation.consult({
        parentConversationId: conversationId,
        turnId: `tool-${++consultSeq}`,
        subagentId: args.subagentId,
        prompt: args.prompt,
        contextSummary: args.contextSummary,
        signal,
      }),
  };

  return {
    stateStore,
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
