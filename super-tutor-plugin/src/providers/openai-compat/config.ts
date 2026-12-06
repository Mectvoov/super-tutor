import type { OpenAICompatReasoningStyle } from './OpenAICompatBackend';

export interface OpenAICompatProviderSettings {
  readonly enabled: boolean;
  readonly cliPath: string;
  readonly environmentHash: string;
  readonly environmentVariables: string;
  readonly baseUrl: string;
  readonly apiKeys: readonly string[];
  readonly models: readonly string[];
  readonly defaultModel: string;
  readonly reasoningStyle: OpenAICompatReasoningStyle;
}

export const DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS: OpenAICompatProviderSettings = {
  enabled: false,
  cliPath: '',
  environmentHash: '',
  environmentVariables: '',
  baseUrl: 'https://api.openai.com/v1',
  apiKeys: [],
  models: ['gpt-4o-mini'],
  defaultModel: 'gpt-4o-mini',
  reasoningStyle: 'openai-effort',
};
