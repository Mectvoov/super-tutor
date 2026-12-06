import {
  beginExecution,
  createHarness,
  createSubmission,
} from '@test/helpers/ChatExecutionHarness';
import { testClock, testDate } from '@test/helpers/testClock';
import { describe, expect, it } from 'vitest';

import { CapabilityRegistry } from '@/core/capabilities/CapabilityRegistry';
import { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import type { ChatMessage } from '@/core/types';
import { ChatExecutionPreHandoffError } from '@/features/chat/execution/ChatExecutionCoordinator';

describe('ChatExecutionCoordinator Phase 2 runtime integration', () => {
  it('splits streaming <think> blocks into thinking_delta and text_delta without breaking turn completion', async () => {
    const harness = createHarness();
    const { run, resultPromise } = await beginExecution(harness);

    run.emit({ type: 'turn_started', accepted: true, nativeUserMessageId: 'u-1' });
    run.emit({ type: 'text_delta', text: '<th' });
    run.emit({ type: 'text_delta', text: 'ink>chain of thought</th' });
    run.emit({ type: 'text_delta', text: 'ink>Visible reply' });
    run.complete();

    const result = await resultPromise;
    expect(result.status).toBe('completed');

    const thinkingText = harness.requestedEvents
      .filter((e) => e.type === 'thinking_delta')
      .map((e) => e.text)
      .join('');
    const contentText = harness.requestedEvents
      .filter((e) => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');

    expect(thinkingText).toBe('chain of thought');
    expect(contentText).toBe('Visible reply');
  });

  it('wires ModuleRegistry, CapabilityRegistry preLoop/snapshots, and ContextCompactor into real execution requests', async () => {
    const modules = new ModuleRegistry();
    modules.register({
      id: 'tutor-core',
      name: 'Tutor Core',
      description: 'Core tutor capability',
      capabilities: ['mastery_tutor'],
    });

    const capabilities = new CapabilityRegistry();
    capabilities.register({
      id: 'mastery_tutor',
      preLoop: () => ({ objective: 'Eigenvalues' }),
      systemBlock: () => 'Follow mastery tutoring protocol.',
      runtimeSnapshot: (ctx) => ({
        name: 'mastery_status',
        content: `Objective: ${String(ctx.metadata.objective)}`,
      }),
    });

    const harness = createHarness({
      moduleRegistry: modules,
      capabilityRegistry: capabilities,
      contextCompaction: {
        maxHistoryChars: 260,
        minRecentMessages: 2,
      },
    });

    const longHistory: ChatMessage[] = [
      { id: 'h1', role: 'user', content: 'Earlier note ' + 'x'.repeat(260), timestamp: testDate({ seconds: 1 }).getTime() },
      { id: 'h2', role: 'assistant', content: 'Earlier answer ' + 'y'.repeat(260), timestamp: testDate({ seconds: 2 }).getTime() },
      { id: 'h3', role: 'user', content: 'Recent question', timestamp: testDate({ seconds: 3 }).getTime() },
      { id: 'h4', role: 'assistant', content: 'Recent answer', timestamp: testDate({ seconds: 4 }).getTime() },
    ];

    const firstSub = createSubmission({
      submissionId: 'sub-1',
      canonicalText: 'Quiz me now',
      conversationHistory: longHistory,
      activeCapabilityIds: ['mastery_tutor'],
    });
    const { session, run: run1, resultPromise: res1Promise } = await beginExecution(harness, firstSub);
    run1.emit({ type: 'turn_started', accepted: true });
    run1.emit({ type: 'text_delta', text: 'Question 1' });
    run1.complete();
    const res1 = await res1Promise;

    expect(res1.status).toBe('completed');
    expect(res1.foldedHistorySources?.map((s) => s.sourceId)).toEqual(['history:h1', 'history:h2']);

    const req1 = session.requests[0]!;
    expect(req1.configuration.systemInstructions?.instructions).toContain(
      'Follow mastery tutoring protocol.',
    );
    expect(req1.conversationHistory?.map((m) => m.id)).toEqual(['h3', 'h4']);
    const req1Text = req1.input[0]?.type === 'text' ? req1.input[0].text : '';
    expect(req1Text).toContain('[Runtime context: mastery_status]');
    expect(req1Text).toContain('Compacted 2 earlier message(s)');

    // Turn 2 with unchanged snapshot should NOT re-emit the identical runtime snapshot block.
    const started2 = session.waitForRun(1);
    const res2Promise = harness.coordinator.execute(
      createSubmission({
        submissionId: 'sub-2',
        canonicalText: 'Follow up',
        activeCapabilityIds: ['mastery_tutor'],
      }),
    );
    const run2 = await started2;
    run2.emit({ type: 'turn_started', accepted: true });
    run2.complete();
    await res2Promise;

    const req2Text = session.requests[1]?.input[0]?.type === 'text' ? session.requests[1].input[0].text : '';
    expect(req2Text).not.toContain('[Runtime context: mastery_status]');
  });

  it('tracks provider health, blocks cooling-down providers pre-handoff, and enforces no-splice failover', async () => {
    const clock = testClock();
    const health = new ProviderHealthTracker({ now: () => clock().getTime() });
    const harness = createHarness({ providerHealthTracker: health });

    const baseSub = createSubmission({ submissionId: 'sub-health-1' });
    const modelId = baseSub.configuration.model ?? 'default';

    // Error AFTER partial text output -> failoverEligible MUST be false, and provider enters cooldown.
    const { run, resultPromise } = await beginExecution(harness, baseSub);
    run.emit({ type: 'turn_started', accepted: true });
    run.emit({ type: 'text_delta', text: 'Partial answer...' });
    run.emit({
      type: 'execution_error',
      category: 'transport',
      message: 'socket dropped',
      recoverable: true,
    });
    const failed = await resultPromise;

    expect(failed.status).toBe('error');
    expect(failed.failoverEligible).toBe(false);
    expect(health.isAvailable({ providerId: 'claude', modelId })).toBe(false);

    // Next attempt during cooldown is rejected pre-handoff.
    await expect(
      harness.coordinator.execute(createSubmission({ submissionId: 'sub-during-cooldown' })),
    ).rejects.toThrow(ChatExecutionPreHandoffError);

    // After cooldown expires, provider recovers and can run again.
    clock.advance({ seconds: 61 });
    expect(health.isAvailable({ providerId: 'claude', modelId })).toBe(true);
  });
});
