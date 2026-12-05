import { expect, test } from 'bun:test';
import type { HostAccount } from './access';
import { readQuotaUsage } from './quotaUsage';

const now = new Date('2026-12-05T12:00:00Z');
const window = { name: '5h', resetsAt: '2026-12-05T13:00:00Z' };
const account: HostAccount = { kind: 'account', id: 'alice', label: 'Work', user: 'alice@example.test', provider: 'codex',
  providerName: 'Codex', pin: 'codex/alice', opaquePin: 'opaque-test', on: true, models: [] };
const record = (at: string, fields: Record<string, unknown> = {}) => ({
  t: `2026-12-05T${at}:00Z`, agent: 'codex', model: 'gpt-5', session: 'a', provider: account.provider, providerAccount: account.user, ...fields,
});

test('uses the upstream account and exact window, and only attaches projects with consent', async () => {
  const rows = [record('11:45', { session: 'unmapped' }), record('11:15'),
    record('10:55', { providerAccount: 'bob@example.test', session_account: account.user }),
    record('10:10', { rejected: true }), record('09:59', { computer: 'remote' }), record('09:30', { handed_on: true }),
    record('09:00', { session: 'unmapped' }), record('08:10', { agent: 'custom-codex' }), record('07:59')];
  let requests = 0;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    requests++;
    const url = new URL(request.url);
    expect(url.pathname).toBe('/v1/magpie/usage/requests');
    expect(url.searchParams.get('account')).toBe(account.user!);
    expect(url.searchParams.get('provider')).toBe('codex');
    return Response.json({ rows, total: rows.length, offset: 0 });
  } });
  const options = { gatewayUrl: server.url.origin, configDir: '/unused', pinSalt: 'fixture' };
  const routes = [{ agent: 'codex', session: 'a', folder: '/local/private/acme/mobile' }];
  const settings = { sessionReads: { asked: true, all: false, agents: { codex: true } }, clientAgents: { codex: 'custom-codex' } };
  try {
    const usage = await readQuotaUsage(options, account, window, now, routes, settings);
    expect(usage.scope).toBe('window');
    expect(usage.calls).toBe(4);
    expect(usage.startsAt).toBe('2026-12-05T08:00:00.000Z');
    expect(usage.buckets.map(bucket => bucket.calls)).toEqual([1, 0, 1, 0, 0, 0, 1, 1]);
    expect(usage.projects).toEqual([{ name: 'acme/mobile', calls: 2 }, { name: '未归因项目', calls: 2 }]);
    expect(usage.recent.map(item => item.project)).toEqual([undefined, 'acme/mobile', undefined, 'acme/mobile']);
    const withheld = await readQuotaUsage(options, account, window, now, routes, { sessionReads: { asked: true, all: false } });
    expect(withheld.projects).toEqual([{ name: '未归因项目', calls: 4 }]);
    await expect(readQuotaUsage({ ...options, allowedProvider: account.provider }, account, window, now, routes, settings)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(requests).toBe(2);
  } finally { server.stop(true); }
});
