import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Action, ActionParams } from '@magpie-mobile/protocol';
import { opaquePin } from './access';
import type { HostOptions } from './access';
import { createExecutor } from './executor';

const provider = 'fixture-provider';
const rawPin = `${provider}/7cfaae2111`;
const codexPin = 'codex/8ab34f0b9c75a014';
const codexUser = 'fixture@example.invalid';
const otherUser = 'another@example.invalid';
const dummyValue = 'fixture-only-never-reflect';
const models = { data: [
  { provider, id: '7cfaae2111', pin: rawPin, kind: 'key', on: true, models: ['tiny', 'vendor/alternate'] },
  { provider: 'unrelated', id: 'foreign', pin: 'unrelated/foreign', kind: 'account', on: true, models: ['tiny'] },
] };
const codex = { data: [{ provider: 'codex', id: '8ab34f0b9c75a014', pin: codexPin, kind: 'account', on: true, user: codexUser }] };
const settings = { noAccountDiscovery: true };
const configured = { providers: [{ id: provider, chat: 'https://fixture.invalid/v1' }, { id: 'unrelated' }] };

type Call = { path: string; method: string; headers: Headers; body?: unknown };
async function fixture(run: (f: {
  options: HostOptions; calls: Call[]; write: (file: string, data: unknown) => void; read: (file: string) => unknown;
  respond: (handler: (call: Call) => Response) => void;
}) => Promise<void>): Promise<void> {
  const configDir = mkdtempSync(join(tmpdir(), 'magpie-executor-'));
  const write = (file: string, data: unknown) => writeFileSync(join(configDir, file), JSON.stringify(data));
  const read = (file: string): unknown => JSON.parse(readFileSync(join(configDir, file), 'utf8'));
  const calls: Call[] = [];
  let handle = (call: Call): Response => {
    switch (call.path) {
      case `/v1/magpie/accounts?models=1&provider=${provider}`: return Response.json(models);
      case '/v1/magpie/accounts?models=1&provider=codex': return Response.json(codex);
      case '/v1/chat/completions': return Response.json({ choices: [{ message: { content: dummyValue } }] });
      case '/mcp/magpie/settings': return new Response(null, { status: 404 });
      case `/v1/magpie/quotas/refresh?provider=${provider}`: return Response.json({ data: [{ provider, fake: dummyValue }] });
      default: return Response.json({ error: dummyValue }, { status: 501 });
    }
  };
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    const call: Call = { path: `${url.pathname}${url.search}`, method: request.method, headers: request.headers,
      ...(request.headers.get('content-type') === 'application/json' ? { body: await request.json() } : {}) };
    calls.push(call);
    return handle(call);
  } });
  try {
    write('settings.json', settings);
    write('providers.json', configured);
    await run({ options: { configDir, gatewayUrl: server.url.origin, pinSalt: 'fixture-salt', allowedProvider: provider },
      calls, write, read, respond: (handler) => { handle = handler; } });
  } finally {
    await server.stop(true);
    rmSync(configDir, { recursive: true, force: true });
  }
}

test('pinned probe uses the exact host selector and one token on the account model', () => fixture(async ({ options, calls }) => {
  const { execute } = createExecutor(options);
  const accountPin = opaquePin(options, rawPin);
  const result = await execute({ method: 'account.test', params: { accountPin, model: `${provider}/vendor/alternate` } });
  expect(result).toEqual({ ok: true, latencyMs: expect.any(Number) });
  expect(calls.map(({ path }) => path)).toEqual([`/v1/magpie/accounts?models=1&provider=${provider}`, '/v1/chat/completions']);
  expect(calls[1]?.method).toBe('POST');
  expect(calls[1]?.headers.get('X-Magpie-Account')).toBe(rawPin);
  expect(calls[1]?.headers.has('Authorization')).toBe(false);
  expect(calls[1]?.body).toEqual({ model: `${provider}/vendor/alternate`, messages: [{ role: 'user', content: '.' }], max_tokens: 1, stream: false });
}));

test('uses a supported output budget on the pinned OpenAI Luna route', () => fixture(async ({ options, write, respond }) => {
  const model = 'openai/gpt-6-luna';
  const pin = 'openai/123456abcd';
  write('providers.json', { providers: [{ id: 'openai', preset: 'openai' }] });
  respond(call => {
    if (call.path === '/v1/magpie/accounts?models=1&provider=openai') {
      return Response.json({ data: [{ provider: 'openai', id: '123456abcd', pin, kind: 'key', on: true, models: [model] }] });
    }
    expect(call.path).toBe('/v1/chat/completions');
    expect(call.headers.get('X-Magpie-Account')).toBe(pin);
    expect(call.body).toMatchObject({ model, max_tokens: 16 });
    return Response.json({ choices: [{}] });
  });
  const { execute } = createExecutor({ ...options, allowedProvider: 'openai' });
  expect(await execute({ method: 'account.test', params: { accountPin: opaquePin(options, pin), model } })).toMatchObject({ ok: true });
}));

test('refuses raw, stale, foreign, and non-listed selectors without sending a probe', () => fixture(async ({ options, calls }) => {
  const { execute } = createExecutor(options);
  const accountPin = opaquePin(options, rawPin);
  await expect(execute({ method: 'account.test', params: { accountPin: rawPin } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(execute({ method: 'account.test', params: { accountPin, model: 'tiny' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(execute({ method: 'account.test', params: { accountPin, model: 'unrelated/tiny' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(calls).toHaveLength(0);
  for (const params of [{ accountPin: opaquePin(options, `${provider}/stale`) },
    { accountPin: opaquePin(options, 'unrelated/foreign') }, { accountPin, model: `${provider}/unknown` }]) {
    await expect(execute({ method: 'account.test', params })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  expect(calls.every(({ method, path }) => method === 'GET' && path.endsWith(`&provider=${provider}`))).toBe(true);
}));

test('refuses disabled and ambiguous same-provider native selectors', () => fixture(async ({ options, calls, respond }) => {
  const { execute } = createExecutor(options);
  const action = { method: 'account.test', params: { accountPin: opaquePin(options, rawPin) } } as const;
  respond(() => Response.json({ data: [{ ...models.data[0], on: false }] }));
  await expect(execute(action)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  respond(() => Response.json({ data: [models.data[0], models.data[0]] }));
  await expect(execute(action)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
}));

test('blocks pre-pin dependencies: provider fallbacks, careful quota, remotes, privacy routes and plugins', () => fixture(async ({ options, calls, write }) => {
  const { execute } = createExecutor(options);
  const action = { method: 'account.test', params: { accountPin: opaquePin(options, rawPin) } } as const;
  for (const dependency of [{ fallback: ['group/foreign'] }, { Fallback: ['unrelated/tiny'] },
    { capCareful: true }, { preset: 'remote-magpie' }]) {
    write('providers.json', { providers: [{ id: provider, ...dependency }] });
    await expect(execute(action)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  write('providers.json', configured);
  write('settings.json', { ...settings, redactRouteTo: 'unrelated/tiny' });
  await expect(execute(action)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  write('settings.json', settings);
  write('plugins.json', { plugins: [{ spec: 'fixture-rewriting-plugin' }] });
  await expect(execute(action)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
}));

test('probe reports safe failure text, never an upstream error or response value', () => fixture(async ({ options, respond }) => {
  const { execute } = createExecutor(options);
  for (const status of [200, 503]) {
    respond(({ method }) => method === 'GET' ? Response.json(models) : Response.json({ error: dummyValue }, { status }));
    const result = await execute({ method: 'account.test', params: { accountPin: opaquePin(options, rawPin) } });
    expect(result).toEqual({ ok: false, latencyMs: expect.any(Number), errorText: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain(dummyValue);
  }
}));

test('quota refresh always sends exactly one explicit provider filter', () => fixture(async ({ options, calls, respond }) => {
  const { execute } = createExecutor(options);
  await expect(execute({ method: 'quota.refresh', params: { providerId: 'unrelated' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(execute({ method: 'quota.refresh', params: { providerId: 'x&provider=' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(createExecutor({ ...options, allowedProvider: undefined }).execute({ method: 'quota.refresh', params: {} }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(calls).toHaveLength(0);
  expect(await execute({ method: 'quota.refresh', params: {} })).toEqual({});
  expect(calls.map(({ method, path }) => [method, path])).toEqual([['POST', `/v1/magpie/quotas/refresh?provider=${provider}`]]);
  respond(() => Response.json({ data: [{ provider: 'unrelated' }] }));
  await expect(execute({ method: 'quota.refresh', params: { providerId: provider } })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
}));

test('isolated restriction refuses discovery and tray quota refresh before contacting the gateway', () => fixture(async ({ options, calls, write }) => {
  const { execute } = createExecutor(options);
  const probe = { method: 'account.test', params: { accountPin: opaquePin(options, rawPin) } } as const;
  const refresh = { method: 'quota.refresh', params: {} } as const;
  write('settings.json', {});
  await expect(execute(probe)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(execute(refresh)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  for (const tray of [{ trayUsage: 'unrelated' }, { trayUsages: [''] }]) {
    write('settings.json', { ...settings, ...tray });
    await expect(execute(refresh)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(execute(probe)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  }
  write('settings.json', settings);
  write('settings.json.bak', { noAccountDiscovery: false });
  await expect(execute(probe)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);
}));

test('the real allowlist cannot use a keyed preset or reach the hidden subscription with discovery off', () => fixture(async ({ options, calls }) => {
  const { execute } = createExecutor({ ...options, allowedProvider: 'commandcode-plan', adminKey: dummyValue });
  await expect(execute({ method: 'provider.addApiKey', params: { presetId: 'commandcode', apiKey: dummyValue } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(execute({ method: 'quota.refresh', params: {} })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(execute({ method: 'account.test', params: { accountPin: opaquePin(options, 'commandcode-plan/abcd') } }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);
}));

test('serializes profile deletions, preserves unrelated configuration and reloads the stored map', () => fixture(async ({ options, write, read, calls }) => {
  const keep = { 'codex.model': 'unrelated/tiny', models: { codex: { picks: ['unrelated/tiny'] } } };
  write('profiles.json', { a: { 'codex.model': `${provider}/tiny` }, b: {}, keep });
  const { execute } = createExecutor({ ...options, allowedProvider: undefined });
  const del = (name: string) => execute({ method: 'profile.delete', params: { name } });
  const results = await Promise.allSettled([del('a'), del('missing'), del('b')]);
  expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  expect(results[1]).toMatchObject({ reason: { code: 'NOT_FOUND' } });
  expect(read('profiles.json')).toEqual({ keep });
  expect(read('settings.json')).toEqual(settings);
  expect(read('providers.json')).toEqual(configured);
  expect(statSync(join(options.configDir, 'profiles.json')).mode & 0o777).toBe(0o600);
  expect(readdirSync(options.configDir).some((name) => name.endsWith('.tmp'))).toBe(false);
  await expect(del('a')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(calls).toHaveLength(0);
}));

test('profile deletion refuses a symlink without touching its target', () => fixture(async ({ options, write, read }) => {
  write('independent.json', { fixture: {} });
  symlinkSync(join(options.configDir, 'independent.json'), join(options.configDir, 'profiles.json'));
  await expect(createExecutor({ ...options, allowedProvider: undefined }).execute({ method: 'profile.delete', params: { name: 'fixture' } })).rejects.toMatchObject({ code: 'HOST_ERROR' });
  expect(read('independent.json')).toEqual({ fixture: {} });
}));

test('Codex expiry automation matches native case normalization and retains weekly automation', () => fixture(async ({ options, write, read }) => {
  const accounts = [` ${codexUser.toUpperCase()} `, otherUser];
  const baseline = { codexAutoReset: accounts, fixtureSetting: { keep: 7 } };
  const otherModes = { [otherUser]: 'expiring' };
  write('settings.json', { ...baseline, codexAutoResetOnly: { ...otherModes, [codexUser.toUpperCase()]: 'week' } });
  const { execute } = createExecutor({ ...options, allowedProvider: undefined });
  const update = (enabled: boolean) => execute({ method: 'quota.setAutoReset', params: { accountPin: opaquePin(options, codexPin), enabled } });
  await update(true);
  expect(read('settings.json')).toEqual({ ...baseline, codexAutoResetOnly: otherModes });
  await update(false);
  expect(read('settings.json')).toEqual({ ...baseline, codexAutoResetOnly: { ...otherModes, [codexUser]: 'week' } });
  const ambiguous = { ...baseline, codexAutoResetOnly: { ...otherModes, [codexUser]: 'week', [codexUser.toUpperCase()]: 'expiring' } };
  write('settings.json', ambiguous);
  await expect(update(true)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(read('settings.json')).toEqual(ambiguous);
}));

test('Codex generic reset uses only the explicit key and requires a native reset outcome', () => fixture(async ({ options, calls, respond }) => {
  const accountPin = opaquePin(options, codexPin);
  const { execute } = createExecutor({ ...options, allowedProvider: undefined, adminKey: dummyValue });
  const spend = (window?: string) => execute({ method: 'quota.spendReset', params: { accountPin, window } });
  for (const window of ['5h', 'weekly', 'team']) await expect(spend(window)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(spend('unrecognized')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(createExecutor({ ...options, allowedProvider: undefined }).execute({ method: 'quota.spendReset', params: { accountPin } }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);
  respond(({ method }) => method === 'GET' ? Response.json(codex) : Response.json({ code: 'no_credit' }));
  await expect(spend()).rejects.toMatchObject({ code: 'CONFLICT' });
  respond(({ method }) => method === 'GET' ? Response.json(codex) : Response.json({ code: 'reset', windows: 2 }));
  expect(await spend()).toEqual({ ok: true });
  expect(calls[0]?.headers.has('Authorization')).toBe(false);
  expect(calls[1]?.path).toBe(`/v1/magpie/quotas/codex-reset?${new URLSearchParams({ user: codexUser })}`);
  expect(calls[1]?.headers.get('Authorization')).toBe(`Bearer ${dummyValue}`);
  expect(calls.map(({ method }) => method)).toEqual(['GET', 'POST', 'GET', 'POST']);
}));

test('unsupported business writes do not mutate local state, route groups, or call the host', () => fixture(async ({ options, calls, write, read }) => {
  const accountPin = opaquePin(options, rawPin);
  const { execute } = createExecutor({ ...options, adminKey: dummyValue });
  const existing = { ...configured, groups: [{ id: 'mixed', members: ['unrelated/tiny', `${provider}/tiny`] }] };
  const profiles = { preset: { 'codex.model': 'unrelated/tiny' } };
  write('providers.json', existing);
  write('profiles.json', profiles);
  const params = { groupId: 'mixed', strategy: 'order', rules: [], members: [{ target: `${provider}/tiny`, pinnedAccountPin: accountPin, enabled: true }] };
  const blocked: Action[] = [
    { method: 'agent.setModel', params: { agentId: 'codex', model: `${provider}/tiny`, slotId: 'subagent' } },
    { method: 'agent.setEffort', params: { agentId: 'codex', effort: 'high' } },
    { method: 'agent.setServiceTier', params: { agentId: 'codex', tier: 'priority' } },
    { method: 'profile.apply', params: { name: 'preset' } },
    { method: 'profile.saveCurrent', params: { name: 'preset' } },
    { method: 'profile.delete', params: { name: 'preset' } },
    { method: 'seat.unrest', params: { restKey: accountPin } },
    { method: 'group.create', params: { kind: 'blank' } },
    { method: 'group.create', params: { kind: 'steady' } },
    { method: 'group.update', params },
    { method: 'group.delete', params: { groupId: 'mixed' } },
    { method: 'account.checkin', params: {} },
    { method: 'account.checkin', params: { accountPin } },
    { method: 'provider.setPoolAndPolicy', params: { providerId: provider, limitRestOff: true } },
    { method: 'account.update', params: { accountPin, alias: 'new', enabled: false } },
    { method: 'provider.addApiKey', params: { presetId: provider, apiKey: dummyValue } },
    { method: 'quota.setAutoReset', params: { accountPin, enabled: true } },
    { method: 'quota.spendReset', params: { accountPin } },
  ];
  for (const action of blocked) await expect(execute(action)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(createExecutor({ ...options, allowedProvider: undefined, adminKey: dummyValue })
    .execute({ method: 'agent.setServiceTier', params: { agentId: 'codex', tier: 'priority' } }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(execute({ method: 'state.getNow', params: {} })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(read('providers.json')).toEqual(existing);
  expect(read('profiles.json')).toEqual(profiles);
  expect(read('settings.json')).toEqual(settings);
  expect(calls).toHaveLength(0);
}));

const admin = '/v1/magpie/admin';
const accountList = '/v1/magpie/accounts?models=1';
const unsupported = () => Response.json({ error: dummyValue }, { status: 501 });
const unrestricted = (options: HostOptions) => ({ ...options, allowedProvider: undefined, adminKey: dummyValue });
type Row = Record<string, unknown>;

test('unrestricted group template, update and delete use the native Admin wire and preserve omitted fields', () => fixture(async ({ options, calls, respond }) => {
  let groups: Row[] = [];
  const state = () => ({ groups, models: [{ id: `${provider}/tiny` }, { id: 'unrelated/tiny' }, { id: 'unrelated/classify' }], deciders: [],
    templates: [{ kind: 'steady', group: { members: [`${provider}/tiny`, 'unrelated/tiny'] } }] });
  respond(({ path, body }) => {
    switch (path) {
      case `${admin}/routing-groups`: return Response.json(state());
      case `${admin}/routing-groups/template`:
        groups = [{ id: 'steady', name: 'Fixture', template: 'steady', members: [`${provider}/tiny`, 'unrelated/tiny'], note: 'keep', keys: ['fixture-id'] }];
        return Response.json(state());
      case `${accountList}&provider=${provider}`: return Response.json({ data: [models.data[0]] });
      case `${admin}/routing-groups/update`: groups = [{ ...groups[0], ...body as Row }]; return Response.json(state());
      case `${admin}/routing-groups/delete`: groups = []; return Response.json(state());
      default: return unsupported();
    }
  });
  const { execute } = createExecutor(unrestricted(options));
  await execute({ method: 'group.create', params: { kind: 'steady', name: 'Fixture' } });
  expect(groups[0]?.id).toBe('steady');
  const rule = { id: 'mobile-fixture', enabled: true, minContextTokens: 1000, reasoning: 'high', hasImage: true, intent: 'review tests', agentId: 'codex', targetModel: `${provider}/tiny` };
  await execute({ method: 'group.update', params: { groupId: 'steady', name: 'New label', strategy: 'weight', classifierModel: 'unrelated/classify',
    intentSureThreshold: 0, rules: [rule], members: [
      { target: `${provider}/tiny`, pinnedAccountPin: opaquePin(options, rawPin), enabled: true, weight: 4 },
      { target: 'unrelated/tiny', enabled: false },
    ] } });
  const write = calls.find((call) => call.path === `${admin}/routing-groups/update`);
  const pinned = `${provider}/tiny#${models.data[0]!.id}`;
  expect(write?.body).toEqual({ id: 'steady', name: 'New label', routing: 'weight', classifier: 'unrelated/classify', intentSure: 0,
    members: [pinned, 'unrelated/tiny'], off: ['unrelated/tiny'], weights: { [pinned]: 4 },
    rules: [{ use: pinned, intent: 'review tests', tokens: 1000, images: true, effort: 'high', agents: ['codex'] }] });
  expect(groups[0]).toMatchObject({ note: 'keep', keys: ['fixture-id'] });
  await execute({ method: 'group.delete', params: { groupId: 'steady' } });
  expect(groups).toEqual([]);
  expect(calls.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body]).filter(([path]) => path !== `${admin}/routing-groups/update`))
    .toEqual([[`${admin}/routing-groups/template`, { kind: 'steady', name: 'Fixture' }], [`${admin}/routing-groups/delete`, { id: 'steady' }]]);
  for (const call of calls) {
    expect(call.headers.get('Authorization')).toBe(call.path.startsWith(admin) ? `Bearer ${dummyValue}` : null);
    expect(call.headers.has('Origin')).toBe(false);
  }
}));

test('group writes fail before mutation when requested state cannot round-trip', () => fixture(async ({ options, calls, respond }) => {
  const { execute } = createExecutor(unrestricted(options));
  await expect(execute({ method: 'group.create', params: { kind: 'blank' } })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  const target = `${provider}/tiny`;
  let current: Row = { id: 'example', ref: 'group/example', members: [target] };
  respond(({ path }) => path === `${admin}/routing-groups` ? Response.json({ groups: [current], models: [{ id: target }] }) :
    path === `${accountList}&provider=${provider}` ? Response.json({ data: [models.data[0]] }) : unsupported());
  const group: ActionParams<'group.update'> = { groupId: 'example', strategy: 'order', members: [{ target, enabled: true }], rules: [] };
  const update = (params: Partial<typeof group>) => execute({ method: 'group.update', params: { ...group, ...params } });
  const rule = { id: '1', targetModel: target, hasImage: true, enabled: true };
  await expect(update({ strategy: 'unknown' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(update({ members: [{ target: 'unrelated/unknown', enabled: true }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(execute({ method: 'group.update', params: { ...group, members: [{ target, enabled: true, pinnedAccountPin: opaquePin(options, 'unrelated/foreign') }] } }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(update({ rules: [{ ...rule, enabled: false }] })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(update({ rules: [{ ...rule, hasImage: false }] })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  current = { ...current, rules: [{ use: target, time: { from: '14:00', to: '16:00' } }] };
  await expect(update({})).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
}));

test('account edits validate a live disabled key and send only its fingerprint to Admin', () => fixture(async ({ options, calls, respond }) => {
  const ref = models.data[0]!.id;
  const state = { providers: [{ id: provider, keyList: [{ id: ref, name: '', on: false }] }] };
  const key = state.providers[0]!.keyList[0]!;
  respond(({ path }) => {
    if (path === accountList) return Response.json({ data: [{ ...models.data[0], on: key.on }] });
    if (path === `${admin}/providers`) return Response.json(state);
    if (path === `${admin}/keys/rename`) { key.name = 'Fixture key'; return Response.json(state); }
    if (path === `${admin}/keys/on`) { key.on = true; return Response.json(state); }
    return unsupported();
  });
  const accountPin = opaquePin(options, rawPin);
  await expect(createExecutor({ ...options, allowedProvider: undefined }).execute({ method: 'account.update', params: { accountPin, enabled: true } }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);
  await createExecutor(unrestricted(options)).execute({ method: 'account.update', params: { accountPin, enabled: true, alias: 'Fixture key' } });
  expect(key).toEqual({ id: ref, on: true, name: 'Fixture key' });
  expect(calls.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body])).toEqual([
    [`${admin}/keys/rename`, { id: provider, ref, name: 'Fixture key' }], [`${admin}/keys/on`, { id: provider, ref }],
  ]);
}));

test('account switches require the Admin gateway even when browser access is configured', () => fixture(async ({ options, calls, write, respond }) => {
  write('web-page.json', { mode: 'local', port: Number(new URL(options.gatewayUrl).port), key: dummyValue });
  const key = { id: models.data[0]!.id, on: true };
  const login = { ...codex.data[0]!, on: true };
  const other = { ...login, id: 'other', pin: 'codex/other', user: otherUser };
  const providers = [{ id: 'codex', account: { agent: 'codex' } }, { id: provider, keyList: [key] }];
  let saveLogin = true;
  let adminAllowed = false;
  respond(({ path, headers, body }) => {
    expect(headers.has('cookie')).toBe(false);
    if (path.startsWith(admin)) expect(headers.get('authorization')).toBe(`Bearer ${dummyValue}`);
    if (path === `${admin}/providers`) return Response.json({ providers }, { status: adminAllowed ? 200 : 403 });
    if (path === accountList || path === `${accountList}&provider=codex`) return Response.json({ data: [login, other, { ...models.data[0], on: key.on }] });
    if (path === `${admin}/login/off` || path === `${admin}/login/on`) {
      expect(body).toEqual({ agent: 'codex', user: codexUser });
      if (saveLogin) login.on = path.endsWith('/on');
    } else if (path === `${admin}/keys/off` || path === `${admin}/keys/on`) {
      expect(body).toEqual({ id: provider, ref: key.id });
      key.on = path.endsWith('/on');
    } else return unsupported();
    return Response.json({ providers });
  });
  const action = (pin: string, enabled: boolean) => ({
    method: 'account.update' as const, params: { accountPin: opaquePin(options, pin), enabled },
  });
  await expect(createExecutor({ ...options, allowedProvider: undefined }).execute(action(codexPin, false)))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);

  const { execute } = createExecutor(unrestricted(options));
  await expect(execute(action(codexPin, false))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(calls.map(call => call.path)).toEqual([`${admin}/providers`]);
  adminAllowed = true;
  for (const pin of [codexPin, rawPin]) {
    await execute(action(pin, false));
    await execute(action(pin, false));
    expect(other.on).toBe(true);
    await execute(action(pin, true));
  }
  expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual([
    `${admin}/login/off`, `${admin}/login/on`, `${admin}/keys/off`, `${admin}/keys/on`,
  ]);
  saveLogin = false;
  await expect(execute(action(codexPin, false))).rejects.toMatchObject({ code: 'HOST_ERROR' });
  expect(calls.every(call => call.path.startsWith('/v1/'))).toBe(true);
}));

test('signed-in account alias and toggle preserve the exact user and detect partial failure', () => fixture(async ({ options, calls, respond }) => {
  const config = { id: 'codex', account: { agent: 'codex' }, accountNames: {} as Row };
  let on = true;
  let fail = false;
  respond(({ path }) => {
    if (path === accountList || path === `${accountList}&provider=codex`) return Response.json({ data: [{ ...codex.data[0], on }] });
    if (path === `${admin}/provider/accountname`) config.accountNames[codexUser] = 'Fixture Plan';
    if (path === `${admin}/login/off`) {
      if (fail) return Response.json({ error: dummyValue }, { status: 503 });
      on = false;
    }
    return Response.json({ providers: [config] });
  });
  const { execute } = createExecutor(unrestricted(options));
  const accountPin = opaquePin(options, codexPin);
  const update = () => execute({ method: 'account.update', params: { accountPin, alias: 'Fixture  Plan', enabled: false } });
  fail = true;
  await expect(update()).rejects.toMatchObject({ code: 'HOST_ERROR', message: expect.stringContaining('部分') });
  expect(config.accountNames).toEqual({ [codexUser]: 'Fixture Plan' });
  expect(on).toBe(true);
  fail = false;
  await update();
  expect(on).toBe(false);
  expect(calls.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body])).toEqual([
    [`${admin}/provider/accountname`, { id: 'codex', account: codexUser, alias: 'Fixture Plan' }],
    [`${admin}/login/off`, { agent: 'codex', user: codexUser }], [`${admin}/login/off`, { agent: 'codex', user: codexUser }],
  ]);
}));

test('pool changes use native single-field endpoints and commit valid compound policy in one file replacement', () => fixture(async ({ options, calls, write, read, respond }) => {
  const key = 'fixture-only-weight-key';
  const ref = createHash('sha256').update(key).digest('hex').slice(0, 10);
  const pin = `${provider}/${ref}`;
  const row = { id: provider, routing: 'order', keyList: [{ id: ref, weight: 1 }] };
  const raw = { providers: [{ id: provider, key, chat: 'https://fixture.invalid', restCap: 5 }, { id: 'unrelated', sentinel: { keep: true } }] };
  write('providers.json', raw);
  respond(({ path }) => {
    if (path === `${accountList}&provider=${provider}`) return Response.json({ data: [{ provider, id: ref, pin, kind: 'key', on: true }] });
    if (path === `${admin}/provider/route`) row.routing = '';
    if (path === `${admin}/keys/weight`) row.keyList[0]!.weight = 3;
    return Response.json({ providers: [row] });
  });
  const { execute } = createExecutor(unrestricted(options));
  const accountPin = opaquePin(options, pin);
  const pool = (params: Omit<ActionParams<'provider.setPoolAndPolicy'>, 'providerId'>) => execute({ method: 'provider.setPoolAndPolicy', params: { providerId: provider, ...params } });
  await pool({ poolStrategy: 'smart' });
  await pool({ accountWeights: { [accountPin]: 3 } });
  expect(calls.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body])).toEqual([
    [`${admin}/provider/route`, { id: provider, routing: '' }], [`${admin}/keys/weight`, { id: provider, ref, weight: 3 }],
  ]);
  const before = statSync(join(options.configDir, 'providers.json')).ino;
  await expect(pool({ poolStrategy: 'weight', limitRestOff: true, accountWeights: { [accountPin]: 3, [opaquePin(options, 'unrelated/foreign')]: 4 } }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(read('providers.json')).toEqual(raw);
  await pool({ poolStrategy: 'weight', limitRestOff: true, restCapOff: true, accountWeights: { [accountPin]: 4 } });
  expect(statSync(join(options.configDir, 'providers.json')).ino).not.toBe(before);
  expect(read('providers.json')).toEqual({ providers: [{ ...raw.providers[0], restCap: -1, limitRestOff: true, routing: 'weight', keyWeight: 4 }, raw.providers[1]] });
  await pool({ limitRestOff: false, restCapOff: false });
  expect(read('providers.json')).toEqual({ providers: [{ id: provider, key, chat: 'https://fixture.invalid', routing: 'weight', keyWeight: 4 }, raw.providers[1]] });
  write('providers.json', raw);
  await pool({ restCapOff: false });
  expect(read('providers.json')).toEqual(raw); // don't remove a positive, custom cap
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(2);
}));

test('first policy write creates only the discovered subscription override', () => fixture(async ({ options, write, read, respond }) => {
  const id = 'commandcode-plan';
  let account: { agent: string } | undefined;
  respond(() => Response.json({ providers: [{ id, account }] }));
  const { execute } = createExecutor(unrestricted(options));
  const pool = (params: Omit<ActionParams<'provider.setPoolAndPolicy'>, 'providerId'>) => execute({ method: 'provider.setPoolAndPolicy', params: { providerId: id, ...params } });
  const unrelated = { id: provider, sentinel: 'preserve' };
  write('providers.json', { providers: [unrelated] });
  await expect(pool({ limitRestOff: true })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  account = { agent: id };
  await pool({ limitRestOff: true });
  expect(read('providers.json')).toEqual({ providers: [unrelated, { id, limitRestOff: true }] });
  await pool({ restCapOff: true });
  expect(read('providers.json')).toEqual({ providers: [unrelated, { id, limitRestOff: true, restCap: -1 }] });
  await pool({ limitRestOff: false, restCapOff: false });
  expect(read('providers.json')).toEqual({ providers: [unrelated, { id }] });
  rmSync(join(options.configDir, 'providers.json'));
  await pool({ limitRestOff: false });
  expect(existsSync(join(options.configDir, 'providers.json'))).toBe(false);
  await pool({ restCapOff: true });
  expect(read('providers.json')).toEqual({ providers: [{ id, restCap: -1 }] });
}));

test('keyed preset addition sends a single native JSON key, verifies a new ID, and aliases only that key', () => fixture(async ({ options, calls, respond }) => {
  const id = 'fixture-preset';
  const apiKey = 'fake-vendor-key-not-a-real-secret';
  const ref = createHash('sha256').update(apiKey).digest('hex').slice(0, 10);
  const keyList = [{ id: ref, name: '', on: true }];
  const preset = { id, kind: 'vendor', chat: 'https://fixture.invalid/v1' };
  const current = { id, preset: id, keyList: [] };
  const added = { id: `${id}-2`, preset: id, keyList };
  let providers: Row[] = [current];
  respond(({ path }) => {
    if (path === `${admin}/provider/save`) providers = [current, added];
    if (path === `${admin}/keys/rename`) keyList[0]!.name = 'New key';
    return Response.json({ providers, presets: [preset, { id: 'custom-oauth', noKey: true }] });
  });
  const { execute } = createExecutor(unrestricted(options));
  const add = (key: string) => execute({ method: 'provider.addApiKey', params: { presetId: id, apiKey: key, alias: 'New key' } });
  await expect(add(`${apiKey};other-key`)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(calls).toHaveLength(0);
  await expect(execute({ method: 'provider.addApiKey', params: { presetId: 'custom-oauth', apiKey } })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(add(apiKey)).resolves.toEqual({ ok: true });
  expect(providers).toEqual([current, added]);
  expect(keyList[0]?.name).toBe('New key');
  await expect(add(apiKey)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(calls.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body])).toEqual([
    [`${admin}/provider/save`, { new: true, preset: id, key: apiKey }],
    [`${admin}/keys/rename`, { id: added.id, ref, name: 'New key' }],
  ]);
  expect(calls.filter(({ path }) => path !== `${admin}/provider/save`).every(({ body }) => !JSON.stringify(body ?? '').includes(apiKey))).toBe(true);
}));

async function fakeCli(options: HostOptions, run: (f: { config: HostOptions; argv: () => string[] }) => Promise<void>): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), 'magpie-cli-fixture-'));
  try {
    const data = join(base, 'data');
    mkdirSync(data);
    const exe = join(base, 'magpie');
    writeFileSync(join(base, '.portable'), '');
    writeFileSync(exe, `#!/bin/sh
set -eu
data="\${0%/*}/data"
printf '%s\\n' "$@" > "$data/argv"
if [ -n "\${MAGPIE_MOBILE_ADMIN_KEY:-}" ]; then exit 4; fi
case "$1" in
  save) printf '%s\\n' '{"Fixture profile":{"codex.model":"fixture-provider/tiny"}}' > "$data/profiles.json" ;;
  use) printf '%s\\n' "$2" > "$data/applied" ;;
  accounts) /bin/cat "$data/checkin-fixture.json" ;;
  codex) if [ "\${3:-}" = low ]; then printf '%s\\n' '${dummyValue}' >&2; exit 7; fi ;;
esac
`, { mode: 0o700 });
    await run({ config: { ...unrestricted(options), configDir: data, exe }, argv: () => readFileSync(join(data, 'argv'), 'utf8').trimEnd().split('\n') });
  } finally { rmSync(base, { recursive: true, force: true }); }
}

test('native CLI adapter uses explicit model and effort fields, profile verbs and the matching fixture config', () => fixture(async ({ options, calls }) => fakeCli(options, async ({ config, argv }) => {
  const { execute } = createExecutor(config);
  const set = (params: ActionParams<'agent.setModel'>) => execute({ method: 'agent.setModel', params });
  await set({ agentId: 'codex', model: `${provider}/tiny` });
  expect(argv()).toEqual(['codex', 'model', `magpie/${provider}/tiny`]);
  await set({ agentId: 'codex', slotId: 'subagent_model', model: 'same' });
  expect(argv()).toEqual(['codex', 'subagent_model', 'lead']);
  await set({ agentId: 'codex', slotId: 'subagent_model', model: '' });
  expect(argv()).toEqual(['codex', 'subagent_model', 'default']);
  await set({ agentId: 'codex', model: '' });
  expect(argv()).toEqual(['codex', 'default']);
  await execute({ method: 'agent.setEffort', params: { agentId: 'claude', slotId: 'opus', effort: 'high' } });
  expect(argv()).toEqual(['claude', 'opus_effort', 'high']);
  await expect(execute({ method: 'agent.setEffort', params: { agentId: 'codex', effort: 'low' } })).rejects.toMatchObject({ code: 'HOST_ERROR', message: expect.not.stringContaining(dummyValue) });
  await expect(execute({ method: 'agent.setEffort', params: { agentId: 'codex', effort: 'on' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  const name = 'Fixture profile';
  await expect(execute({ method: 'profile.apply', params: { name } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await execute({ method: 'profile.saveCurrent', params: { name } });
  expect(argv()).toEqual(['save', name]);
  await expect(execute({ method: 'profile.saveCurrent', params: { name } })).rejects.toMatchObject({ code: 'CONFLICT' });
  await execute({ method: 'profile.apply', params: { name } });
  expect(argv()).toEqual(['use', name]);
  expect(readFileSync(join(config.configDir, 'applied'), 'utf8')).toBe(`${name}\n`);
  expect(calls.map(call => call.path)).toEqual(Array(3).fill('/mcp/magpie/settings'));
})));

test('eligible Agent model and effort writes go through settings MCP without CLI replay', () => fixture(async ({ options, respond, calls }) => {
  const path = '/mcp/magpie/settings';
  const agent = { id: 'codex', wired: true, fields: [{ key: 'model', settable: true }, { key: 'effort', settable: true }] };
  let save = true;
  respond(({ path: asked, body }) => {
    expect(asked).toBe(path);
    const { params } = body as { params: { name: string; arguments: Row } };
    const answer = params.name === 'get_config'
      ? { agents: [agent] }
      : { agent: params.arguments.agent, field: params.arguments.field, now: params.arguments.value };
    const isError = !save && params.name === 'set_agent_model';
    return Response.json({ jsonrpc: '2.0', id: 1, result: {
      isError, content: [{ type: 'text', text: isError ? dummyValue : JSON.stringify(answer) }],
    } });
  });
  const { execute } = createExecutor({ ...unrestricted(options), exe: '/missing-fixture-cli' });
  await execute({ method: 'agent.setModel', params: { agentId: 'codex', model: `${provider}/tiny` } });
  const level = { method: 'agent.setEffort', params: { agentId: 'codex', effort: 'high' } } as const;
  await execute(level);
  save = false;
  await expect(execute(level)).rejects.toMatchObject({ code: 'HOST_ERROR', message: expect.not.stringContaining(dummyValue) });
  const writes = calls.map(call => (call.body as { params: Row }).params).filter(params => params.name === 'set_agent_model');
  expect(writes.map(params => params.arguments)).toEqual([
    { agent: 'codex', field: 'model', value: `${provider}/tiny` },
    { agent: 'codex', field: 'effort', value: 'high' },
    { agent: 'codex', field: 'effort', value: 'high' },
  ]);
}));

test('CLI refuses mismatched config, helper flags and unknown fields without starting the process', () => fixture(async ({ options }) => fakeCli(options, async ({ config }) => {
  const { execute } = createExecutor(config);
  for (const name of ['--help', 'help']) await expect(execute({ method: 'profile.saveCurrent', params: { name } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(execute({ method: 'agent.setModel', params: { agentId: 'serve', model: `${provider}/tiny` } })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(execute({ method: 'agent.setModel', params: { agentId: 'codex', slotId: 'provider', model: `${provider}/tiny` } })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(execute({ method: 'agent.setModel', params: { agentId: 'codex', model: '--help' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(createExecutor({ ...config, configDir: options.configDir }).execute({ method: 'agent.setModel', params: { agentId: 'codex', model: `${provider}/tiny` } }))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(existsSync(join(config.configDir, 'argv'))).toBe(false);
})));

test('only explicit unrestricted all-account check-in runs the native check-in and validates its receipt', () => fixture(async ({ options, calls }) => fakeCli(options, async ({ config, argv }) => {
  const { execute } = createExecutor(config);
  await expect(execute({ method: 'account.checkin', params: { accountPin: opaquePin(config, rawPin) } })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(createExecutor({ ...config, allowedProvider: 'commandcode-plan' }).execute({ method: 'account.checkin', params: {} })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(existsSync(join(config.configDir, 'argv'))).toBe(false);
  const invoke = () => execute({ method: 'account.checkin', params: {} });
  const receipt = (values: unknown[]) => writeFileSync(join(config.configDir, 'checkin-fixture.json'), JSON.stringify(values));
  receipt([]);
  await expect(invoke()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  receipt([{ outcome: 'claimed' }, { outcome: 'captcha', user: dummyValue }]);
  await expect(invoke()).rejects.toMatchObject({ code: 'HOST_ERROR', message: expect.not.stringContaining(dummyValue) });
  receipt([{ outcome: 'claimed', user: dummyValue }, { outcome: 'done' }]);
  expect(await invoke()).toEqual({ ok: true });
  expect(argv()).toEqual(['accounts', 'checkin', '--json']);
  expect(calls).toHaveLength(0);
})));
