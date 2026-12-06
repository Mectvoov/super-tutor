import { stripPrivateToolArgs } from '@/core/capabilities/CapabilityRegistry';

export type AgentStepAction =
  | { readonly label: 'THINK'; readonly thought: string }
  | { readonly label: 'TOOL'; readonly toolName: string; readonly args: Record<string, unknown>; readonly thought?: string }
  | { readonly label: 'FINISH'; readonly output: string; readonly thought?: string };

export interface AgentLoopStepInput {
  readonly round: number;
  readonly goal: string;
  readonly history: readonly AgentLoopTraceEntry[];
  readonly settlementPhase: boolean;
  readonly signal?: AbortSignal;
}

export interface AgentLoopTraceEntry {
  readonly round: number;
  readonly label: AgentStepAction['label'];
  readonly thought?: string;
  readonly toolName?: string;
  readonly toolResult?: unknown;
  readonly output?: string;
}

export interface AgentLoopPorts {
  decideNextStep(input: AgentLoopStepInput): Promise<AgentStepAction>;
  executeTool?(
    toolName: string,
    sanitizedArgs: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  onTrace?(entry: AgentLoopTraceEntry): void;
}

export interface AgentLoopOptions {
  readonly explorationBudget?: number;
  readonly settlementBudget?: number;
  readonly signal?: AbortSignal;
}

export type AgentLoopOutcome =
  | { readonly status: 'completed'; readonly output: string; readonly rounds: number; readonly trace: readonly AgentLoopTraceEntry[] }
  | { readonly status: 'cancelled'; readonly rounds: number; readonly trace: readonly AgentLoopTraceEntry[] }
  | { readonly status: 'budget_exhausted'; readonly rounds: number; readonly trace: readonly AgentLoopTraceEntry[] };

export interface PipelineStageDefinition {
  readonly id: string;
  readonly name: string;
  run(input: {
    readonly goal: string;
    readonly priorOutputs: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal;
  }): Promise<unknown>;
}

export interface PipelineRunResult {
  readonly status: 'completed' | 'cancelled';
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly completedStageIds: readonly string[];
}

export class MultiAgentOrchestrator {
  /**
   * Executes a bounded THINK / TOOL / FINISH labeled loop with exploration and
   * settlement budgets plus strict private-argument stripping on tool calls.
   */
  async runLabeledLoop(
    goal: string,
    ports: AgentLoopPorts,
    options?: AgentLoopOptions,
  ): Promise<AgentLoopOutcome> {
    const explorationBudget = Math.max(1, options?.explorationBudget ?? 6);
    const settlementBudget = Math.max(1, options?.settlementBudget ?? 2);
    const maxRounds = explorationBudget + settlementBudget;
    const trace: AgentLoopTraceEntry[] = [];

    for (let round = 1; round <= maxRounds; round += 1) {
      if (options?.signal?.aborted) {
        return { status: 'cancelled', rounds: round - 1, trace };
      }

      const settlementPhase = round > explorationBudget;
      const action = await ports.decideNextStep({
        round,
        goal,
        history: trace,
        settlementPhase,
        signal: options?.signal,
      });

      if (options?.signal?.aborted) {
        return { status: 'cancelled', rounds: round, trace };
      }

      if (action.label === 'FINISH') {
        const entry: AgentLoopTraceEntry = {
          round,
          label: 'FINISH',
          thought: action.thought,
          output: action.output,
        };
        trace.push(entry);
        ports.onTrace?.(entry);
        return { status: 'completed', output: action.output, rounds: round, trace };
      }

      if (action.label === 'TOOL') {
        if (!ports.executeTool) {
          throw new Error(`No tool executor configured for tool "${action.toolName}".`);
        }
        const sanitizedArgs = stripPrivateToolArgs(action.args);
        const toolResult = await ports.executeTool(
          action.toolName,
          sanitizedArgs,
          options?.signal,
        );
        const entry: AgentLoopTraceEntry = {
          round,
          label: 'TOOL',
          thought: action.thought,
          toolName: action.toolName,
          toolResult,
        };
        trace.push(entry);
        ports.onTrace?.(entry);
        continue;
      }

      const entry: AgentLoopTraceEntry = {
        round,
        label: 'THINK',
        thought: action.thought,
      };
      trace.push(entry);
      ports.onTrace?.(entry);
    }

    return { status: 'budget_exhausted', rounds: maxRounds, trace };
  }

  /**
   * Executes sequential or parallel fan-out multi-agent stages (e.g. Research,
   * Question Generation, Visualization) while propagating AbortSignal.
   */
  async runStagedPipeline(
    goal: string,
    stageGroups: readonly (readonly PipelineStageDefinition[])[],
    signal?: AbortSignal,
  ): Promise<PipelineRunResult> {
    const outputs: Record<string, unknown> = {};
    const completedStageIds: string[] = [];

    for (const group of stageGroups) {
      if (signal?.aborted) {
        return { status: 'cancelled', outputs, completedStageIds };
      }

      const snapshot: Readonly<Record<string, unknown>> = { ...outputs };
      const groupResults = await Promise.all(
        group.map(async (stage) => {
          const result = await stage.run({ goal, priorOutputs: snapshot, signal });
          return { id: stage.id, result };
        }),
      );

      if (signal?.aborted) {
        return { status: 'cancelled', outputs, completedStageIds };
      }

      for (const item of groupResults) {
        outputs[item.id] = item.result;
        completedStageIds.push(item.id);
      }
    }

    return { status: 'completed', outputs, completedStageIds };
  }
}
