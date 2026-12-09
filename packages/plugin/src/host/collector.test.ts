import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotSchema, traceBatchSchema } from '@magpie-mobile/protocol';
import { inspect } from '../bot/monitor';
import { defaultBotConfig } from '../bot/store';
import { opaquePin } from './access';
import type { HostOptions } from './access';
import { createCollector } from './collector';
import { createSubscriptionReader } from './subscriptions';
import { createMagpieHost } from './index';

const command = 'commandcode-plan';
const commandUser = 'fixture-command@example.invalid';
const commandPin = `${command}/581fe38c836451de`;
const commandModel = `${command}/small`;
const codexUser = 'fixture-codex@example.invalid';
const codexPin = 'codex/abab121212121212';
const templatesPath = '/v1/magpie/admin/routing-groups';
const fixtureAdmin = 'fixture-admin-value-never-export';
const privateValues = ['FIXTURE_FIRST_PROMPT', 'FIXTURE_VENDOR_ERROR', 'FIXTURE_HOME', 'FIXTURE_SESSION_ID', 'FIXTURE_CHECKIN_MESSAGE', 'sk-fixture-never-export', fixtureAdmin];
const mac = { macId: 'fixture-mac-0000000000', hostname: 'Fixture Mac', magpieVersion: '0.1-fixture', gatewayPort: 43210 };
const at = new Date(Date.now() - 30_000).toISOString();
const until = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const commandSeat = `${command}@${commandUser}`;
const codexSeat = `codex@${codexUser}`;
const keptRest = { why: 'quota', status: 429, until, key: `${commandSeat}/small`, model: 'small', error: privateValues[1] };
const candidates = [
  { id: commandSeat, provider: command, who: commandUser, kind: 'account', model: 'small' },
  { id: codexSeat, provider: 'codex', who: codexUser, kind: 'account', model: 'large' },
];
const baseRoute = { id: 1, time: at, agent: 'codex', session: privateValues[3], model: commandModel, provider: command,
  folder: `/Users/${privateValues[2]}/work/demo`, done: true, status: 200, tokens: 170, out: 20, ms: 201, ttft: 80,
  title: privateValues[0], statusText: privateValues[1], callerKeyName: privateValues[5], served: 'large-1',
  order: candidates, left: [{ ...candidates[1], rest: { ...keptRest, key: codexSeat, model: '' } }],
  tries: [
    { id: commandSeat, model: 'small', done: true, status: 429, start: at, fail: 'quota', ms: 12, error: privateValues[1], rest: keptRest },
    { id: codexSeat, model: 'large', done: true, status: 200, ms: 189, tierServed: 'ultrafast' },
  ],
  usage: [{ provider: 'codex', model: 'large', in: 100, out: 20, cache_read: 40, cache_write: 10 }],
  prompt: { window: 9000, tokens: 150, parts: [
    { kind: 'system', tokens: 10, items: [{ name: privateValues[0], tokens: 10 }] },
    { kind: 'tools', tokens: 15 }, { kind: 'memory', tokens: 5 }, { kind: 'chat', tokens: 100 }, { kind: 'results', tokens: 20 },
  ] },
  masked: { n: 3, key: privateValues[5] },
  rule: { n: 1, classified: { intent: 'quick fix', intents: ['quick fix', 'research'], error: privateValues[1], said: privateValues[0] } },
};
const concurrency = { object: 'concurrency', data: { [codexSeat]: { busy: 2, limit: 4, waiting: 0 } }, requests: 1,
  active: [{ id: 1, agent: 'codex', session: privateValues[3], started: at, model: commandModel }] };
const cacheFile = { version: mac.magpieVersion, providers: {
  providers: [{ id: command, name: 'Command Code Plan', routing: 'weight', account: { agent: 'plugin', user: commandUser, logins: [{ agent: `plugin:${command}`, user: commandUser, on: true }] },
    accountNames: { [commandUser]: 'Work seat' }, models: [{ id: 'small', on: true, efforts: ['low', 'high'], system: privateValues[0] }] }],
  presets: [{ id: 'openai', name: 'OpenAI' }, { id: 'ollama', name: 'Ollama', noKey: true }],
  plugins: [{ id: command, pid: command, name: 'Command Code Plan', methods: [{ type: 'oauth' }] }],
} };
const traceResponse = { object: 'trace', pid: 42, routes: [baseRoute], lifted: { [codexSeat]: new Date(Date.now() - 10_000).toISOString() } };

async function isolated(run: (ctx: { options: HostOptions; calls: string[]; put: (path: string, data: unknown) => Promise<void>;
  respond: (path: string, data: unknown, status?: number) => void }) => Promise<void>) {
  const configDir = await mkdtemp(join(tmpdir(), 'magpie-collector-'));
  const calls: string[] = [];
  const replies = new Map<string, { data: unknown; status: number }>();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const { pathname, search } = new URL(request.url);
    const path = `${pathname}${search}`;
    calls.push(`${request.method} ${path}`);
    const auth = request.headers.get('authorization');
    if (path === templatesPath ? auth !== `Bearer ${fixtureAdmin}` || ['origin', 'sec-fetch-site', 'sec-fetch-mode'].some((h) => request.headers.has(h)) : auth !== null) {
      return Response.json({ error: privateValues[1] }, { status: 401 });
    }
    const response = replies.get(path);
    return response && request.method === 'GET' ? Response.json(response.data, { status: response.status }) : Response.json({ error: privateValues[1] }, { status: 501 });
  } });
  const put = (path: string, data: unknown) => writeFile(join(configDir, path), JSON.stringify(data));
  const respond = (path: string, data: unknown, status = 200) => { replies.set(path, { data, status }); };
  try {
    await mkdir(join(configDir, 'cache'));
    await put('cache/providers-state.json', cacheFile);
    await put('logins.json', [
      { id: commandPin.split('/')[1], agent: command, user: commandUser, auth: privateValues[5] },
      { agent: `plugin:${command}`, user: commandUser, home: `${command}#seat1`, auth: privateValues[5] },
      { id: codexPin.split('/')[1], agent: 'codex', user: codexUser, lapsed: privateValues[1] },
    ]);
    await put('providers.json', { providers: [{ id: command, routing: 'weight', limitRestOff: true, restCap: -1, accountWeights: { [commandUser]: 2 } }], groups: [{ id: 'work', name: 'Work', members: [`${commandModel}#${commandPin.split('/')[1]}`],
      classifier: commandModel, intentSure: 0.6, rules: [{ use: commandModel, tokens: 100, images: true, intent: 'quick fix', agents: ['codex'] }] }] });
    respond('/v1/magpie/trace', traceResponse);
    respond('/v1/magpie/concurrency', concurrency);
    for (const period of ['today', '7d', '30d', 'all']) respond(`/v1/magpie/usage?period=${period}`, {
      period, calls: 0, errors: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0, unpriced: 0,
      bucket: period === '7d' || period === '30d' ? 'day' : 'hour', series: [], models: [], agents: [], sessions: [],
    });
    await run({ options: { configDir, gatewayUrl: server.url.origin, pinSalt: 'collector-test-salt' }, calls, put, respond });
  } finally {
    await server.stop(true);
    await rm(configDir, { recursive: true, force: true });
  }
}

function noPrivateValues(value: unknown) {
  const wire = JSON.stringify(value);
  for (const sensitive of [...privateValues, commandPin, codexPin, 'seat1']) expect(wire).not.toContain(sensitive);
}

test('collector emits only sanitized, protocol-valid live and cached projections', () => isolated(async ({ options, respond, put, calls }) => {
  respond('/v1/magpie/accounts?models=1', { object: 'list', data: [
    { provider: command, id: commandPin.split('/')[1], pin: commandPin, user: commandUser, label: 'Work seat', kind: 'account', on: true, models: ['small'] },
    { provider: 'codex', id: codexPin.split('/')[1], pin: codexPin, user: codexUser, label: codexUser, kind: 'account', on: true, models: ['large'] },
    { provider: 'openai', id: '0123456789', pin: 'openai/0123456789', label: 'sk-f…port', kind: 'key', on: true, models: ['gpt-5'] },
  ] });
  respond('/v1/magpie/agent-models', { agents: { codex: { model: commandModel } } });
  respond('/v1/magpie/quotas?kept=1', { object: 'list', data: [
    { provider: command, kind: 'subscription', user: commandUser, plan: 'Plan', error: privateValues[1], windows: [
      { name: 'Weekly', used: 24.5, display: '25 / 100', resetsAt: until }, { name: 'Info', text: true, used: 0, display: 'Per model', aside: true },
      { name: 'Wallet', balance: 10, used: 0, display: '10 credits' }, { name: 'No percentage' },
    ] },
    { provider: 'codex', kind: 'subscription', user: codexUser, windows: [], resets: { count: 2, team: true, byWindow: true, weekly: 2, until, each: [{ id: privateValues[5], window: 'week', until }] } },
    { provider: 'codex', kind: 'subscription', user: codexUser, from: 'other machine', windows: [{ name: 'must-not-match', used: 100 }] },
  ] });
  await put('settings.json', { sessionReads: { asked: true, all: true }, codexServiceTier: 'priority', codexSubagentModel: 'lead', codexAutoReset: [codexUser] });
  await put('plugin-checkin.json', { [`${command}|${command}#seat1`]: { outcome: 'claimed', streak: 2, until, msg: privateValues[4] } });
  await put('profiles.json', { Fixture: { 'codex.model': commandModel, library: { instructions: privateValues[0] } } });
  await put('cache/agents-state.json', { version: mac.magpieVersion, state: {
    agents: [{ id: 'codex', name: 'Codex', wired: true, stale: 1, fields: [{ key: 'model', label: 'model', value: commandModel, list: 1 },
      { key: 'effort', value: 'high', options: [{ value: 'low' }, { value: 'high' }] }] }], options: [{ value: commandModel, ref: commandModel, fastFor: 'codex', ultraOk: true, note: codexUser }],
    optionLists: [[0]], profiles: [{ name: 'Fixture', inUse: true }],
  } });
  const host = createCollector(options);
  const state = snapshotSchema.parse(await host.collect(mac, 1));
  expect(state.agents[0]).toMatchObject({ id: 'codex', currentModel: commandModel, installed: true, connected: true, effort: 'high', supportedEfforts: ['low', 'high'],
    serviceTier: 'priority', supportedServiceTiers: ['priority', 'ultrafast'], availableModels: [commandModel], requiresRestart: true,
    extraSlots: [expect.objectContaining({ slotId: 'subagent_model', currentModel: '', allowSameAsMain: true })] });
  expect(state.profiles).toEqual([{ name: 'Fixture', active: true }]);
  expect(state.recentSessions[0]).toMatchObject({ title: '', projectFolder: 'work/demo', activeState: 'running', totalTokens: 170,
    costUsd: 0, costComplete: false });
  expect(state.providers[0]).toMatchObject({ providerId: command, poolStrategy: 'weight', limitRestOff: true, restCapOff: true, accountCount: 1 });
  expect(state.routingGroups[0]).toMatchObject({ id: 'work', intentSureThreshold: 0.6, members: [expect.objectContaining({ target: commandModel, pinnedAccountLabel: `Work seat (${commandUser})`, pinnedAccountPin: opaquePin(options, commandPin) })],
    rules: [expect.objectContaining({ id: '1', targetModel: commandModel, intent: 'quick fix', hasImage: true, minContextTokens: 100 })] });
  expect(state.providerPresets.map((p) => [p.id, p.authKind])).toEqual([['openai', 'api_key'], [command, 'browser_oauth_mac_only']]);
  expect(state.quotas[0]).toMatchObject({ accountPin: opaquePin(options, commandPin), displayLabel: 'Work seat', accountHint: commandUser, weight: 2,
    checkin: { enabled: true, checkedInToday: true, streakDays: 2, lastMessage: '已签到' } });
  expect(state.quotas[0]?.windows.map((w) => w.usedPercent)).toEqual([24.5, undefined, undefined, undefined]);
  expect(state.quotas[0]?.windows[0]?.displayText).toBe('25 / 100');
  expect(state.quotas[0]?.windows[1]?.aside).toBe(true);
  expect(state.quotas[1]).toMatchObject({ displayLabel: codexUser, accountHint: codexUser, signInStatus: 'expired', windows: [], resets: { count: 2, byWindow: true, team: 2, weekly: 2, autoSpendExpiring: true } });
  expect(state.quotas[2]).toMatchObject({ providerId: 'openai', kind: 'key', displayLabel: 'sk-f…port', accountHint: 'sk-f…port' });
  expect(state.seatHealth.find((s) => s.state === 'resting')).toMatchObject({ accountPin: opaquePin(options, commandPin), displayLabel: 'Work seat', accountHint: commandUser, modelId: 'small', restUntil: until, canUnrest: true });
  expect(state.seatHealth.find((s) => s.state === 'busy')).toMatchObject({ accountPin: opaquePin(options, codexPin), displayLabel: codexUser, accountHint: codexUser, loadPercent: 50 });
  expect(state.seatHealth).toHaveLength(2);
  const batch = traceBatchSchema.parse(await host.traces());
  expect(batch.items[0]).toMatchObject({ status: 'ok', agentId: 'codex', folder: 'work/demo', requestedModel: commandModel, servedProvider: 'codex',
    servedModel: 'large-1', servedAccountLabel: codexUser, serviceTier: 'ultrafast', intentMatched: 'quick fix', durationMs: 201, ttftMs: 80,
    inputTokens: 150, outputTokens: 20, cacheReadTokens: 40, maskedCount: 3,
    contextWindow: { usedTokens: 150, limitTokens: 9000, systemTokens: 15, toolsTokens: 15, historyTokens: 120, cachedTokens: 40 },
    attempts: [expect.objectContaining({ provider: command, accountLabel: `Work seat (${commandUser})`, status: 429, reason: '额度用尽' }), expect.objectContaining({ provider: 'codex', accountLabel: codexUser, status: 200 })] });
  noPrivateValues(state);
  noPrivateValues(batch);
  expect(calls.filter((c) => c === 'GET /v1/magpie/accounts?models=1')).toHaveLength(1);
  expect(calls.filter((c) => c.includes('/quotas'))).toEqual(['GET /v1/magpie/quotas?kept=1']);
  expect(calls).not.toContain(`GET ${templatesPath}`);
  expect(state.allowedProvider).toBeUndefined();
  expect(state.canUpdateAccounts).toBe(false);
  expect(state.groupTemplates.map((template) => template.ready)).toEqual([false, false, false]);
  await put('web-page.json', { mode: 'local', key: 'fixture-local-web-access' });
  expect((await host.collect(mac, 2)).canUpdateAccounts).toBe(false);
}));

test('live accounts recover display identity only from an exact cached account ID', () => isolated(async ({ options, respond }) => {
  respond('/v1/magpie/accounts?models=1', { data: [
    { provider: command, id: commandPin.split('/')[1], pin: commandPin, label: '', kind: 'account', on: false, models: [] },
    { provider: command, id: 'another-login', pin: `${command}/another-login`, label: '', kind: 'account', on: true, models: [] },
  ] });
  respond('/v1/magpie/agent-models', { agents: {} });
  respond('/v1/magpie/quotas?kept=1', { data: [] });
  const state = await createCollector(options).collect(mac, 1);
  expect(state.quotas[0]).toMatchObject({ displayLabel: commandUser, accountHint: commandUser, enabled: false });
  expect(state.quotas[1]?.accountHint).toBeUndefined();
  expect(state.quotas[1]?.displayLabel).toStartWith('身份未提供 · ');
  noPrivateValues(state);
}));

test('only a terminal request failure creates an incident, independent of the backoff cycle', () => isolated(async ({ options, respond }) => {
  const rest = { ...keptRest, why: 'other', status: 529, model: '' };
  const failedAttempt = { ...baseRoute.tries[0], rest, status: 529, fail: 'other' };
  respond('/v1/magpie/concurrency', { ...concurrency, data: { [commandSeat]: { busy: 1, limit: 4 } } });
  const host = createMagpieHost({ ...options, allowedProvider: command });
  const cooldownSignals = async (routes: unknown[]) => {
    respond('/v1/magpie/trace', { ...traceResponse, routes });
    const snapshot = await host.collect(mac, 1);
    expect(snapshot.seatHealth).toContainEqual(expect.objectContaining({ state: 'busy', loadPercent: 25 }));
    return inspect(snapshot, defaultBotConfig.rules, host.bot!.capabilities, Date.now())
      .filter(signal => signal.category === 'cooldown');
  };
  const fallback = { ...baseRoute, tries: [failedAttempt, baseRoute.tries[1]] };
  expect(await cooldownSignals([fallback, { ...fallback, status: 499 }, { ...fallback, done: false, status: undefined }])).toEqual([]);
  const failed = { ...fallback, tries: [failedAttempt], status: 529 };
  const later = new Date(Date.parse(at) + 1000).toISOString();
  const copied = { ...baseRoute, time: later, order: [{ ...candidates[0], rest }], tries: [] };
  expect(await cooldownSignals([failed, copied])).toEqual([expect.objectContaining({ card: expect.objectContaining({ summary: expect.stringContaining('HTTP 529') }) })]);
  const next = { ...rest, until: new Date(Date.parse(until) + 1000).toISOString() };
  expect(await cooldownSignals([failed, { ...copied, order: [{ ...candidates[0], rest: next }] }])).toHaveLength(1);
  expect(await cooldownSignals([{ ...fallback, tries: [baseRoute.tries[0], baseRoute.tries[1]] }])).toHaveLength(0);
}));

test('only the final attributed 5xx crosses the local fingerprint bridge, even after an offline restart', () => isolated(async ({options, respond}) => {
  respond('/v1/magpie/accounts?models=1', {data: [
    {provider:'codex', id:codexPin.split('/')[1], pin:codexPin, user:codexUser, kind:'account', on:true, models:['large']},
  ]});
  respond('/v1/magpie/quotas?kept=1', {data:[]});
  respond('/v1/magpie/agent-models', {agents:{}});
  const route = {...baseRoute, tries:[{...baseRoute.tries[0], status:529}, baseRoute.tries[1]]};
  const trace = (routes:unknown[]) => respond('/v1/magpie/trace', {...traceResponse, routes});
  const outbox = join(options.configDir, 'mobile-inspection-outbox.json');
  const collector = createCollector(options);
  trace([route, {...route,id:2,done:false}, {...route,id:3,status:499}]);
  expect((await collector.collect(mac,1)).inspectionFailures).toEqual([]);
  await expect(readFile(outbox)).rejects.toMatchObject({code:'ENOENT'});

  const failure = {...route, id:4, status:503, tries:[route.tries[0], {...route.tries[1],status:503}]};
  trace([failure, {...failure,id:5,tries:[]}, {...failure,id:6,agent:'Magpie-ModelTrace'}, {...failure,id:7,for:5}]);
  const incidents = (await collector.collect(mac,2)).inspectionFailures!;
  expect(incidents).toHaveLength(2);
  expect(incidents.find(f => !f.accountPin)?.stage).toBeUndefined();
  const [ticket] = JSON.parse(await readFile(outbox, 'utf8'));
  expect(ticket).toMatchObject({nativePin:codexPin,accountPin:opaquePin(options,codexPin),statusCode:503});
  expect(incidents).toContainEqual(expect.objectContaining({id:ticket.id,stage:'queued'}));
  noPrivateValues(incidents);

  const key = randomBytes(32).toString('base64url');
  const received: unknown[] = [];
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req) {
    if (new URL(req.url).pathname !== '/v1/mobile' || req.headers.get('x-modeltrace-service') !== key) return new Response(null,{status:403});
    const body = await req.json();
    expect(body.input.op).toBe('guardIncidents');
    received.push(...body.input.events);
    return Response.json({history:[]});
  }});
  try {
    const dir = join(options.configDir,'model-trace-batch');
    await mkdir(dir);
    await writeFile(join(dir,'mobile-v1.json'),JSON.stringify({version:1,port:server.port,key}),{mode:0o600});
    const restarted = createCollector(options);
    await restarted.collect(mac,3);
    const until = Date.now() + 2_000;
    while ((await readFile(outbox,'utf8')) !== '[]' && Date.now() < until) await Bun.sleep(10);
    expect(JSON.parse(await readFile(outbox,'utf8'))).toEqual([]);
    await restarted.collect(mac,4);
    expect(received).toEqual([ticket]);
  } finally { await server.stop(true); }
}));

test('collector exposes the native OpenCode small slot before a model is selected', () => isolated(async ({ options, respond, put }) => {
  respond('/v1/magpie/accounts?models=1', { data: [] });
  respond('/v1/magpie/agent-models', { agents: { opencode: { model: commandModel } } });
  respond('/v1/magpie/quotas?kept=1', { data: [] });
  const small = { key: 'small', label: 'Small model', list: 1, value: '' };
  const cache = { version: mac.magpieVersion, state: {
    agents: [{ id: 'opencode', wired: true, fields: [
      { key: 'model', value: commandModel, list: 1 }, small,
      { key: 'effort', value: 'low', options: [{ value: 'low' }, { value: 'high' }] },
      { key: 'protocol', value: 'chat' },
    ] }], options: [{ value: commandModel, ref: commandModel }], optionLists: [[0]],
  } };
  await put('cache/agents-state.json', cache);
  const host = createCollector(options);
  const inspect = async () => snapshotSchema.parse(await host.collect(mac, 1)).agents.find(a => a.id === 'opencode');
  expect(await inspect()).toMatchObject({ currentModel: commandModel, supportedEfforts: ['low', 'high'], extraSlots: [
    { slotId: 'small', label: 'Small model', currentModel: '', supportedEfforts: [], allowSameAsMain: false },
  ] });
  respond('/v1/magpie/agent-models', { agents: { opencode: { model: commandModel, small: commandModel } } });
  expect((await inspect())?.extraSlots).toMatchObject([{ slotId: 'small', currentModel: commandModel, supportedEfforts: [] }]);
  small.value = commandModel;
  await put('cache/agents-state.json', cache);
  respond('/v1/magpie/agent-models', { agents: { opencode: { model: commandModel } } });
  expect((await inspect())?.extraSlots).toMatchObject([{ slotId: 'small', currentModel: '', supportedEfforts: [] }]);
  respond('/v1/magpie/agent-models', { agents: {} });
  expect((await inspect())?.extraSlots).toMatchObject([{ slotId: 'small', currentModel: commandModel, supportedEfforts: [] }]);
}));

test('collector caches sanitized native template readiness and admin failures between polls', () => isolated(async ({ options, respond, calls }) => {
  respond('/v1/magpie/accounts?models=1', { data: [] });
  respond('/v1/magpie/agent-models', { agents: {} });
  respond('/v1/magpie/quotas?kept=1', { data: [] });
  const routingState = { groups: [{ name: privateValues[0] }], templates: [
    { kind: 'smart', group: { members: [`${commandModel}#${commandPin.split('/')[1]}`, 'codex/large'], name: fixtureAdmin } },
    { kind: 'thrifty', why: privateValues[1], need: 'cheap', of: commandUser, group: { members: [] } },
    { kind: 'steady', group: { members: [null] } }, // An unrecognized/malformed draft isn't ready.
    { kind: 'plan', group: { members: [commandModel] } }, // Not in v1.
  ] };
  respond(templatesPath, routingState);
  const host = createCollector({ ...options, adminKey: fixtureAdmin });
  const requests = () => calls.filter((c) => c === `GET ${templatesPath}`);
  const clock = spyOn(performance, 'now').mockReturnValue(1_000);
  try {
    const [first, concurrent] = await Promise.all([host.collect(mac, 1), host.collect(mac, 2)]);
    expect(first.canUpdateAccounts).toBe(true);
    expect(first.groupTemplates).toEqual([
      { kind: 'smart', title: 'Smart', summary: '按任务难度分流', ready: true },
      { kind: 'thrifty', title: 'Thrifty', summary: '优先省钱', ready: false, missingHint: '需要一个适合简单任务的低成本模型' },
      { kind: 'steady', title: 'Steady', summary: '多个供应商故障转移', ready: false, missingHint: '请在 Mac 上检查模板是否可用' },
    ]);
    expect(concurrent.groupTemplates).toEqual(first.groupTemplates);
    expect(requests()).toHaveLength(1);
    noPrivateValues(first);

    respond(templatesPath, { error: fixtureAdmin }, 403);
    clock.mockReturnValue(1_500);
    expect((await host.collect(mac, 3)).groupTemplates).toEqual(first.groupTemplates);
    expect(requests()).toHaveLength(1);
    clock.mockReturnValue(61_000);
    const degraded = await host.collect(mac, 4);
    expect(degraded.routingGroups).toEqual(first.routingGroups);
    expect(degraded.groupTemplates).toEqual(first.groupTemplates.map((template) => ({ ...template, ready: false, missingHint: '请在 Mac 上检查管理网关键的权限' })));
    noPrivateValues(degraded);
    clock.mockReturnValue(61_500);
    expect((await host.collect(mac, 5)).groupTemplates).toEqual(degraded.groupTemplates);
    expect(requests()).toHaveLength(2);

    respond(templatesPath, routingState);
    clock.mockReturnValue(121_000);
    expect((await host.collect(mac, 6)).groupTemplates).toEqual(first.groupTemplates);
    expect(requests()).toHaveLength(3);
  } finally { clock.mockRestore(); }
}));

test('restricted collector uses cached data and caps both live trace and consented recent sessions', () => isolated(async ({ options, respond, put, calls }) => {
  const routes = Array.from({ length: 205 }, (_, i) => ({ id: i + 1, time: new Date(Date.parse(at) + i).toISOString(), agent: i === 204 ? 'claude' : 'codex',
    done: i > 5, status: i > 5 ? 200 : undefined, session: `${privateValues[3]}-${i}`, model: commandModel,
    folder: `/Users/${privateValues[2]}/proj/${i}`, ...(i === 0 ? { tries: [{ id: commandSeat, done: false }] } : {}) }));
  respond('/v1/magpie/trace', { object: 'trace', routes, pid: 42 });
  await put('settings.json', { sessionReads: { asked: true, all: true, agents: { claude: false } } });
  await put('quotas.json', { [`${command}/${commandUser}`]: { at, quota: { provider: command, user: commandUser, windows: [{ name: 'Weekly', used: 12, resetsAt: until }] }, spans: [{ aside: true }] } });
  respond(templatesPath, { templates: [{ kind: 'smart', group: { members: [commandModel] } }] });
  const host = createCollector({ ...options, allowedProvider: command, adminKey: fixtureAdmin });
  const snapshot = await host.collect(mac, 2);
  expect(snapshot.allowedProvider).toBe(command);
  expect(snapshot.canUpdateAccounts).toBe(false);
  expect(snapshot.groupTemplates.map((template) => template.ready)).toEqual([false, false, false]);
  expect(snapshot.quotas).toHaveLength(1);
  expect(snapshot.quotas[0]).toMatchObject({ accountPin: opaquePin(options, commandPin), enabled: true, windows: [{ name: 'Weekly', usedPercent: 12, aside: true }] });
  expect(snapshot.recentSessions).toHaveLength(20);
  expect(snapshot.recentSessions[0]?.projectFolder).toBe('proj/203');
  expect(snapshot.recentSessions.every((session) => session.agentId === 'codex' && session.title === '')).toBe(true);
  const batch = await host.traces();
  expect(batch.items).toHaveLength(200);
  expect(batch.inFlightCount).toBe(6);
  expect(batch.items.filter((r) => r.status === 'in_flight')).toHaveLength(1);
  noPrivateValues(snapshot);
  noPrivateValues(batch);
  expect(new Set(calls)).toEqual(new Set(['GET /v1/magpie/trace', 'GET /v1/magpie/concurrency']));
}));

test('standalone trace and a mismatched desktop cache do not fall back to live discovery', () => isolated(async ({ options, calls, put }) => {
  await put('gateway.json', { version: mac.magpieVersion });
  await put('cache/providers-state.json', { ...cacheFile, version: 'stale' });
  const host = createCollector(options);
  const batch = await host.traces();
  expect(batch.items[0]?.attempts[0]?.accountLabel).toBeUndefined();
  noPrivateValues(batch);
  expect(calls).toEqual(['GET /v1/magpie/trace']);
}));

test('kept quota failure is surfaced without vendor response or fallback', () => isolated(async ({ options, respond, calls }) => {
  respond('/v1/magpie/accounts?models=1', { data: [] });
  respond('/v1/magpie/agent-models', { agents: {} });
  respond('/v1/magpie/quotas?kept=1', { error: privateValues[1] }, 502);
  await expect(createCollector(options).collect(mac, 1)).rejects.toThrow('本机 Magpie 没有完成操作（HTTP 502）');
  expect(calls.filter((c) => c.includes('/quotas'))).toEqual(['GET /v1/magpie/quotas?kept=1']);
}));

test('desktop reads and validates account windows without a phone snapshot', () => isolated(async ({ options, respond, calls }) => {
  respond('/v1/magpie/accounts?models=1', { data: [
    { provider: command, id: commandPin.split('/')[1], pin: commandPin, user: commandUser,
      label: 'Work seat', kind: 'account', on: true, models: ['small'] },
  ] });
  respond('/v1/magpie/quotas?kept=1', { data: [
    { provider: command, kind: 'subscription', user: commandUser,
      windows: [{ name: 'Weekly', resetsAt: until, used: 20 }] },
  ] });
  const collector = createCollector(options);
  const selection = { accountPin: opaquePin(options, commandPin), windowIndex: 0, windowName: 'Weekly' };
  const desktop = await collector.desktopQuotas(mac.magpieVersion);
  expect(desktop).toMatchObject({ quotaHistorySupported: true,
    quotas: [{ accountPin: selection.accountPin, windows: [{ name: 'Weekly', usedPercent: 20 }] }] });
  expect(calls.sort()).toEqual(['GET /v1/magpie/accounts?models=1', 'GET /v1/magpie/quotas?kept=1']);
  await expect(collector.desktopQuotaUsage({ ...selection, windowName: '5h' })).rejects.toMatchObject({ code: 'CONFLICT' });
  await expect(collector.quotaUsage(selection)).rejects.toMatchObject({ code: 'UNAVAILABLE' });

  const day = 86_400_000;
  const date = (at: number) => new Date(at).toISOString().slice(0, 10);
  const query = new URLSearchParams({ provider: command, period: date(Date.parse(until) - 8 * day) + '..' + date(Date.now() + day),
    limit: '500', offset: '0', account: commandUser });
  respond('/v1/magpie/usage/requests?' + query, { total: 1, offset: 0,
    rows: [{ t: at, provider: command, providerAccount: commandUser, agent: 'codex', model: commandModel }] });
  const usage = await collector.desktopQuotaUsage(selection);
  expect(usage).toMatchObject({ calls: 1, partial: false, scope: 'window',
    projects: [{ name: '未归因项目', calls: 1 }] });
  noPrivateValues(usage);
}));

test('desktop forecasts admit only matching enabled, signed-in local accounts and follow a changed checkbox', () => isolated(async ({ options, respond }) => {
  const other = 'off@example.invalid', unknown = 'unknown@example.invalid';
  const seat = (user: string, id: string, on: boolean, provider = command) =>
    ({ provider, id, pin: `${provider}/${id}`, user, label: user, kind: 'account', on, models: ['small'] });
  const configured = (first: boolean, second: boolean) => [
    seat(commandUser, commandPin.split('/')[1]!, first), seat(other, 'bbbb121212121212', second),
    seat(codexUser, codexPin.split('/')[1]!, true, 'codex'),
  ];
  const card = (user: string, remaining: number, provider = command) =>
    ({ provider, user, kind: 'subscription', plan: 'Plan', readAt: at,
      windows: [{ name: '5h', used: 100 - remaining, remaining, resetsAt: until }] });
  respond('/v1/magpie/accounts?models=1', { data: configured(true, false) });
  respond('/v1/magpie/quotas?kept=1', { data: [
    card(commandUser.toUpperCase(), 12), card(other, 99), card(unknown, 100), card(codexUser, 80, 'codex'),
    { ...card(commandUser, 90), from: 'another-host' },
  ] });
  respond('/v1/magpie/quotas/history?days=7', { data: [] });
  const collector = createCollector(options);
  const read = createSubscriptionReader(options.gatewayUrl, options.pinSalt);
  const all = await read();
  expect(all.groups.find(group => group.provider === command)?.accounts).toHaveLength(3);
  const filtered = await read(await collector.desktopSubscriptionFilter(mac.magpieVersion));
  expect(filtered.groups).toHaveLength(1);
  expect(filtered.groups[0]).toMatchObject({ provider: command, comparable: true, accounts: [{ windows: [{ left: 12 }, { kind: 'week' }] }] });
  expect(filtered.groups[0]?.accounts).toHaveLength(1);

  respond('/v1/magpie/accounts?models=1', { data: configured(false, true) });
  const selected = await read(await collector.desktopSubscriptionFilter(mac.magpieVersion));
  expect(selected.groups[0]?.accounts).toHaveLength(1);
  expect(selected.groups[0]?.accounts[0]?.windows[0]?.left).toBe(99);
  expect(await read()).toEqual(all);
}));
