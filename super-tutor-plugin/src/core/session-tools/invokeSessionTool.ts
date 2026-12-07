import type { ProviderToolPolicy } from '@/core/execution/ProviderExecutionRequest';
import {
  isSessionToolAuthorizedForPolicy,
  type ProviderSessionToolPort,
} from '@/core/execution/ProviderSessionToolPort';
import {
  TOOL_CLAUDIAN_CONSULT_SUBAGENT,
  TOOL_CLAUDIAN_LIST_DESTINATIONS,
  TOOL_CLAUDIAN_READ_MEMORY,
  TOOL_CLAUDIAN_READ_SOURCE,
  TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
  TOOL_CLAUDIAN_SEND_MESSAGE,
  TOOL_CLAUDIAN_WRITE_MEMORY,
  TOOL_SUPER_TUTOR_OBSIDIAN,
} from '@/core/tools/toolNames';

import { decodeSessionToolCall, type SessionToolResult } from './sessionToolSpecs';

export interface SessionToolInvocation {
  /** Absent when the session was not configured as a main chat. */
  readonly port: ProviderSessionToolPort | undefined;
  /** Policy of the run that owns the native call; absent when no run owns it. */
  readonly toolPolicy: ProviderToolPolicy | undefined;
  /** Signal of the run that owns the native call, merged with any native cancellation. */
  readonly signal: AbortSignal;
  /** Parent turn identifier used for per-turn consultation budgets. */
  readonly turnId?: string;
}

const DENIED = 'Session tools are only available in Super Tutor main chat sessions with the default tool policy.';
const CANCELLED = 'The session tool call was cancelled.';

/** The single call path every adapter uses: policy deny, argument decoding, port call, and result encoding. */
export async function invokeSessionTool(
  name: string,
  args: unknown,
  invocation: SessionToolInvocation,
): Promise<SessionToolResult> {
  const { port, toolPolicy, signal, turnId } = invocation;
  if (!port || !isSessionToolAuthorizedForPolicy(name, toolPolicy)) return toolError(DENIED);
  const decoded = decodeSessionToolCall(name, args);
  if (!decoded.ok) return toolError(decoded.error);
  if (signal.aborted) return toolError(CANCELLED);

  try {
    const call = decoded.call;
    if (call.tool === TOOL_SUPER_TUTOR_OBSIDIAN) {
      if (!port.obsidian) return toolError('Obsidian integration is unavailable.');
      const value = await port.obsidian(call.args, signal);
      return { isError: value.status !== 'ok', text: JSON.stringify(value) };
    }
    if (call.tool === TOOL_CLAUDIAN_CONSULT_SUBAGENT) {
      if (!port.consultSubagent) {
        return toolError('Subagent consultation is not configured for this session.');
      }
      const value = await port.consultSubagent(call.args, signal, turnId);
      return { isError: value.status === 'error' || value.status === 'unavailable' || value.status === 'budget_exceeded', text: JSON.stringify(value) };
    }
    if (call.tool === TOOL_CLAUDIAN_READ_MEMORY) {
      if (!port.readMemory) {
        return toolError('Learner memory reading is not configured for this session.');
      }
      const value = await port.readMemory(call.args, signal);
      return { isError: false, text: JSON.stringify(value) };
    }
    if (call.tool === TOOL_CLAUDIAN_WRITE_MEMORY) {
      if (!port.writeMemory) {
        return toolError('Learner memory writing is not configured for this session.');
      }
      const value = await port.writeMemory(call.args, signal);
      return { isError: value.status === 'rejected', text: JSON.stringify(value) };
    }
    if (call.tool === TOOL_CLAUDIAN_READ_SOURCE) {
      if (!port.readSource) {
        return toolError('Source reading is not configured for this session.');
      }
      const value = await port.readSource(call.args, signal);
      return { isError: !value.found, text: JSON.stringify(value) };
    }
    if (call.tool === TOOL_CLAUDIAN_SEARCH_KNOWLEDGE) {
      if (!port.searchKnowledge) {
        return toolError('Knowledge search is not configured for this session.');
      }
      const value = await port.searchKnowledge(call.args, signal);
      return { isError: false, text: JSON.stringify(value) };
    }
    const value = call.tool === TOOL_CLAUDIAN_LIST_DESTINATIONS ? await port.list(call.args, signal)
      : call.tool === TOOL_CLAUDIAN_SEND_MESSAGE ? await port.send(call.args, signal)
        : await port.read(call.args, signal);
    return { isError: false, text: JSON.stringify(value) };
  } catch (error) {
    if (signal.aborted) return toolError(CANCELLED);
    return toolError(error instanceof Error ? error.message : String(error));
  }
}

function toolError(text: string): SessionToolResult {
  return { isError: true, text };
}
