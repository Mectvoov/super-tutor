import { describe, expect, it, vi } from 'vitest';

import type { SubagentExecutionPort } from '@/app/agents/SubagentDelegationService';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import { invokeSessionTool } from '@/core/session-tools/invokeSessionTool';
import { TOOL_CLAUDIAN_CONSULT_SUBAGENT } from '@/core/tools/toolNames';

function createMemoryVaultAdapter() {
  const files = new Map<string, string>();
  return {
    exists: async (path: string) => files.has(path),
    read: async (path: string) => {
      const value = files.get(path);
      if (value === undefined) throw new Error(`Missing file: ${path}`);
      return value;
    },
    write: async (path: string, content: string) => {
      files.set(path, content);
    },
  };
}

describe('TutorRuntimeComposition production integration & restart recovery', () => {
  it('persists and restores subagent sessions, partner approvals, watermarks, and snapshots across restarts', async () => {
    const vaultAdapter = createMemoryVaultAdapter();
    let runCount = 0;
    const subagentPort: SubagentExecutionPort = {
      runSubagentTurn: vi.fn(async ({ subagent, prompt, existingSessionId }) => {
        await new Promise((r) => setTimeout(r, 5));
        return {
          sessionId: existingSessionId ?? `${subagent.id}-persisted-${++runCount}`,
          text: `Reply(${subagent.id}): ${prompt}`,
        };
      }),
    };
    const fakeProviderHost = { workingDirectory: '/vault' } as unknown as ProviderHost;

    // 1. First runtime boot
    const runtime1 = await createTutorRuntimeComposition({
      storage: { getAdapter: () => vaultAdapter as never },
      providerHost: fakeProviderHost,
      subagentPort,
    });

    runtime1.subagentDelegation.registerSubagent({
      id: 'researcher',
      name: 'Researcher',
      providerId: 'claude',
      modelId: 'claude-sonnet',
      maxConsultsPerTurn: 2,
    });

    // Concurrent budget check: 3 concurrent consults with budget=2 -> 2 succeed, 1 budget_exceeded.
    const [c1, c2, c3] = await Promise.all([
      runtime1.subagentDelegation.consult({
        parentConversationId: 'conv-1',
        turnId: 'turn-concurrent',
        subagentId: 'researcher',
        prompt: 'Task 1',
      }),
      runtime1.subagentDelegation.consult({
        parentConversationId: 'conv-1',
        turnId: 'turn-concurrent',
        subagentId: 'researcher',
        prompt: 'Task 2',
      }),
      runtime1.subagentDelegation.consult({
        parentConversationId: 'conv-1',
        turnId: 'turn-concurrent',
        subagentId: 'researcher',
        prompt: 'Task 3',
      }),
    ]);
    const statuses = [c1.status, c2.status, c3.status].sort();
    expect(statuses).toEqual(['budget_exceeded', 'completed', 'completed']);

    // Recursion loop guard
    const recursive = await runtime1.subagentDelegation.consult({
      parentConversationId: 'conv-1',
      turnId: 'turn-rec',
      subagentId: 'researcher',
      prompt: 'Loop back',
      delegationChain: ['researcher'],
    });
    expect(recursive.status).toBe('error');
    expect(recursive.errorMessage).toContain('Recursive subagent delegation blocked');

    // Session tool dispatch via invokeSessionTool
    const toolResult = await invokeSessionTool(
      TOOL_CLAUDIAN_CONSULT_SUBAGENT,
      { subagentId: 'researcher', prompt: 'Via session tool' },
      {
        port: {
          list: vi.fn(),
          send: vi.fn(),
          read: vi.fn(),
          consultSubagent: (args, signal) =>
            runtime1.services.consultSubagent('conv-1', args, signal),
        },
        toolPolicy: { kind: 'provider-default' },
        signal: new AbortController().signal,
      },
    );
    expect(toolResult.isError).toBe(false);
    expect(toolResult.text).toContain('Via session tool');

    // Partner Group creation, whiteboard, pending approval, and context persistence
    runtime1.partnerGroups.createGroup({
      id: 'group-1',
      name: 'Study Group',
      requirePeerApproval: true,
      members: [{ subagentId: 'researcher', role: 'analyst' }],
    });
    runtime1.partnerGroups.pinToWhiteboard('group-1', 'user', 'Exam is Friday');
    const pending = await runtime1.partnerGroups.requestPeerInvocation({
      groupId: 'group-1',
      requesterId: 'tutor',
      targetSubagentId: 'researcher',
      prompt: 'Generate drill',
    });
    await runtime1.services.contextPersistence.saveConversationContext('conv-1', {
      compactionWatermark: {
        compressedSummary: 'Earlier chapters summary',
        summaryUpToMessageId: 'msg-10',
      },
      emittedSnapshots: { tutor_session: 'provider=claude' },
    });

    // Wait for async persistence writes to settle
    await new Promise((r) => setTimeout(r, 15));
    runtime1.dispose();

    // 2. Simulated Obsidian restart with a brand new composition over the same storage
    const callsBeforeRestart = vi.mocked(subagentPort.runSubagentTurn).mock.calls.length;
    const runtime2 = await createTutorRuntimeComposition({
      storage: { getAdapter: () => vaultAdapter as never },
      providerHost: fakeProviderHost,
      subagentPort,
    });

    expect(runtime2.subagentDelegation.getSubagent('researcher')?.name).toBe('Researcher');
    expect(runtime2.subagentDelegation.getBoundSessionId('conv-1', 'researcher')).toBeDefined();
    expect(runtime2.services.contextPersistence.getConversationContext('conv-1')).toMatchObject({
      compactionWatermark: { summaryUpToMessageId: 'msg-10' },
      emittedSnapshots: { tutor_session: 'provider=claude' },
    });
    expect(runtime2.services.partnerApprovals.listPendingApprovals()).toHaveLength(1);

    // Concurrent duplicate approvals MUST execute the peer invocation exactly once.
    await Promise.all([
      runtime2.services.partnerApprovals.approveInvocation(pending.id),
      runtime2.services.partnerApprovals.approveInvocation(pending.id),
    ]);
    expect(vi.mocked(subagentPort.runSubagentTurn).mock.calls.length).toBe(callsBeforeRestart + 1);
    expect(runtime2.services.partnerApprovals.listPendingApprovals()).toHaveLength(0);

    runtime2.dispose();
  });
});
