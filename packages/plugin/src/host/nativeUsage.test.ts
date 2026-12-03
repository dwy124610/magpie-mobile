import { expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSessions } from './collectState';
import type { HostOptions } from './access';
import { NativeUsageReader, sessionUsageKey } from './nativeUsage';

type Row = Record<string, unknown>;
const totals = (values: Row = {}): Row => ({ calls: 0, errors: 0, input: 0, output: 0, cache_read: 0, cache_write: 0,
  cost: 0, unpriced: 0, ...values });
const paid = totals({ calls: 1, input: 100, output: 20, cache_read: 40, cache_write: 10, cache_write_1h: 5, cost: 0.75 });
const partial = totals({ calls: 2, input: 200, output: 40, cost: 0.25, unpriced: 1 });
const weekTotals = totals({ calls: 3, input: 300, output: 60, cache_read: 40, cache_write: 10, cost: 1, unpriced: 1 });
const points = [
  { time: '2026-12-01T04:00:00+08:00', ...totals() },
  { time: '2026-12-02T04:00:00+08:00', ...paid },
  { time: '2026-12-03T04:00:00+08:00', ...partial },
];
function groups(value: Row, id: string) { return [{ id, ...value }]; }
function summary(period: string, value: Row, points: Row[] = []): Row {
  return { period, bucket: period === 'today' ? 'hour' : period === 'all' ? 'week' : 'day', ...value, series: points,
    models: groups(value, 'commandcode-plan/tiny'), agents: groups(value, 'opencode'), sessions: [] };
}
async function fixture(run: (ctx: { options: HostOptions; calls: string[]; replies: Map<string, Row> }) => Promise<void>) {
  const configDir = await mkdtemp(join(tmpdir(), 'magpie-native-usage-'));
  const calls: string[] = [];
  const replies = new Map([
    ['today', summary('today', partial)], ['7d', summary('7d', weekTotals, points)], ['30d', summary('30d', weekTotals, points)],
    ['all', { ...summary('all', weekTotals), sessions: [{ id: 'PRIVATE_SESSION', agent: 'codex', ...totals({ calls: 10, input: 1000, output: 500, cost: 4 }) }] }],
    ['2026-12-02..2026-12-02', summary('2026-12-02..2026-12-02', paid)],
    ['2026-12-03..2026-12-03', summary('2026-12-03..2026-12-03', partial)],
  ]);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const url = new URL(request.url), period = url.searchParams.get('period') ?? '';
    calls.push(period);
    const reply = replies.get(period);
    return url.pathname === '/v1/magpie/usage' && reply ? Response.json(reply) : new Response(null, { status: 501 });
  } });
  try { await run({ options: { configDir, gatewayUrl: server.url.origin, pinSalt: 'native-usage-test' }, calls, replies }); }
  finally { await server.stop(true); await rm(configDir, { recursive: true, force: true }); }
}

test('native usage retains effective prices, coverage and the native daily calendar', () => fixture(async ({ options, calls }) => {
  const reader = new NativeUsageReader(options);
  const [sample, concurrent] = await Promise.all([reader.read(), reader.read()]);
  expect(concurrent).toBe(sample);
  expect(sample.usage['7d']).toMatchObject({ calls: 3, inputTokens: 350, outputTokens: 60, cacheReadTokens: 40, costUsd: 1, costComplete: false });
  const days = sample.usage['7d'].dailyBars;
  expect(days.map(day => day.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
  expect(days[0]).toMatchObject({ calls: 0, costUsd: 0, costComplete: true, byModel: [] });
  expect(days[1]).toMatchObject({ inputTokens: 150, outputTokens: 20, costUsd: 0.75, costComplete: true,
    byModel: [{ model: 'commandcode-plan/tiny', costUsd: 0.75, costComplete: true, tokens: 170 }] });
  expect(days[2]?.byAgent[0]).toMatchObject({ agent: 'opencode', costUsd: 0.25, costComplete: false });
  expect(sample.sessions.get(sessionUsageKey('codex', 'PRIVATE_SESSION'))).toEqual({ totalTokens: 1500, costUsd: 4, costComplete: true });
  expect(calls).toHaveLength(6);
  expect(calls).toEqual(expect.arrayContaining(['2026-12-02..2026-12-02', '2026-12-03..2026-12-03']));
  expect(await reader.read()).toBe(sample);
  expect(calls).toHaveLength(6);
  expect(JSON.stringify(sample.usage)).not.toContain('PRIVATE_SESSION');
}));

test('native all-time session usage joins by reported agent and keeps consent and opaque IDs', () => fixture(async ({ options }) => {
  const sample = await new NativeUsageReader(options).read();
  const route = { agent: 'opencode', session: 'PRIVATE_SESSION', model: 'commandcode-plan/tiny',
    time: new Date().toISOString(), done: true, tokens: 17, folder: '/private/home/work/project', prompt: 'PRIVATE_PROMPT' };
  const settings = { sessionReads: { asked: true, agents: { opencode: true } }, clientAgents: { opencode: 'codex' } };
  const sessions = collectSessions(options, [route, { ...route, session: 'UNMATCHED_SESSION' }], {}, settings, sample.sessions);
  expect(sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ agentId: 'opencode', totalTokens: 1500, costUsd: 4, costComplete: true, title: '' }),
    expect.objectContaining({ totalTokens: 17, costUsd: 0, costComplete: false }),
  ]));
  expect(JSON.stringify(sessions)).not.toMatch(/PRIVATE_SESSION|UNMATCHED_SESSION|PRIVATE_PROMPT/);
  expect(collectSessions(options, [route], {}, { sessionReads: { asked: true, agents: { opencode: false } } }, sample.sessions)).toEqual([]);
}));

test('native usage refreshes active days and reuses unchanged historical breakdowns', () => fixture(async ({ options, calls, replies }) => {
  const clock = spyOn(performance, 'now').mockReturnValue(1000);
  try {
    const reader = new NativeUsageReader(options);
    await reader.read();
    const changed = totals({ ...partial, calls: 3, input: 300 });
    const changedWeek = totals({ ...weekTotals, calls: 4, input: 400 });
    const changedPoints = [points[0]!, points[1]!, { ...points[2], ...changed }];
    replies.set('today', summary('today', changed));
    replies.set('7d', summary('7d', changedWeek, changedPoints));
    replies.set('30d', summary('30d', changedWeek, changedPoints));
    replies.set('2026-12-03..2026-12-03', summary('2026-12-03..2026-12-03', changed));
    clock.mockReturnValue(11_000);
    expect((await reader.read()).usage.today.calls).toBe(3);
    expect(calls.filter(period => period === '2026-12-02..2026-12-02')).toHaveLength(1);
    expect(calls.filter(period => period === '2026-12-03..2026-12-03')).toHaveLength(2);
  } finally { clock.mockRestore(); }
}));

test('native usage refreshes daily model rankings when usage aliases change', () => fixture(async ({ options, calls, replies }) => {
  const clock = spyOn(performance, 'now').mockReturnValue(1000);
  try {
    const reader = new NativeUsageReader(options);
    await reader.read();
    await writeFile(join(options.configDir, 'settings.json'), JSON.stringify({ usageAliases: { 'commandcode-plan/tiny': 'commandcode-plan/renamed' } }));
    replies.set('2026-12-02..2026-12-02', { ...summary('2026-12-02..2026-12-02', paid), models: groups(paid, 'commandcode-plan/renamed') });
    clock.mockReturnValue(11_000);
    const sample = await reader.read();
    expect(sample.usage['7d'].dailyBars[1]?.byModel[0]?.model).toBe('commandcode-plan/renamed');
    expect(calls.filter(period => period === '2026-12-02..2026-12-02')).toHaveLength(2);
  } finally { clock.mockRestore(); }
}));

test('reported clients share one cumulative session row without bypassing consent', () => fixture(async ({ options }) => {
  const sample = await new NativeUsageReader(options).read();
  const route = { agent: 'opencode', session: 'PRIVATE_SESSION', model: 'commandcode-plan/tiny',
    time: '2026-12-03T08:00:00Z', done: true, tokens: 17 };
  const settings = { sessionReads: { asked: true, agents: { opencode: true, codex: true } }, clientAgents: { opencode: 'codex' } };
  const routes = [route, { ...route, agent: 'codex', time: '2026-12-03T09:00:00Z' }];
  const sessions = collectSessions(options, routes, {}, settings, sample.sessions);
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ agentId: 'codex', totalTokens: 1500, costUsd: 4, costComplete: true });
  settings.sessionReads.agents.codex = false;
  const permitted = collectSessions(options, routes, {}, settings, sample.sessions);
  expect(permitted).toHaveLength(1);
  expect(permitted[0]?.agentId).toBe('opencode');
}));

test('native usage rejects a default-period response for a requested day', () => fixture(async ({ options, replies }) => {
  replies.set('2026-12-02..2026-12-02', summary('30d', weekTotals));
  await expect(new NativeUsageReader(options).read()).rejects.toThrow('本机 Magpie 返回了无法核对的用量汇总');
}));

test('native usage rejects restricted reads and malformed prices without a raw-log fallback', () => fixture(async ({ options, calls, replies }) => {
  await expect(new NativeUsageReader({ ...options, allowedProvider: 'commandcode-plan' }).read()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(calls).toHaveLength(0);
  replies.set('today', { ...summary('today', partial), cost: -1, path: 'PRIVATE_PATH' });
  await expect(new NativeUsageReader(options).read()).rejects.toThrow('本机 Magpie 返回了无法核对的用量汇总');
}));
