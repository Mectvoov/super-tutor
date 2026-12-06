import { TOOL_CLAUDIAN_CONSULT_SUBAGENT } from '@/core/tools/toolNames';

import type {
  SessionToolConsultSubagentArgs,
  SessionToolConsultSubagentResult,
  SessionToolDestinations,
  SessionToolListDestinationsArgs,
  SessionToolReadSessionArgs,
  SessionToolReadSessionResult,
  SessionToolSendMessageArgs,
  SessionToolSendMessageResult,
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
  list(args: SessionToolListDestinationsArgs, signal: AbortSignal): Promise<SessionToolDestinations>;
  send(args: SessionToolSendMessageArgs, signal: AbortSignal): Promise<SessionToolSendMessageResult>;
  read(args: SessionToolReadSessionArgs, signal: AbortSignal): Promise<SessionToolReadSessionResult>;
  consultSubagent?(
    args: SessionToolConsultSubagentArgs,
    signal: AbortSignal,
    turnId?: string,
  ): Promise<SessionToolConsultSubagentResult>;
}

/** Session tools are callable only under the default request policy, whatever the native approval mode. */
export function isSessionToolPolicyAllowed(policy: ProviderToolPolicy | undefined): boolean {
  return policy?.kind === 'provider-default';
}

/**
 * Explicitly authorized Tutor consultation tools remain callable under the passive
 * Tutor tool policy without enabling unrelated session or native tools.
 */
export function isSessionToolAuthorizedForPolicy(
  toolName: string,
  policy: ProviderToolPolicy | undefined,
): boolean {
  if (isSessionToolPolicyAllowed(policy)) return true;
  return policy?.kind === 'passive' && toolName === TOOL_CLAUDIAN_CONSULT_SUBAGENT;
}
