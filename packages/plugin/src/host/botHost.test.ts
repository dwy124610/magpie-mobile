import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotUpstreamError } from '../bot/agent';
import { opaquePin } from './access';
import { completion, replyId } from './botHost';
import { Accounts } from './collectAccounts';
import { collectBotTraces } from './collectTrace';

test('direct inference sends the native account selector and correlates the returned reply ID', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'magpie-direct-bot-'));
  const provider = 'commandcode-plan';
  const native = `${provider}/fixture-seat`;
  const model = `${provider}/fixture`;
  const replies: string[] = [];
  const requests: Array<{ path: string; selector: string | null; source: string | null; correlation: boolean; model?: string }> = [];
  let status = 200;
  let delay = 0;
  let sse = false;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    const payload = request.method === 'POST' ? await request.json() as { model?: string } : undefined;
    requests.push({ path: url.pathname, selector: request.headers.get('x-magpie-account'), source: request.headers.get('user-agent'),
      correlation: request.headers.get('x-magpie-session')?.startsWith('magpie-mobile-bot-') ?? false, model: payload?.model });
    if (url.pathname === '/v1/magpie/accounts') return Response.json({ data: [
      { provider, id: 'fixture-seat', pin: native, kind: 'account', on: true, models: ['fixture'] },
    ] });
    if (delay) await Bun.sleep(delay);
    if (sse) {
      const encoder = new TextEncoder();
      const first = encoder.encode('data: {"id":"stream-fixture","choices":[{"delta":{"content":"额度"}}]}\r\n\r\n');
      const split = first.indexOf(0xe9) + 1;
      return new Response(new ReadableStream({ async start(controller) {
        controller.enqueue(first.slice(0, split));
        await Bun.sleep(10);
        controller.enqueue(first.slice(split));
        controller.enqueue(encoder.encode('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
        controller.close();
      } }), { headers: { 'content-type': 'text/event-stream' } });
    }
    return Response.json(status === 200 ? { id: 'fixture-reply-id', choices: [{ message: { content: 'OK' } }] } : { error: 'raw fixture output' }, { status });
  } });
  try {
    const options = { configDir, gatewayUrl: server.url.origin, pinSalt: 'fixture-hmac-only' };
    const run = completion(options, reply => { const id = replyId(reply); if (id) replies.push(id); });
    const target = { model, accountPin: opaquePin(options, native) };
    expect(await run(target, { messages: [], model: 'group/unreachable' }, 300)).toMatchObject({ id: 'fixture-reply-id' });
    expect(requests.at(-1)).toEqual({ path: '/v1/chat/completions', selector: native, source: 'Magpie-Mobile-Bot', correlation: true, model });
    expect(replies).toEqual(['fixture-reply-id']);
    sse = true;
    const frames: unknown[] = [];
    await run(target, { messages: [], stream: true }, 300, { signal: new AbortController().signal, chunk: value => frames.push(value) });
    expect(frames).toMatchObject([{ choices: [{ delta: { content: '额度' } }] }, { choices: [{ finish_reason: 'stop' }] }]);
    expect(replies).toEqual(['fixture-reply-id', 'stream-fixture']);
    sse = false;
    status = 429;
    await expect(run(target, {}, 300)).rejects.toMatchObject({ name: 'Error', retryable: true });
    delay = 80;
    await expect(run(target, {}, 15)).rejects.toBeInstanceOf(BotUpstreamError);
    const before = requests.length;
    const restricted = completion({ ...options, allowedProvider: provider });
    await expect(restricted(target, {}, 300)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(restricted({ model: 'outside/fixture' }, {}, 300)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(requests).toHaveLength(before);
  } finally { await server.stop(true); rmSync(configDir, { recursive: true, force: true }); }
});

test('native trace response IDs and source marks exclude provider activity before diagnosing business requests', () => {
  const now = new Date().toISOString();
  const base = { time: now, done: true, status: 200, model: 'commandcode-plan/model', tries: [], agent: 'opencode' };
  const rows = [
    { ...base, id: 1, responseId: 'matched-bot-response' },
    { ...base, id: 2, session: 'magpie-mobile-bot-fixture' },
    { ...base, id: 3, agent: 'Magpie-Mobile-Bot' },
    { ...base, id: 4, agent: 'unknown-test-tool' },
    { ...base, id: 5, ttft: 420 },
  ];
  const results = collectBotTraces({ configDir: '/not-read', gatewayUrl: 'http://localhost', pinSalt: 'fixture' },
    { pid: 10, routes: rows }, new Accounts([]), new Set(['matched-bot-response']));
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ source: 'business', ttftMs: 420, agentId: 'opencode' });
});
