import type { ProviderExecutionConfiguration, ProviderSystemInstructions, ProviderToolPolicy } from '@/core/execution';
import { SURFACE_PROMPT } from '@/core/interactive/SurfaceProtocol';
import { buildSystemPrompt } from '@/core/prompt/mainAgent';
import type { ClaudianSettings } from '@/core/types';
import type { FeatureHost } from '@/features/FeatureHost';

/** The host Vault root used for local filesystem operations and session configuration. */
export function getChatWorkingDirectory(host: Pick<FeatureHost, 'providerHost'>): string {
  return host.providerHost.workingDirectory ?? '.';
}

/**
 * The Main Agent prompt a chat destination sends, resolved by the shared core builder from current settings,
 * the execution-visible Vault working directory, and the session's own instructions (for example, a project paragraph).
 */
export function resolveChatSystemInstructions(
  settings: Pick<ClaudianSettings, 'mediaFolder' | 'systemPrompt' | 'userName'>,
  workingDirectory: string,
  sessionInstructions?: string,
): ProviderSystemInstructions {
  return {
    kind: 'main-agent',
    instructions: buildSystemPrompt({
      customPrompt: settings.systemPrompt,
      mediaFolder: settings.mediaFolder,
      userName: settings.userName,
      vaultPath: workingDirectory,
      sessionInstructions: [sessionInstructions, SURFACE_PROMPT].filter(Boolean).join('\n\n'),
    }),
  };
}

/** Settings come from the destination that displays and submits them. */
export function buildChatExecutionConfiguration(
  settings: Pick<ProviderExecutionConfiguration, 'model' | 'reasoning' | 'permissionMode' | 'serviceTier'>,
  systemInstructions: ProviderSystemInstructions,
): ProviderExecutionConfiguration {
  return {
    model: settings.model,
    reasoning: settings.reasoning,
    permissionMode: settings.permissionMode,
    serviceTier: settings.serviceTier,
    systemInstructions,
  };
}

/** Applies the Tutor entry policy before a request reaches any native adapter. */
export function applyTutorToolPolicy(
  restricted: boolean | undefined,
  configuration: ProviderExecutionConfiguration,
  toolPolicy: ProviderToolPolicy,
): { configuration: ProviderExecutionConfiguration; toolPolicy: ProviderToolPolicy } {
  if (!restricted) return { configuration, toolPolicy };
  return {
    configuration: { ...configuration, permissionMode: undefined },
    toolPolicy: { kind: 'passive' },
  };
}
