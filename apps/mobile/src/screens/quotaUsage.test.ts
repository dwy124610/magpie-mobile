/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import type { MagpieStateSnapshot, UsageAggregateBucket, QuotaAccount } from '@magpie-mobile/protocol';
import {
  nearestResetExpiry, quotaAccountActive, quotaAccountSummary, quotaNeedsAttention, quotaPointIndex, quotaTone,
  resetChoices, resetCountdown, toggleUsageDate, usageDetails,
} from '@magpie-mobile/protocol';

const today: UsageAggregateBucket = {
  calls: 7, errors: 1, inputTokens: 100, outputTokens: 30, cacheReadTokens: 84, costUsd: 1.85, costComplete: true,
  byModel: [{ model: 'day-model', calls: 7, tokens: 130, costUsd: 1.85, costComplete: true }],
  byAgent: [{ agent: 'day-agent', name: 'Day Agent', calls: 7, tokens: 130, costUsd: 1.85, costComplete: true }],
};
const date = '2026-12-01';
const usage: MagpieStateSnapshot['usage'] = {
  today,
  '7d': {
    calls: 42, errors: 2, inputTokens: 600, outputTokens: 200, cacheReadTokens: 300, costUsd: 8, costComplete: true,
    byModel: [
      { model: 'low-cost-model', calls: 24, tokens: 600, costUsd: 3, costComplete: true },
      { model: 'week-model', calls: 18, tokens: 200, costUsd: 5, costComplete: true },
    ],
    byAgent: [
      { agent: 'low-cost-agent', name: 'Low Cost Agent', calls: 24, tokens: 600, costUsd: 3, costComplete: true },
      { agent: 'week-agent', name: 'Week Agent', calls: 18, tokens: 200, costUsd: 5, costComplete: true },
    ],
    dailyBars: [{ ...today, date }],
  },
  '30d': { ...today, calls: 120, dailyBars: [{ ...today, date }] },
};

const quota: QuotaAccount = {
  providerId: 'fixture', providerName: 'Fixture Provider', accountPin: 'opaque-fixture-pin',
  kind: 'account', displayLabel: 'Fixture Account', enabled: true, signInStatus: 'ok', windows: [],
};

describe('usage ledger selection', () => {
  test('one day updates all four metrics and both rankings, and pressing again restores the period', () => {
    const period = usageDetails(usage, '7d');
    expect(period).toMatchObject({ calls: 42, totalTokens: 800, cacheHitPercent: 50, costUsd: 8 });
    expect(period.models.map(model => model.model)).toEqual(['week-model', 'low-cost-model']);
    expect(period.agents.map(agent => agent.name)).toEqual(['Week Agent', 'Low Cost Agent']);
    expect(usage['7d'].byModel[0]?.model).toBe('low-cost-model');

    const selection = toggleUsageDate(undefined, date);
    const daily = usageDetails(usage, '7d', selection);
    expect(daily).toMatchObject({ date, calls: 7, totalTokens: 130, cacheHitPercent: 84, costUsd: 1.85 });
    expect(daily.models.map(model => model.model)).toEqual(['day-model']);
    expect(daily.agents.map(agent => agent.name)).toEqual(['Day Agent']);
    expect(usageDetails(usage, '7d', toggleUsageDate(selection, date))).toEqual(period);
  });

  test('partial spending never appears as a total and selects a token-based ordering', () => {
    const partial = {
      ...usage,
      '7d': { ...usage['7d'], costComplete: false },
      today: { ...today, costUsd: 0, costComplete: true },
    };
    const period = usageDetails(partial, '7d');
    expect(period.costUsd).toBeUndefined();
    expect(period.models.map(model => model.model)).toEqual(['low-cost-model', 'week-model']);
    expect(period.agents.map(agent => agent.agent)).toEqual(['low-cost-agent', 'week-agent']);
    expect(usageDetails(partial, '7d', date).costUsd).toBe(1.85);
    expect(usageDetails(partial, 'today').costUsd).toBe(0);
    expect(usageDetails({ ...usage, today: { ...today, costComplete: undefined } }, 'today').costUsd).toBeUndefined();
  });

  test('monthly drilling uses the matching day; today and missing dates stay on their own aggregate', () => {
    expect(usageDetails(usage, '30d', date).calls).toBe(7);
    expect(usageDetails(usage, '30d', '2026-11-29').calls).toBe(120);
    expect(usageDetails(usage, 'today', date).date).toBeUndefined();
    expect(usageDetails({ ...usage, today: { ...today, inputTokens: 0, cacheReadTokens: 0 } }, 'today').cacheHitPercent).toBeUndefined();
  });
});

describe('quota controls', () => {
  test('progress has three severities and reset countdowns stop at the deadline', () => {
    expect([0, 79, 80, 94, 95, 100].map(quotaTone)).toEqual(['success', 'success', 'warning', 'warning', 'danger', 'danger']);
    const resetsAt = '2026-12-01T12:00:00Z';
    expect(resetCountdown(resetsAt, Date.parse('2026-12-01T10:48:00Z'))).toBe('距重置 1 小时 12 分钟');
    expect(resetCountdown(resetsAt, Date.parse(resetsAt) - 9_000)).toBe('距重置 9 秒');
    expect(resetCountdown(resetsAt, Date.parse(resetsAt))).toBe('已到重置时间');
  });

  test('keeps generic cards distinct from 5h, weekly and team cards', () => {
    expect(resetChoices({ ...quota, resets: { byWindow: false, count: 2, autoSpendExpiring: true } }))
      .toMatchObject([{ key: 'generic', count: 2, available: true }]);
    expect(resetChoices({ ...quota, resets: { byWindow: false, count: 2, team: 2, autoSpendExpiring: true } }))
      .toMatchObject([{ key: 'generic', label: '团队重置（供应商默认窗口）', count: 2, available: true }]);
    expect(resetChoices({ ...quota, resets: { byWindow: true, count: 5, fiveHour: 2, weekly: 0, team: 3, autoSpendExpiring: false } }))
      .toMatchObject([
        { key: '5h', count: 2, available: true }, { key: 'weekly', count: 0, available: false }, { key: 'team', count: 3, available: true },
      ]);
    expect(resetChoices({ ...quota, resets: { byWindow: true, count: 0, weekly: 1, autoSpendExpiring: false } })[0]?.available).toBe(false);
  });

  test('falls back to per-card window and expiry when summary fields are absent', () => {
    const earlier = '2026-12-04T00:00:00+02:00';
    const later = '2026-12-03T23:00:00Z';
    const resets: NonNullable<QuotaAccount['resets']> = {
      byWindow: true, count: 2, autoSpendExpiring: false,
      cards: [{ window: '5h 窗口', expiresAt: later }, { window: 'weekly', expiresAt: earlier }],
    };
    expect(resetChoices({ ...quota, resets, windows: [{ name: '团队窗口' }] })).toMatchObject([
      { key: '5h', count: 1, available: true }, { key: 'weekly', count: 1, available: true }, { key: 'team', count: 0, available: false },
    ]);
    expect(nearestResetExpiry(resets)).toBe(earlier);
    expect(nearestResetExpiry({ ...resets, nearestExpiresAt: later })).toBe(later);
  });
});

test('reads the last sample at an exact reset or boundary', () => {
  const points = [{ at: 10 }, { at: 20 }, { at: 20 }, { at: 30 }];
  expect([0, 19, 20, 25, 30, 40].map(at => quotaPointIndex(points, at))).toEqual([0, 0, 2, 2, 3, 3]);
});

test('counts configured enabled accounts separately from attention and usable accounts', () => {
  const disabled: QuotaAccount = { ...quota, enabled: false, accountPin: 'disabled' };
  const expired: QuotaAccount = { ...quota, accountPin: 'expired', signInStatus: 'expired' };
  const nearLimit: QuotaAccount = { ...quota, accountPin: 'near', windows: [{ name: '5h', usedPercent: 80 }] };
  const rows = [disabled, expired, nearLimit, quota];
  expect(quotaAccountSummary(rows)).toMatchObject({ enabled: 3, alerts: 3, totalResets: 0 });
  expect(rows.filter(quotaAccountActive)).toEqual([nearLimit, quota]);
  expect(rows.filter(quotaNeedsAttention)).toEqual([disabled, expired, nearLimit]);
});
