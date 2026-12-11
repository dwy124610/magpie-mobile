import { describe, expect, test } from 'bun:test';
import { buildProviderGroups, computeWeightShares, filterProviderGroups, seatStatusForAccount, summarizePool } from './poolHelpers';
import type { PoolAccount, PoolProvider, PoolSeat } from './poolHelpers';

const makeAcc = (pin: string, overrides: Partial<PoolAccount> = {}): PoolAccount => ({
  providerId: 'openai', providerName: 'OpenAI', accountPin: pin, kind: 'account',
  displayLabel: `${pin}@example.com`, accountHint: `${pin}@example.com`, enabled: true, signInStatus: 'ok', windows: [],
  ...overrides,
});

describe('poolHelpers', () => {
  const providers: PoolProvider[] = [
    { providerId: 'openai', providerName: 'OpenAI', accountCount: 2, poolStrategy: 'weight', availablePoolStrategies: ['smart', 'weight'], limitRestOff: false, restCapOff: false },
    { providerId: 'deepseek', providerName: 'DeepSeek', accountCount: 1, poolStrategy: 'smart', availablePoolStrategies: ['smart'], limitRestOff: true, restCapOff: false },
  ];
  const accounts: PoolAccount[] = [
    makeAcc('p1', { weight: 3 }),
    makeAcc('p2', { weight: 1, signInStatus: 'expired' }),
    makeAcc('k1', { providerId: 'deepseek', providerName: 'DeepSeek', kind: 'key', displayLabel: 'sk-ab…9f2c', accountHint: 'sk-ab…9f2c' }),
  ];
  const seats: PoolSeat[] = [];

  test('summarizes pool health and filters by issues/kind', () => {
    const summary = summarizePool(providers, accounts, seats);
    expect(summary.providerCount).toBe(2);
    expect(summary.accountCount).toBe(3);
    expect(summary.enabledCount).toBe(2);
    expect(summary.issueCount).toBe(1);
    expect(summary.subscriptionCount).toBe(2);
    expect(summary.keyCount).toBe(1);

    const groups = buildProviderGroups(providers, accounts);
    expect(filterProviderGroups(groups, 'issues', seats)).toHaveLength(1);
    expect(filterProviderGroups(groups, 'key', seats)[0]?.[0]).toBe('deepseek');
  });

  test('requires high concurrency or a terminal failure to flag an otherwise healthy account', () => {
    const busy: PoolSeat = { ...accounts[0]!, restKey: 'busy-p1', state: 'busy', loadPercent: 100, canUnrest: false };
    const cooled: PoolSeat = { ...busy, restKey: 'rest-p1', state: 'resting', cooldownAlertable: false };
    const resting: PoolSeat = { ...cooled, accountPin: 'k1', restKey: 'rest-k1', cooldownAlertable: true };
    const states = [cooled, busy, resting];
    expect(seatStatusForAccount('p1', states)).toBe(busy);
    expect(seatStatusForAccount('k1', states)).toBe(resting);
    expect(summarizePool(providers, accounts, states).issueCount).toBe(1);
    expect(summarizePool(providers, accounts, [{...busy, busyRequests:21, highConcurrency:true}]).issueCount).toBe(2);
    const failures = [{id:'failed', accountPin:'k1', at:new Date().toISOString(), statusCode:529, model:'test'}];
    expect(filterProviderGroups(buildProviderGroups(providers, accounts), 'issues', states, failures)
      .flatMap(([, group]) => group.accounts.map(account => account.accountPin))).toEqual(['p2', 'k1']);
  });

  test('computes weight percentages across enabled accounts', () => {
    const shares = computeWeightShares([makeAcc('p1', { weight: 3 }), makeAcc('p2', { weight: 1 }), makeAcc('p3', { weight: 5, enabled: false })]);
    expect(shares.map(s => Math.round(s.sharePercent))).toEqual([75, 25]);
  });
});
