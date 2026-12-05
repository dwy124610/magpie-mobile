import { expect, test } from 'bun:test';
import type { QuotaAccount } from './quotaUsage';
import { familyEstimate, quotaFamilies } from './quotaFamilies';

const now = Date.parse('2026-12-05T08:00:00Z');
const fiveHours = { name: '5h', resetsAt: '2026-12-05T10:00:00Z', usedPercent: 20,
  capacity: { unit: 'requests', limit: 100, remaining: 80 } };
function account(id: string, windows: QuotaAccount['windows'], rest: Partial<QuotaAccount> = {}): QuotaAccount {
  return { providerId: 'codex', providerName: 'Codex', accountPin: id, kind: 'account', displayLabel: id,
    enabled: true, signInStatus: 'ok', windows, ...rest };
}

test('combines current comparable GPT quotas once per account and pool, retaining explicit capacity scope', () => {
  const accounts = [
    account('a', [fiveHours, fiveHours, { ...fiveHours, name: 'weekly' }]),
    account('b', [{ ...fiveHours, name: '5 小时', capacity: { unit: '次', limit: 300, remaining: 42 } }], { providerId: 'openai' }),
    account('c', [{ ...fiveHours, resetsAt: '2026-12-04T11:00:00Z' }]),
    account('d', [fiveHours], { enabled: false }),
    account('e', [{ ...fiveHours, aside: true }]),
    account('f', [{ ...fiveHours, capacity: undefined }]),
    account('g', [{ ...fiveHours, lane: 'special' }]),
  ];
  expect(quotaFamilies(accounts).map(group => group.name)).toEqual(['GPT']);
  expect(familyEstimate(accounts, now)).toEqual({ minutes: 300, unit: '次', lane: '', remaining: 122, limit: 400,
    accounts: 2, relative: false });
});

test('uses a clearly relative reading if subscriptions only report percentages', () => {
  const onlyPercent = { ...fiveHours, capacity: undefined };
  const estimate = familyEstimate([account('a', [onlyPercent]), account('b', [{ ...onlyPercent, usedPercent: 80 }])], now);
  expect(estimate).toMatchObject({ accounts: 2, remaining: 100, limit: 200, relative: true });
});
