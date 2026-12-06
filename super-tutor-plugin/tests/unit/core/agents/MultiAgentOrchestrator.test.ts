import { describe, expect, it, vi } from 'vitest';

import {
  type AgentStepAction,
  MultiAgentOrchestrator,
} from '@/core/agents/MultiAgentOrchestrator';

describe('MultiAgentOrchestrator', () => {
  it('runs a THINK -> TOOL -> FINISH loop and strips private tool args', async () => {
    const orchestrator = new MultiAgentOrchestrator();
    const executeTool = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
      echoed: args,
    }));

    const steps: AgentStepAction[] = [
      { label: 'THINK', thought: 'Plan vault lookup' },
      {
        label: 'TOOL',
        toolName: 'vault_search',
        args: { query: 'matrices', _vaultPath: '/spoofed' },
      },
      { label: 'FINISH', output: 'Synthesized matrix notes.' },
    ];

    const outcome = await orchestrator.runLabeledLoop('Explain matrices', {
      decideNextStep: async ({ round }) => steps[round - 1]!,
      executeTool,
    });

    expect(outcome).toMatchObject({
      status: 'completed',
      output: 'Synthesized matrix notes.',
      rounds: 3,
    });
    expect(executeTool).toHaveBeenCalledWith(
      'vault_search',
      { query: 'matrices' },
      undefined,
    );
  });

  it('stops cleanly on cancellation and executes staged fan-out pipelines', async () => {
    const orchestrator = new MultiAgentOrchestrator();
    const controller = new AbortController();

    const cancelled = await orchestrator.runLabeledLoop(
      'Long research',
      {
        decideNextStep: async () => {
          controller.abort();
          return { label: 'THINK', thought: 'working' };
        },
      },
      { signal: controller.signal },
    );
    expect(cancelled.status).toBe('cancelled');

    const pipeline = await orchestrator.runStagedPipeline('Build quiz', [
      [
        { id: 'outline', name: 'Outline', run: async () => ['Topic A', 'Topic B'] },
        { id: 'rubric', name: 'Rubric', run: async () => 'strict' },
      ],
      [
        {
          id: 'draft',
          name: 'Draft',
          run: async ({ priorOutputs }) =>
            `${(priorOutputs.outline as string[]).join(', ')} (${String(priorOutputs.rubric)})`,
        },
      ],
    ]);

    expect(pipeline.status).toBe('completed');
    expect(pipeline.completedStageIds).toEqual(['outline', 'rubric', 'draft']);
    expect(pipeline.outputs.draft).toBe('Topic A, Topic B (strict)');
  });
});
