import { getInstallationKey } from '@/core/device/InstallationKey';
import { parseEnvironmentVariables } from '@/core/process/env';
import { resolveExecutionTarget } from '@/core/process/execution-target/ExecutionTargetResolver';
import { NOOP_TASK_RESULT_INTERPRETER } from '@/core/providers/NoopTaskResultInterpreter';
import { getProviderConfig, setProviderConfig } from '@/core/providers/providerConfig';
import { getRuntimeEnvironmentText } from '@/core/providers/providerEnvironment';
import {
  decodeInstallationSettings,
  selectInstallationSettings,
} from '@/core/providers/settings/InstallationSettings';
import { createRuntimeInputFingerprint } from '@/core/providers/settings/RuntimeInputFingerprint';
import { hasStoredConfigNormalization } from '@/core/providers/settings/storedSettings';
import type {
  ProviderCapabilities,
  ProviderChatUIConfig,
  ProviderConversationHistoryService,
  ProviderModelPolicy,
  ProviderModule,
  ProviderSettingsTabRenderer,
  ProviderUIOption,
} from '@/core/providers/types';
import { AccessibleSetting } from '@/shared/settings/AccessibleSetting';

import {
  DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS,
  type OpenAICompatProviderSettings,
} from './config';
import {
  OpenAICompatBackend,
  type OpenAICompatModelEntry,
  type OpenAICompatReasoningStyle,
} from './OpenAICompatBackend';

export { DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS, type OpenAICompatProviderSettings };

const VALID_REASONING_STYLES: readonly OpenAICompatReasoningStyle[] = [
  'openai-effort',
  'thinking-object',
  'enable-thinking',
  'none',
];

export function getOpenAICompatSettings(
  settings: Record<string, unknown>,
): OpenAICompatProviderSettings {
  const raw = getProviderConfig(settings, 'openai-compat') ?? {};
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS.enabled;
  const baseUrl = typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
    ? raw.baseUrl.trim()
    : DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS.baseUrl;
  const apiKeys = Array.isArray(raw.apiKeys)
    ? raw.apiKeys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map(k => k.trim())
    : [];
  const models = Array.isArray(raw.models)
    ? raw.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map(m => m.trim())
    : [...DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS.models];
  const resolvedModels = models.length > 0 ? models : [...DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS.models];
  const defaultModel = typeof raw.defaultModel === 'string' && resolvedModels.includes(raw.defaultModel.trim())
    ? raw.defaultModel.trim()
    : resolvedModels[0];
  const reasoningStyle = typeof raw.reasoningStyle === 'string'
    && (VALID_REASONING_STYLES as readonly string[]).includes(raw.reasoningStyle)
    ? raw.reasoningStyle as OpenAICompatReasoningStyle
    : DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS.reasoningStyle;

  const cliPath = typeof raw.cliPath === 'string' ? raw.cliPath : '';
  const environmentHash = typeof raw.environmentHash === 'string' ? raw.environmentHash : '';
  const environmentVariables = typeof raw.environmentVariables === 'string' ? raw.environmentVariables : '';

  return {
    enabled,
    cliPath,
    environmentHash,
    environmentVariables,
    baseUrl,
    apiKeys,
    models: resolvedModels,
    defaultModel,
    reasoningStyle,
  };
}

export function updateOpenAICompatSettings(
  settings: Record<string, unknown>,
  patch: Partial<OpenAICompatProviderSettings>,
): void {
  const raw = getProviderConfig(settings, 'openai-compat');
  const current = getOpenAICompatSettings(settings);
  setProviderConfig(settings, 'openai-compat', {
    ...raw,
    ...current,
    ...patch,
  });
}

const OPENAI_COMPAT_CAPABILITIES: ProviderCapabilities = {
  providerId: 'openai-compat',
  supportsNativeHistory: false,
  supportsEphemeralSessions: true,
  supportsRewind: false,
  supportsFork: false,
  supportsProviderCommands: false,
  supportsImageAttachments: false,
  reasoningControl: 'effort',
};

const REASONING_OPTIONS: ProviderUIOption[] = [
  { value: 'none', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const openAICompatModelPolicy: ProviderModelPolicy = {
  getModelOptions(settings) {
    const cfg = getOpenAICompatSettings(settings);
    return cfg.models.map(id => ({ value: id, label: id }));
  },
  getDefaultModel(settings) {
    return getOpenAICompatSettings(settings).defaultModel;
  },
  ownsModel(model, settings) {
    return getOpenAICompatSettings(settings).models.includes(model);
  },
  supportsReasoningEffort(_model, settings) {
    return getOpenAICompatSettings(settings).reasoningStyle !== 'none';
  },
  getReasoningOptions() {
    return [...REASONING_OPTIONS];
  },
  getDefaultReasoningValue() {
    return 'high';
  },
  isDefaultModel(model) {
    return model === DEFAULT_OPENAI_COMPAT_PROVIDER_SETTINGS.defaultModel;
  },
  applyModelDefaults() {
    // OpenAI-compatible models keep user-selected reasoning effort without overriding.
  },
  normalizeModelVariant(model) {
    return model.trim();
  },
};

const openAICompatChatUIConfig: ProviderChatUIConfig = {
  ...openAICompatModelPolicy,
};

const openAICompatHistoryService: ProviderConversationHistoryService = {
  hydrateConversationHistory: async () => ({}),
  readNativeHistoryRevision: async () => null,
  resolveSessionIdForConversation: (conversation) => conversation?.sessionId ?? null,
  isPendingForkConversation: () => false,
  buildForkProviderState: () => ({}),
};

const openAICompatSettingsTabRenderer: ProviderSettingsTabRenderer = {
  render(container, context) {
    const renderBody = (): void => {
      container.empty();
      const current = getOpenAICompatSettings(context.plugin.settings);

      new AccessibleSetting(container)
        .setName('Enable OpenAI-compatible provider')
        .setDesc('Connect custom OpenAI-compatible endpoints with multi-key rotation.')
        .addToggle(toggle => {
          toggle.setValue(current.enabled).onChange(async value => {
            await context.plugin.mutateSettings(settings => {
              updateOpenAICompatSettings(settings, { enabled: value });
            });
            context.notifyProviderModelOptionsChanged('openai-compat');
            renderBody();
          });
        });

      new AccessibleSetting(container)
        .setName('API base URL')
        .setDesc('Enter an HTTP or HTTPS base URL without embedded credentials.')
        .addText(text => {
          text.setPlaceholder('Enter base URL')
            .setValue(current.baseUrl)
            .onChange(value => {
              const trimmed = value.trim();
              if (!trimmed) return;
              void context.plugin.mutateSettings(settings => {
                updateOpenAICompatSettings(settings, { baseUrl: trimmed });
              });
            });
        });

      new AccessibleSetting(container)
        .setName('Models (comma-separated)')
        .setDesc('Ordered model ids exposed in the model selector; first model is default.')
        .addText(text => {
          text.setPlaceholder('Enter comma-separated model ids')
            .setValue(current.models.join(', '))
            .onChange(value => {
              const parsed = value.split(',').map(s => s.trim()).filter(Boolean);
              if (parsed.length === 0) return;
              void context.plugin.mutateSettings(settings => {
                updateOpenAICompatSettings(settings, {
                  models: parsed,
                  defaultModel: parsed[0],
                });
              }).then(() => context.notifyProviderModelOptionsChanged('openai-compat'));
            });
        });

      new AccessibleSetting(container)
        .setName('Reasoning parameter dialect')
        .setDesc('Select how reasoning effort is encoded for this endpoint.')
        .addDropdown(dropdown => {
          dropdown
            .addOption('openai-effort', 'OpenAI reasoning effort')
            .addOption('thinking-object', 'Thinking object mode')
            .addOption('enable-thinking', 'Enable thinking boolean')
            .addOption('none', 'None')
            .setValue(current.reasoningStyle)
            .onChange(async value => {
              await context.plugin.mutateSettings(settings => {
                updateOpenAICompatSettings(settings, {
                  reasoningStyle: value as OpenAICompatReasoningStyle,
                });
              });
              context.notifyProviderModelOptionsChanged('openai-compat');
            });
        });

      const keySection = container.createDiv({ cls: 'super-tutor-openai-compat-keys' });
      keySection.createEl('h4', { text: `API key pool (${current.apiKeys.length} configured)` });

      for (let i = 0; i < current.apiKeys.length; i += 1) {
        const key = current.apiKeys[i];
        const masked = key.length <= 8
          ? '••••••••'
          : `${key.slice(0, 4)}••••${key.slice(-4)}`;
        const row = keySection.createDiv({ cls: 'super-tutor-key-row' });
        row.createSpan({ text: `Key #${i + 1}: ${masked} ` });
        const removeBtn = row.createEl('button', {
          text: 'Remove',
          attr: { type: 'button' },
        });
        removeBtn.addEventListener('click', () => {
          const nextKeys = current.apiKeys.filter((_, idx) => idx !== i);
          void context.plugin.mutateSettings(settings => {
            updateOpenAICompatSettings(settings, { apiKeys: nextKeys });
          }).then(() => renderBody());
        });
      }

      const addRow = keySection.createDiv({ cls: 'super-tutor-key-add-row' });
      const keyInput = addRow.createEl('input', {
        attr: { type: 'password', placeholder: 'Add API key (stored locally in settings)', 'aria-label': 'Add API key' },
      });
      const addBtn = addRow.createEl('button', {
        text: 'Add key',
        attr: { type: 'button' },
      });
      addBtn.addEventListener('click', () => {
        const candidate = keyInput.value.trim();
        if (!candidate) return;
        const nextKeys = [...current.apiKeys, candidate];
        keyInput.value = '';
        void context.plugin.mutateSettings(settings => {
          updateOpenAICompatSettings(settings, { apiKeys: nextKeys });
        }).then(() => renderBody());
      });
    };

    renderBody();
    return {
      refresh: renderBody,
      dispose: () => { container.empty(); },
    };
  },
};

export const openaiCompatProviderRegistration: ProviderModule = {
  id: 'openai-compat',
  displayName: 'OpenAI-Compatible',
  blankTabOrder: 20,
  isEnabled: settings => getOpenAICompatSettings(settings).enabled,
  setEnabled: (settings, enabled) => { updateOpenAICompatSettings(settings, { enabled }); },
  capabilities: OPENAI_COMPAT_CAPABILITIES,
  modelPolicy: openAICompatModelPolicy,
  chatUIConfig: openAICompatChatUIConfig,
  createExecutionBackend: host => {
    const cfg = getOpenAICompatSettings(host.settings);
    const models: OpenAICompatModelEntry[] = cfg.models.map(id => ({
      id,
      reasoningStyle: cfg.reasoningStyle,
    }));
    return new OpenAICompatBackend({
      providerId: 'openai-compat',
      baseUrl: cfg.baseUrl,
      apiKeys: cfg.apiKeys.length > 0 ? cfg.apiKeys : ['missing-api-key'],
      defaultModel: cfg.defaultModel,
      models,
    });
  },
  historyService: openAICompatHistoryService,
  taskResultInterpreter: NOOP_TASK_RESULT_INTERPRETER,
  workspace: {
    initialize: async () => ({
      settingsTabRenderer: openAICompatSettingsTabRenderer,
    }),
  },
  settingsStorage: {
    normalizeStored(target, stored) {
      const previous = getProviderConfig(stored, 'openai-compat');
      const normalized = getOpenAICompatSettings(stored);
      const preservedHostFields: Record<string, unknown> = {};
      if (previous && typeof previous.installationMethodsByHost === 'object' && previous.installationMethodsByHost !== null) {
        preservedHostFields.installationMethodsByHost = previous.installationMethodsByHost;
      }
      if (previous && typeof previous.wslDistroOverridesByHost === 'object' && previous.wslDistroOverridesByHost !== null) {
        preservedHostFields.wslDistroOverridesByHost = previous.wslDistroOverridesByHost;
      }
      setProviderConfig(target, 'openai-compat', {
        ...preservedHostFields,
        ...normalized,
      });
      return hasStoredConfigNormalization(previous, getProviderConfig(target, 'openai-compat'));
    },
  },
  settingsReconciler: {
    reconcileModelWithEnvironment(settings, context) {
      const current = getOpenAICompatSettings(settings);
      const raw = getProviderConfig(settings, 'openai-compat');
      const environmentText = getRuntimeEnvironmentText(settings, 'openai-compat');
      const environmentKeys = Object.keys(parseEnvironmentVariables(environmentText));
      const installation = selectInstallationSettings(
        decodeInstallationSettings(raw),
        getInstallationKey(),
      );
      const target = resolveExecutionTarget({
        settings: installation,
        hostVaultPath: context?.vaultPath,
        resolveDefaultWSLDistro: context?.resolveDefaultWSLDistro,
      });
      if (target.method !== 'wsl' && !current.environmentHash && !environmentKeys.length) {
        return { changed: false };
      }
      const environmentHash = createRuntimeInputFingerprint({
        environmentText,
        environmentKeys,
        additionalInputs: {
          baseUrl: current.baseUrl,
          reasoningStyle: current.reasoningStyle,
          target: target.method,
          distro: target.distroName,
        },
      });
      if (current.environmentHash === environmentHash) {
        return { changed: false };
      }
      setProviderConfig(settings, 'openai-compat', {
        ...raw,
        ...current,
        environmentHash,
      });
      return { changed: true };
    },
  },
};
