import { describe, expect, test } from 'bun:test';
import { formatAccountIdentity, relativeTimeLabel, shortModelName, strategyMeta } from './accountDisplay';

describe('accountDisplay', () => {
  test('shows custom alias as primary and accountHint as secondary', () => {
    const info = formatAccountIdentity({
      displayLabel: '工作主力号',
      accountHint: 'alice@company.com',
      kind: 'account',
      planName: 'Team',
      providerName: 'OpenAI',
    });
    expect(info).toEqual({
      primary: '工作主力号',
      secondary: 'alice@company.com',
      kindLabel: '订阅账号',
      planBadge: 'Team',
      hasCustomAlias: true,
      renameInitialDraft: '工作主力号',
    });
  });

  test('uses accountHint directly without duplicating secondary or prefilling rename draft', () => {
    const sub = formatAccountIdentity({
      displayLabel: 'alice@company.com',
      accountHint: 'alice@company.com',
      kind: 'account',
      planName: 'Pro',
      providerName: 'Claude',
    });
    expect(sub.primary).toBe('alice@company.com');
    expect(sub.secondary).toBeUndefined();
    expect(sub.hasCustomAlias).toBe(false);
    expect(sub.renameInitialDraft).toBe('');

    const key = formatAccountIdentity({
      displayLabel: 'sk-ab…9f2c',
      accountHint: 'sk-ab…9f2c',
      kind: 'key',
    });
    expect(key.primary).toBe('sk-ab…9f2c');
    expect(key.kindLabel).toBe('API Key');
    expect(key.hasCustomAlias).toBe(false);
    expect(key.renameInitialDraft).toBe('');
  });

  test('replaces legacy numbered labels with actual identity and uses a stable fallback', () => {
    expect(formatAccountIdentity({ displayLabel: '账号 2', accountHint: 'alice@example.com', kind: 'account' })).toMatchObject({
      primary: 'alice@example.com', hasCustomAlias: false, renameInitialDraft: '',
    });
    expect(formatAccountIdentity({ displayLabel: 'API Key 1', accountHint: 'sk-ab…1234', kind: 'key' }).primary).toBe('sk-ab…1234');
    const missing = formatAccountIdentity({ displayLabel: '账号 1', accountPin: 'stable-id-123', kind: 'account' });
    expect(missing.primary).toBe('身份未提供 · stable-i');
    expect(missing.renameInitialDraft).toBe('');
    expect(formatAccountIdentity({ displayLabel: missing.primary, accountPin: 'stable-id-123', kind: 'account' }).hasCustomAlias).toBe(false);
  });

  test('localizes known strategies and formats short model names and relative time', () => {
    expect(strategyMeta('weight').shortTitle).toBe('按权重分配');
    expect(strategyMeta('custom-js').title).toBe('custom-js');
    expect(shortModelName('anthropic/claude-opus-4-6')).toBe('claude-opus-4-6');
    const now = Date.parse('2026-12-03T12:00:00Z');
    expect(relativeTimeLabel('2026-12-03T11:59:55Z', now)).toBe('刚刚');
    expect(relativeTimeLabel('2026-12-03T11:55:00Z', now)).toBe('5分钟前');
  });
});
