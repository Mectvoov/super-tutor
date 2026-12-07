import {
  TOOL_CLAUDIAN_CONSULT_SUBAGENT,
  TOOL_CLAUDIAN_READ_MEMORY,
  TOOL_CLAUDIAN_READ_SOURCE,
  TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
  TOOL_CLAUDIAN_WRITE_MEMORY,
  TOOL_SUPER_TUTOR_OBSIDIAN,
} from '@/core/tools/toolNames';

import type { EcosystemRequest, EcosystemResult } from '../session-tools/EcosystemTool';
import type {
  SessionToolConsultSubagentArgs,
  SessionToolConsultSubagentResult,
  SessionToolDestinations,
  SessionToolListDestinationsArgs,
  SessionToolReadMemoryArgs,
  SessionToolReadMemoryResult,
  SessionToolReadSessionArgs,
  SessionToolReadSessionResult,
  SessionToolReadSourceArgs,
  SessionToolReadSourceResult,
  SessionToolSearchKnowledgeArgs,
  SessionToolSearchKnowledgeResult,
  SessionToolSendMessageArgs,
  SessionToolSendMessageResult,
  SessionToolWriteMemoryArgs,
  SessionToolWriteMemoryResult,
} from '../session-tools/sessionToolSpecs';
import type { ProviderToolPolicy } from './ProviderExecutionRequest';

/**
 * Feature-owned session tools, bound to the calling main chat session.
 *
 * The port is opaque: it exposes no conversation identity. Its presence on a
 * session configuration is what makes the session a main chat. Each call takes
 * decoded arguments and the signal of the run that owns the native call. Rejections carry
 * model-facing messages.
 */
export interface ProviderSessionToolPort {
  obsidian?(args: EcosystemRequest, signal: AbortSignal): Promise<EcosystemResult>;
  list(args: SessionToolListDestinationsArgs, signal: AbortSignal): Promise<SessionToolDestinations>;
  send(args: SessionToolSendMessageArgs, signal: AbortSignal): Promise<SessionToolSendMessageResult>;
  read(args: SessionToolReadSessionArgs, signal: AbortSignal): Promise<SessionToolReadSessionResult>;
  consultSubagent?(
    args: SessionToolConsultSubagentArgs,
    signal: AbortSignal,
    turnId?: string,
  ): Promise<SessionToolConsultSubagentResult>;
  readMemory?(
    args: SessionToolReadMemoryArgs,
    signal: AbortSignal,
  ): Promise<SessionToolReadMemoryResult>;
  writeMemory?(
    args: SessionToolWriteMemoryArgs,
    signal: AbortSignal,
  ): Promise<SessionToolWriteMemoryResult>;
  readSource?(
    args: SessionToolReadSourceArgs,
    signal: AbortSignal,
  ): Promise<SessionToolReadSourceResult>;
  searchKnowledge?(
    args: SessionToolSearchKnowledgeArgs,
    signal: AbortSignal,
  ): Promise<SessionToolSearchKnowledgeResult>;
}

const PASSIVE_AUTHORIZED_TUTOR_TOOLS: ReadonlySet<string> = new Set([
  TOOL_CLAUDIAN_CONSULT_SUBAGENT,
  TOOL_CLAUDIAN_READ_MEMORY,
  TOOL_CLAUDIAN_WRITE_MEMORY,
  TOOL_SUPER_TUTOR_OBSIDIAN,
  TOOL_CLAUDIAN_READ_SOURCE,
  TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
]);

/** Session tools are callable only under the default request policy, whatever the native approval mode. */
export function isSessionToolPolicyAllowed(policy: ProviderToolPolicy | undefined): boolean {
  return policy?.kind === 'provider-default';
}

/**
 * Explicitly authorized Tutor tools remain callable under the passive
 * Tutor tool policy without enabling unrelated session or native tools.
 */
export function isSessionToolAuthorizedForPolicy(
  toolName: string,
  policy: ProviderToolPolicy | undefined,
): boolean {
  if (isSessionToolPolicyAllowed(policy)) return true;
  return policy?.kind === 'passive' && PASSIVE_AUTHORIZED_TUTOR_TOOLS.has(toolName);
}
