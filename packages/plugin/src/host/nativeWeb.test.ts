import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostOptions } from './access';
import { opaquePin } from './access';
import { createExecutor } from './executor';
import { agentServiceTier } from './collectState';

const provider = 'fixture-provider';
const model = `${provider}/tiny`;
const key = 'fixture-native-web-key-local';
const user = 'fixture@example.invalid';
const rawPin = `${provider}/fixture-account`;
const restKey = `${provider}@${user}/tiny`;

type Row = Record<string, unknown>;
type Call = { method: string; path: string; body?: Row; cookie: string | null };
async function fixture(run: (ctx: {
  options: HostOptions; calls: Call[]; state: Row; owner: Row;
  response: (data: Row) => void; configure: (data: Row) => Promise<void>;
}) => Promise<void>) {
  const configDir = await mkdtemp(join(tmpdir(), 'magpie-native-web-'));
  const calls: Call[] = [];
  const state: Row = { agents: [{ id: 'opencode', fields: [{ key: 'model', value: `magpie/${model}`, list: 1 }] }],
    options: [{ value: `magpie/${model}`, ref: model, fastFor: '*', ultraOk: true }], optionLists: [[0]], settings: {} };
  const owner: Row = { mine: true, running: true };
  const trace: Row = { mine: true, routes: [{ id: 1, time: new Date().toISOString(), done: true,
    order: [{ id: `${provider}@${user}`, provider, who: user, model: 'tiny',
      rest: { key: restKey, model: 'tiny', until: new Date(Date.now() + 60_000).toISOString(), why: 'rate' } }] }] };
  let reply: Row = { fast: true, ultra: false };
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const call: Call = { method: request.method, path, cookie: request.headers.get('cookie'),
      ...(request.method === 'POST' ? { body: await request.json() as Row } : {}) };
    calls.push(call);
    if (path.startsWith('/api/') && call.cookie !== `magpie_web_${server.port}=${key}`) return new Response(null, { status: 401 });
    if (path === '/v1/magpie/trace') return Response.json({ ...trace, pid: 42 });
    if (path === '/api/state') return Response.json(state);
    if (path === '/api/providers') return Response.json({ gateway: { url: server.url.origin, ...owner } });
    if (path === '/api/agent-fast' && call.body && !reply.error && reply.fast === call.body.fast && reply.ultra === call.body.ultra) {
      const settings = state.settings as Row, agent = String(call.body.for);
      for (const [field, on] of [['fastPicks', call.body.fast], ['ultraPicks', call.body.ultra]] as const) {
        settings[field] = { ...settings[field] as Row, [agent]: on ? [model] : [] };
      }
      await writeFile(join(configDir, 'settings.json'), JSON.stringify(settings));
    }
    if (path === '/api/settings/codex-service-tier' && call.body) {
      const settings = state.settings as Row;
      settings.codexServiceTier = call.body.tier;
      await writeFile(join(configDir, 'settings.json'), JSON.stringify(settings));
      return Response.json(settings);
    }
    if (path === '/v1/magpie/accounts') return Response.json({ data: [{ provider, id: 'fixture-account', pin: rawPin, user,
      kind: 'account', on: true, models: ['tiny'] }] });
    if (request.method === 'POST' && ['/api/agent-fast', '/v1/magpie/unrest'].includes(path)) return Response.json(reply);
    return new Response(null, { status: 501 });
  } });
  const configure = (data: Row) => writeFile(join(configDir, 'web-page.json'), JSON.stringify(data));
  try {
    await writeFile(join(configDir, 'gateway.json'), JSON.stringify({ pid: 42 }));
    await configure({ Mode: 'local', Port: server.port, Key: key });
    await run({ options: { configDir, gatewayUrl: server.url.origin, pinSalt: 'native-web-fixture' }, calls, state, owner,
      response: data => { reply = data; }, configure });
  } finally { await server.stop(true); await rm(configDir, { recursive: true, force: true }); }
}

test('Fast uses the freshly selected native option and checks the acknowledged tier', () => fixture(async ({ options, calls, response }) => {
  const { execute } = createExecutor(options);
  expect(await execute({ method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'priority' } })).toEqual({});
  const fast = calls.find(call => call.path === '/api/agent-fast');
  expect(fast?.body).toEqual({ for: 'opencode', ref: model, fast: true, ultra: false });
  expect(calls.filter(call => !call.path.startsWith('/api/')).every(call => call.cookie === null)).toBe(true);
  response({ fast: true, ultra: true });
  await execute({ method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'ultrafast' } });
  response({ fast: false, ultra: false });
  await execute({ method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'off' } });
  response({ fast: false, ultra: false, error: 'do-not-reflect-native-error' });
  await expect(execute({ method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'priority' } }))
    .rejects.toMatchObject({ code: 'HOST_ERROR' });
}));

test('native writes refuse stale eligibility, another gateway and restricted hosts', () => fixture(async ({ options, calls, state, owner }) => {
  const action = { method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'priority' } } as const;
  await expect(createExecutor({ ...options, allowedProvider: provider }).execute(action)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);
  state.options = [{ value: `magpie/${model}`, ref: model }];
  await expect(createExecutor(options).execute(action)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  state.options = [{ value: `magpie/${model}`, ref: model, fastFor: 'another-agent' }];
  await expect(createExecutor(options).execute(action)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  state.options = [{ value: `magpie/${model}`, ref: model, fastFor: '*' }];
  owner.mine = false;
  await expect(createExecutor(options).execute(action)).rejects.toMatchObject({ code: 'CONFLICT' });
  owner.mine = true;
  owner.url = 'http://127.0.0.1:45679';
  await expect(createExecutor(options).execute(action)).rejects.toMatchObject({ code: 'CONFLICT' });
  delete owner.url;
  await writeFile(join(options.configDir, 'gateway.json'), JSON.stringify({ pid: 99 }));
  await expect(createExecutor(options).execute(action)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(calls.some(call => call.method === 'POST')).toBe(false);
}));

test('unrest resolves a current opaque rest selector and requires a native lift', () => fixture(async ({ options, calls, response }) => {
  const { execute } = createExecutor(options);
  const action = { method: 'seat.unrest', params: { restKey: opaquePin(options, `rest\0${restKey}`) } } as const;
  response({ lifted: true });
  expect(await execute(action)).toEqual({});
  expect(calls.find(call => call.path === '/v1/magpie/unrest')?.body).toEqual({ key: restKey });
  expect(calls.every(call => call.path.startsWith('/v1/magpie/') && call.cookie === null)).toBe(true);
  await expect(createExecutor({ ...options, allowedProvider: provider }).execute(action))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(execute({ method: 'seat.unrest', params: { restKey } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  response({ lifted: false });
  await expect(execute(action)).rejects.toMatchObject({ code: 'CONFLICT' });
}));

test('Codex off clears its Fast pick and explicit request tier before acknowledging', () => fixture(async ({ options, calls, state, response }) => {
  state.agents = [{ id: 'codex', fields: [{ key: 'model', value: `magpie/${model}`, list: 1 }] }];
  state.settings = { codexServiceTier: 'priority', fastPicks: { codex: [model] } };
  response({ fast: false, ultra: false });
  await createExecutor(options).execute({ method: 'agent.setServiceTier', params: { agentId: 'codex', tier: 'off' } });
  expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/api/agent-fast', '/api/settings/codex-service-tier']);
  expect(agentServiceTier(state.settings as Row, 'codex', model)).toBe('off');
  expect(agentServiceTier({ codexServiceTier: 'default', fastPicks: { codex: [model] } }, 'codex', model)).toBe('priority');
  expect(agentServiceTier({ codexServiceTier: 'default', modelTiers: { [model]: 'ultrafast' } }, 'codex', model)).toBe('ultrafast');
}));

test('Agent off refuses an inherited model-wide tier before changing settings', () => fixture(async ({ options, calls, state }) => {
  state.settings = { modelTiers: { [model]: 'priority' } };
  await expect(createExecutor(options).execute({ method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'off' } }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls.some(call => call.method === 'POST')).toBe(false);
}));

test('disabled or invalid page access never sends a native page credential', () => fixture(async ({ options, calls, configure }) => {
  const action = { method: 'agent.setServiceTier', params: { agentId: 'opencode', tier: 'priority' } } as const;
  for (const config of [{ Mode: '', Port: 3430, Key: key }, { Mode: 'local', Port: 3430, Key: 'bad;cookie' }]) {
    await configure(config);
    await expect(createExecutor(options).execute(action)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  }
  expect(calls).toHaveLength(0);
}));
