import { describe, expect, it, vi } from 'vitest';

import type { SubagentExecutionPort } from '@/app/agents/SubagentDelegationService';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import { invokeSessionTool } from '@/core/session-tools/invokeSessionTool';
import {
  TOOL_CLAUDIAN_CONSULT_SUBAGENT,
  TOOL_CLAUDIAN_LIST_DESTINATIONS,
  TOOL_CLAUDIAN_SEND_MESSAGE,
} from '@/core/tools/toolNames';
import {
  getOpenAICompatSettings,
  openaiCompatProviderRegistration,
  updateOpenAICompatSettings,
} from '@/providers/openai-compat/registration';

function createMemoryAdapter() {
  const files = new Map<string, string>();
  return {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => {
      const value = files.get(p);
      if (value === undefined) throw new Error(`Missing ${p}`);
      return value;
    },
    write: async (p: string, content: string) => {
      files.set(p, content);
    },
  };
}

describe('Phase 2.4 functional closure verification', () => {
  it('authorizes claudian_consult_subagent under passive policy while denying unrelated session tools and enforcing real parent turnId budgets', async () => {
    const adapter = createMemoryAdapter();
    const subagentPort: SubagentExecutionPort = {
      runSubagentTurn: vi.fn(async ({ subagent, prompt }) => ({
        sessionId: `${subagent.id}-s1`,
        text: `Answer from ${subagent.id}: ${prompt}`,
      })),
    };
    const fakeHost = { workingDirectory: '/vault' } as unknown as ProviderHost;
    let fallbackSetting = [{ providerId: 'codex', model: 'gpt-5' }];

    const runtime = await createTutorRuntimeComposition({
      storage: { getAdapter: () => adapter as never },
      providerHost: fakeHost,
      subagentPort,
      getFallbackProviders: () => fallbackSetting,
    });

    runtime.subagentDelegation.registerSubagent({
      id: 'math-helper',
      name: 'Math Helper',
      providerId: 'claude',
      modelId: 'claude-sonnet',
      maxConsultsPerTurn: 2,
    });

    const port = {
      list: vi.fn(),
      send: vi.fn(),
      read: vi.fn(),
      consultSubagent: (
        args: { readonly subagentId: string; readonly prompt: string; readonly contextSummary?: string },
        signal: AbortSignal,
        turnId?: string,
      ) => runtime.services.consultSubagent('conv-main', args, signal, turnId),
    };
    const signal = new AbortController().signal;

    // Unrelated session tools remain strictly denied under passive policy.
    const listDenied = await invokeSessionTool(TOOL_CLAUDIAN_LIST_DESTINATIONS, {}, {
      port,
      toolPolicy: { kind: 'passive' },
      signal,
      turnId: 'parent-turn-1',
    });
    expect(listDenied.isError).toBe(true);
    expect(listDenied.text).toContain('only available');

    const sendDenied = await invokeSessionTool(
      TOOL_CLAUDIAN_SEND_MESSAGE,
      { text: 'hi' },
      { port, toolPolicy: { kind: 'passive' }, signal, turnId: 'parent-turn-1' },
    );
    expect(sendDenied.isError).toBe(true);

    // claudian_consult_subagent IS authorized under passive policy, and enforces real parent turnId budget (max=2).
    const first = await invokeSessionTool(
      TOOL_CLAUDIAN_CONSULT_SUBAGENT,
      { subagentId: 'math-helper', prompt: 'Step 1' },
      { port, toolPolicy: { kind: 'passive' }, signal, turnId: 'parent-turn-1' },
    );
    expect(first.isError).toBe(false);

    const second = await invokeSessionTool(
      TOOL_CLAUDIAN_CONSULT_SUBAGENT,
      { subagentId: 'math-helper', prompt: 'Step 2' },
      { port, toolPolicy: { kind: 'passive' }, signal, turnId: 'parent-turn-1' },
    );
    expect(second.isError).toBe(false);

    const thirdSameTurn = await invokeSessionTool(
      TOOL_CLAUDIAN_CONSULT_SUBAGENT,
      { subagentId: 'math-helper', prompt: 'Step 3 exceeds budget' },
      { port, toolPolicy: { kind: 'passive' }, signal, turnId: 'parent-turn-1' },
    );
    expect(thirdSameTurn.isError).toBe(true);
    expect(thirdSameTurn.text).toContain('budget_exceeded');

    // A new parent turn gets a fresh consultation budget.
    const nextTurn = await invokeSessionTool(
      TOOL_CLAUDIAN_CONSULT_SUBAGENT,
      { subagentId: 'math-helper', prompt: 'Fresh turn' },
      { port, toolPolicy: { kind: 'passive' }, signal, turnId: 'parent-turn-2' },
    );
    expect(nextTurn.isError).toBe(false);

    // Live fallback providers reflect committed settings updates.
    expect(runtime.services.getFallbackProviders?.()).toEqual([{ providerId: 'codex', model: 'gpt-5' }]);
    fallbackSetting = [{ providerId: 'openai-compat', model: 'deepseek-r1' }];
    expect(runtime.services.getFallbackProviders?.()).toEqual([
      { providerId: 'openai-compat', model: 'deepseek-r1' },
    ]);

    runtime.dispose();
  });

  it('exercises TutorAgentsManagementPort end-to-end (subagents, orchestrated pipeline, partner groups, whiteboard, approvals)', async () => {
    const adapter = createMemoryAdapter();
    const subagentPort: SubagentExecutionPort = {
      runSubagentTurn: vi.fn(async ({ subagent, prompt, contextSummary }) => ({
        sessionId: `${subagent.id}-sess`,
        text: `[${subagent.id}] ${prompt}${contextSummary ? ' +ctx' : ''}`,
      })),
    };
    const runtime = await createTutorRuntimeComposition({
      storage: { getAdapter: () => adapter as never },
      providerHost: { workingDirectory: '/vault' } as unknown as ProviderHost,
      subagentPort,
    });
    const mgmt = runtime.services.agentsManagement!;

    mgmt.registerSubagent({ id: 'planner', name: 'Planner', providerId: 'claude', modelId: 'sonnet' });
    mgmt.registerSubagent({ id: 'reviewer', name: 'Reviewer', providerId: 'codex', modelId: 'gpt-5' });

    const delegated = await mgmt.runDelegatedTask('planner', 'Draft outline');
    expect(delegated.status).toBe('completed');
    expect(delegated.text).toContain('Draft outline');

    const pipelineOutputs = await mgmt.runOrchestratedPipeline('Study linear algebra', ['planner', 'reviewer']);
    expect(pipelineOutputs.planner).toContain('[planner] Study linear algebra');
    expect(pipelineOutputs.reviewer).toContain('+ctx');

    mgmt.createPartnerGroup({
      id: 'la-group',
      name: 'Linear Algebra Group',
      memberSubagentIds: ['planner', 'reviewer'],
      requirePeerApproval: true,
    });
    mgmt.pinWhiteboard('la-group', 'user', 'Cover eigenvalues');
    await mgmt.requestPeerInvocation('la-group', 'planner', 'reviewer', 'Review notes');
    const pending = mgmt.listPendingApprovals();
    expect(pending).toHaveLength(1);
    await mgmt.approveInvocation(pending[0].invocationId);
    expect(mgmt.listPendingApprovals()).toHaveLength(0);

    runtime.dispose();
  });

  it('registers openai-compat provider cleanly with custom endpoints, models, reasoning, and multi-key settings', () => {
    const settings: Record<string, unknown> = { providerConfigs: {} };
    updateOpenAICompatSettings(settings, {
      enabled: true,
      baseUrl: 'https://api.deepseek.com/v1',
      apiKeys: ['key-1', 'key-2'],
      models: ['deepseek-reasoner', 'deepseek-chat'],
      defaultModel: 'deepseek-reasoner',
      reasoningStyle: 'thinking-object',
    });

    expect(openaiCompatProviderRegistration.isEnabled(settings)).toBe(true);
    expect(openaiCompatProviderRegistration.modelPolicy.getModelOptions(settings)).toEqual([
      { value: 'deepseek-reasoner', label: 'deepseek-reasoner' },
      { value: 'deepseek-chat', label: 'deepseek-chat' },
    ]);
    expect(openaiCompatProviderRegistration.modelPolicy.supportsReasoningEffort('deepseek-reasoner', settings)).toBe(true);

    const parsed = getOpenAICompatSettings(settings);
    expect(parsed.apiKeys).toEqual(['key-1', 'key-2']);
    expect(parsed.baseUrl).toBe('https://api.deepseek.com/v1');
  });
});
