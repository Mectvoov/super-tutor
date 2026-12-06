import { testClock } from '@test/helpers/testClock';
import { describe, expect, it, vi } from 'vitest';

import { PartnerGroupService } from '@/app/agents/PartnerGroupService';
import {
  SubagentDelegationService,
  type SubagentExecutionPort,
} from '@/app/agents/SubagentDelegationService';
import { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';

describe('SubagentDelegationService & PartnerGroupService integration', () => {
  it('persists subagent sessions across turns, enforces consult budgets, and coordinates approval-gated partner groups', async () => {
    const clock = testClock();
    const health = new ProviderHealthTracker({ now: () => clock().getTime() });
    let sessionSeq = 0;

    const port: SubagentExecutionPort = {
      runSubagentTurn: vi.fn(async ({ subagent, prompt, existingSessionId, contextSummary }) => ({
        sessionId: existingSessionId ?? `${subagent.id}-session-${++sessionSeq}`,
        text: `[${subagent.name}] ${prompt}${contextSummary ? ` | ${contextSummary}` : ''}`,
      })),
    };

    const delegation = new SubagentDelegationService(port, health);
    delegation.registerSubagent({
      id: 'researcher',
      name: 'Researcher',
      providerId: 'claude',
      modelId: 'claude-sonnet',
      maxConsultsPerTurn: 2,
    });
    delegation.registerSubagent({
      id: 'critic',
      name: 'Critic',
      providerId: 'codex',
      modelId: 'gpt-5',
    });

    const first = await delegation.consult({
      parentConversationId: 'conv-1',
      turnId: 'turn-1',
      subagentId: 'researcher',
      prompt: 'Check syllabus',
    });
    expect(first.status).toBe('completed');
    expect(first.sessionId).toBe('researcher-session-1');
    expect(first.consultsRemaining).toBe(1);

    const second = await delegation.consult({
      parentConversationId: 'conv-1',
      turnId: 'turn-1',
      subagentId: 'researcher',
      prompt: 'Check past papers',
    });
    expect(second.status).toBe('completed');
    expect(second.sessionId).toBe('researcher-session-1');
    expect(second.consultsRemaining).toBe(0);

    const third = await delegation.consult({
      parentConversationId: 'conv-1',
      turnId: 'turn-1',
      subagentId: 'researcher',
      prompt: 'One too many',
    });
    expect(third.status).toBe('budget_exceeded');

    const groups = new PartnerGroupService(delegation, () => clock().getTime());
    groups.createGroup({
      id: 'study-squad',
      name: 'CET-6 Study Squad',
      requirePeerApproval: true,
      members: [
        { subagentId: 'researcher', role: 'retriever' },
        { subagentId: 'critic', role: 'reviewer' },
      ],
    });
    const pinned = groups.pinToWhiteboard('study-squad', 'user', 'Focus on listening section');
    expect(groups.getGroup('study-squad')?.whiteboard).toHaveLength(1);

    const pending = await groups.requestPeerInvocation({
      groupId: 'study-squad',
      requesterId: 'researcher',
      targetSubagentId: 'critic',
      prompt: 'Audit draft drill',
    });
    expect(pending.state.status).toBe('pending_approval');
    expect(groups.listPendingInvocations('study-squad')).toHaveLength(1);

    const approved = await groups.approvePeerInvocation(pending.id);
    expect(approved.state.status).toBe('approved');
    expect(approved.state).toMatchObject({
      status: 'approved',
      result: {
        status: 'completed',
        text: expect.stringContaining('Focus on listening section'),
      },
    });

    expect(groups.unpinFromWhiteboard('study-squad', pinned.id)).toBe(true);
    expect(groups.getGroup('study-squad')?.whiteboard).toHaveLength(0);
  });

  it('propagates group cancellation to in-flight peer delegations', async () => {
    let seenAborted = false;
    const port: SubagentExecutionPort = {
      runSubagentTurn: ({ signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () => {
            seenAborted = true;
            resolve({ sessionId: 'aborted', text: '' });
          });
        }),
    };

    const delegation = new SubagentDelegationService(port);
    delegation.registerSubagent({
      id: 'critic',
      name: 'Critic',
      providerId: 'codex',
      modelId: 'gpt-5',
    });

    const groups = new PartnerGroupService(delegation);
    groups.createGroup({
      id: 'live-room',
      name: 'Live Room',
      requirePeerApproval: false,
      members: [{ subagentId: 'critic', role: 'reviewer' }],
    });

    const runPromise = groups.requestPeerInvocation({
      groupId: 'live-room',
      requesterId: 'user',
      targetSubagentId: 'critic',
      prompt: 'Long review',
    });
    groups.cancelGroup('live-room');
    const settled = await runPromise;

    expect(seenAborted).toBe(true);
    expect(settled.state).toMatchObject({
      status: 'approved',
      result: { status: 'cancelled' },
    });
  });
});
