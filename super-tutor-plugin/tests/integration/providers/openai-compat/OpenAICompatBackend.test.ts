import { testClock } from '@test/helpers/testClock';
import { describe, expect, it, vi } from 'vitest';

import type { ProviderExecutionEvent, ProviderInteractionPort } from '@/core/execution';
import { OpenAICompatBackend } from '@/providers/openai-compat/OpenAICompatBackend';

    const passiveInteractionPort: ProviderInteractionPort = {
  requestApproval: async ({ interactionId }) => ({
    interactionId,
    value: null,
  }),
  askUserQuestion: async ({ interactionId }) => ({ interactionId, answers: null }),
  dismissInteraction: () => undefined,
};

function makeSseResponse(lines: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`${lines.join('\n')}\n`));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('OpenAICompatBackend', () => {
  it('streams SSE thinking and text deltas with reasoning config and rotates keys on 429', async () => {
    const clock = testClock();
    const seenHeaders: string[] = [];
    const seenBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      seenHeaders.push(headers.Authorization);
      seenBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);

      if (seenHeaders.length <= 2) {
        return new Response('rate limited', { status: 429 });
      }
      return makeSseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"step 1"}}]}',
        'data: {"choices":[{"delta":{"content":"Hello from compat"}}]}',
        'data: [DONE]',
      ]);
    });

    const backend = new OpenAICompatBackend({
      baseUrl: 'https://api.example.test/v1',
      apiKeys: ['k1', 'k2'],
      defaultModel: 'deepseek-r1',
      models: [{ id: 'deepseek-r1', reasoningStyle: 'thinking-object' }],
      fetchImpl: fetchMock,
      now: () => clock().getTime(),
    });

    const session = backend.createSession({
      lifecycle: 'ephemeral',
      nativePersistence: 'provider-default',
      workingDirectory: '/vault',
      interactionPort: passiveInteractionPort,
    });

    // First 2 turns hit 429 across k1 and k2; 3rd succeeds.
    for (let i = 1; i <= 2; i += 1) {
      const run = session.execute({
        inputId: `req-${i}`,
        input: [{ type: 'text', text: 'Ping' }],
        configuration: {
          model: 'deepseek-r1',
          reasoning: 'high',
          systemInstructions: { kind: 'main-agent', instructions: '' },
        },
        toolPolicy: { kind: 'passive' },
        signal: new AbortController().signal,
      });
      const events: ProviderExecutionEvent[] = [];
      for await (const ev of run.events) events.push(ev);
      expect(events.at(-1)?.type).toBe('execution_error');
    }

    const run3 = session.execute({
      inputId: 'req-3',
      input: [{ type: 'text', text: 'Explain SVD' }],
      configuration: {
        model: 'deepseek-r1',
        reasoning: 'high',
        systemInstructions: { kind: 'main-agent', instructions: '' },
      },
      toolPolicy: { kind: 'passive' },
      signal: new AbortController().signal,
    });
    const events3: ProviderExecutionEvent[] = [];
    for await (const ev of run3.events) events3.push(ev);

    expect(seenHeaders).toEqual(['Bearer k1', 'Bearer k2', 'Bearer k1']);
    expect(seenBodies[2]).toMatchObject({
      model: 'deepseek-r1',
      stream: true,
      thinking: { type: 'enabled' },
    });
    expect(events3.filter(e => e.type === 'thinking_delta').map(e => e.text)).toEqual(['step 1']);
    expect(events3.filter(e => e.type === 'text_delta').map(e => e.text)).toEqual(['Hello from compat']);
    expect(events3.at(-1)?.type).toBe('turn_completed');
    await session.dispose();
  });

  it('blocks HTTP 3xx redirects so bearer credentials are never forwarded', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }),
    );
    const backend = new OpenAICompatBackend({
      baseUrl: 'https://api.example.test/v1',
      apiKeys: ['secret-key'],
      defaultModel: 'gpt-4o-mini',
      fetchImpl: fetchMock,
    });
    const session = backend.createSession({
      lifecycle: 'ephemeral',
      nativePersistence: 'provider-default',
      workingDirectory: '/vault',
      interactionPort: passiveInteractionPort,
    });
    const run = session.execute({
      inputId: 'req-redirect',
      input: [{ type: 'text', text: 'Hi' }],
      configuration: {
        model: 'gpt-4o-mini',
        systemInstructions: { kind: 'main-agent', instructions: '' },
      },
      toolPolicy: { kind: 'passive' },
      signal: new AbortController().signal,
    });
    const events: ProviderExecutionEvent[] = [];
    for await (const ev of run.events) events.push(ev);
    expect(events.at(-1)).toMatchObject({
      type: 'execution_error',
      category: 'configuration',
    });
    await session.dispose();
  });
});
