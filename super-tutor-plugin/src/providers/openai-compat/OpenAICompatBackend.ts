import type {
  ProviderExecutionBackend,
  ProviderExecutionEvent,
  ProviderExecutionRequest,
  ProviderExecutionRun,
  ProviderExecutionSession,
  ProviderRequestedEventScope,
  ProviderSessionConfig,
  ProviderSessionEvent,
  ProviderSessionSnapshot,
} from '@/core/execution';
import { ExecutionEventQueue } from '@/core/execution';
import { APIKeyPool } from '@/core/providers/APIKeyPool';

export type OpenAICompatReasoningStyle =
  | 'openai-effort'
  | 'thinking-object'
  | 'enable-thinking'
  | 'none';

export interface OpenAICompatModelEntry {
  readonly id: string;
  readonly label?: string;
  readonly reasoningStyle?: OpenAICompatReasoningStyle;
}

export interface OpenAICompatConfig {
  readonly providerId?: string;
  readonly baseUrl: string;
  readonly apiKeys: readonly string[];
  readonly defaultModel: string;
  readonly models?: readonly OpenAICompatModelEntry[];
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly cooldownMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

interface ChatMessagePayload {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

function normalizeEndpoint(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported OpenAI-compatible endpoint protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('OpenAI-compatible endpoint URL must not embed credentials.');
  }
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
}

function buildReasoningFields(
  reasoning: string | undefined,
  style: OpenAICompatReasoningStyle,
): Record<string, unknown> {
  if (!reasoning || style === 'none') return {};
  if (style === 'openai-effort') {
    return { reasoning_effort: reasoning };
  }
  if (style === 'thinking-object') {
    const enabled = reasoning !== 'none' && reasoning !== 'off';
    return { thinking: { type: enabled ? 'enabled' : 'disabled' } };
  }
  if (style === 'enable-thinking') {
    const enabled = reasoning !== 'none' && reasoning !== 'off';
    return { enable_thinking: enabled };
  }
  return {};
}

function buildMessages(request: ProviderExecutionRequest): ChatMessagePayload[] {
  const messages: ChatMessagePayload[] = [];
  if (request.configuration.systemInstructions?.instructions) {
    messages.push({
      role: 'system',
      content: request.configuration.systemInstructions.instructions,
    });
  }
  for (const msg of request.conversationHistory ?? []) {
    if (msg.role === 'user' || msg.role === 'assistant') {
      messages.push({ role: msg.role, content: msg.content });
    }
  }
  const userText = request.input
    .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
    .map(part => part.text)
    .join('\n\n')
    .trim();
  if (userText) {
    messages.push({ role: 'user', content: userText });
  }
  return messages;
}

class OpenAICompatSession implements ProviderExecutionSession {
  readonly providerId: string;
  readonly sessionInstanceId: string;
  private readonly listeners = new Set<(event: ProviderSessionEvent) => void>();
  private activeController: AbortController | null = null;
  private revision = 1;
  private disposed = false;

  constructor(
    providerId: string,
    sessionInstanceId: string,
    private readonly endpoint: string,
    private readonly keyPool: APIKeyPool,
    private readonly config: OpenAICompatConfig,
  ) {
    this.providerId = providerId;
    this.sessionInstanceId = sessionInstanceId;
  }

  getStatus(): 'idle' | 'executing' | 'disposed' {
    if (this.disposed) return 'disposed';
    return this.activeController ? 'executing' : 'idle';
  }

  getSnapshot(): ProviderSessionSnapshot {
    return {
      providerId: this.providerId,
      revision: this.revision,
      status: this.getStatus(),
      providerSessionId: this.sessionInstanceId,
    };
  }

  onEvent(listener: (event: ProviderSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  execute(request: ProviderExecutionRequest): ProviderExecutionRun {
    const executionId = `exec-${this.revision++}`;
    const turnId = `turn-${request.inputId}`;
    const controller = new AbortController();
    const queue = new ExecutionEventQueue<ProviderExecutionEvent>(() => controller.abort());
    this.activeController = controller;

    const onExternalAbort = () => controller.abort();
    request.signal.addEventListener('abort', onExternalAbort, { once: true });
    if (request.signal.aborted) controller.abort();

    let sequence = 0;
    const nextScope = (): ProviderRequestedEventScope => ({
      kind: 'requested',
      sessionInstanceId: this.sessionInstanceId,
      executionId,
      turnId,
      sequence: ++sequence,
    });

    const emit = (event: ProviderExecutionEvent): void => {
      queue.push(event);
    };

    void this.runStream(request, controller.signal, nextScope, emit)
      .finally(() => {
        request.signal.removeEventListener('abort', onExternalAbort);
        if (this.activeController === controller) this.activeController = null;
        queue.close();
      });

    return {
      executionId,
      turnId,
      events: queue,
      cancel: () => controller.abort(),
    };
  }

  cancel(): void {
    this.activeController?.abort();
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.cancel();
    this.listeners.clear();
    return Promise.resolve();
  }

  private async runStream(
    request: ProviderExecutionRequest,
    signal: AbortSignal,
    nextScope: () => ProviderRequestedEventScope,
    emit: (event: ProviderExecutionEvent) => void,
  ): Promise<void> {
    const model = request.configuration.model ?? this.config.defaultModel;
    const modelEntry = this.config.models?.find(m => m.id === model);
    const reasoningStyle = modelEntry?.reasoningStyle ?? 'openai-effort';
    const fetchFn = this.config.fetchImpl ?? window.fetch.bind(window);
    const apiKey = this.keyPool.acquire();

    const body: Record<string, unknown> = {
      model,
      stream: true,
      messages: buildMessages(request),
      ...buildReasoningFields(request.configuration.reasoning ?? undefined, reasoningStyle),
    };

    try {
      const response = await fetchFn(this.endpoint, {
        method: 'POST',
        redirect: 'manual',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(this.config.extraHeaders ?? {}),
        },
        body: JSON.stringify(body),
      });

      if (response.status >= 300 && response.status < 400) {
        emit({
          type: 'execution_error',
          scope: nextScope(),
          category: 'configuration',
          message: `OpenAI-compatible endpoint attempted HTTP ${response.status} redirect (blocked to protect credentials).`,
          recoverable: false,
        });
        return;
      }

      if (response.status === 429) {
        this.keyPool.recordRateLimit(apiKey);
        emit({
          type: 'execution_error',
          scope: nextScope(),
          category: 'transport',
          message: 'OpenAI-compatible provider returned HTTP 429 rate limit.',
          recoverable: true,
        });
        return;
      }

      if (response.status === 401 || response.status === 403) {
        emit({
          type: 'execution_error',
          scope: nextScope(),
          category: 'authentication',
          message: `OpenAI-compatible authentication failed (HTTP ${response.status}).`,
          recoverable: false,
        });
        return;
      }

      if (!response.ok || !response.body) {
        emit({
          type: 'execution_error',
          scope: nextScope(),
          category: 'provider',
          message: `OpenAI-compatible request failed (HTTP ${response.status}).`,
          recoverable: response.status >= 500,
        });
        return;
      }

      emit({ type: 'turn_started', scope: nextScope(), accepted: true });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{
                delta?: { content?: string; reasoning_content?: string };
              }>;
            };
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.reasoning_content) {
              emit({ type: 'thinking_delta', scope: nextScope(), text: delta.reasoning_content });
            }
            if (delta?.content) {
              emit({ type: 'text_delta', scope: nextScope(), text: delta.content });
            }
          } catch {
            // Ignore non-JSON keepalive comments/frames.
          }
        }
      }

      this.keyPool.recordSuccess(apiKey);
      emit({ type: 'turn_completed', scope: nextScope(), reason: 'completed' });
    } catch (error) {
      if (signal.aborted) {
        emit({ type: 'cancelled', scope: nextScope(), reason: 'user' });
        return;
      }
      emit({
        type: 'execution_error',
        scope: nextScope(),
        category: 'transport',
        message: error instanceof Error ? error.message : String(error),
        recoverable: true,
      });
    }
  }
}

export class OpenAICompatBackend implements ProviderExecutionBackend {
  readonly providerId: string;
  readonly keyPool: APIKeyPool;
  private readonly endpoint: string;
  private sessionSeq = 0;

  constructor(private readonly config: OpenAICompatConfig) {
    this.providerId = config.providerId ?? 'openai-compat';
    this.endpoint = normalizeEndpoint(config.baseUrl);
    this.keyPool = new APIKeyPool(config.apiKeys, {
      cooldownMs: config.cooldownMs,
      now: config.now,
    });
  }

  getModelCatalog(): readonly OpenAICompatModelEntry[] {
    return this.config.models ?? [{ id: this.config.defaultModel }];
  }

  createSession(_config: ProviderSessionConfig): ProviderExecutionSession {
    return new OpenAICompatSession(
      this.providerId,
      `openai-compat-${++this.sessionSeq}`,
      this.endpoint,
      this.keyPool,
      this.config,
    );
  }
}
