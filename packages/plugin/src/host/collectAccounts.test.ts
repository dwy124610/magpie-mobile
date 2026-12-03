import { expect, test } from 'bun:test';
import type { HostAccount } from './access';
import { Accounts } from './collectAccounts';

const account: HostAccount = { provider: 'fixture', providerName: 'Fixture', id: 'login-id', pin: 'fixture/login-id',
  opaquePin: 'opaque-account-identity', kind: 'account', label: '账号 1', user: 'alice@example.com', on: true, models: [] };

test('account labels favor actual login identity over generated ordinal labels', () => {
  const accounts = new Accounts([account]);
  expect(accounts.label(account)).toBe('alice@example.com');
  expect(accounts.hint(account)).toBe('alice@example.com');
  expect(accounts.traceLabel(account)).toBe('alice@example.com');
  const aliased = { ...account, label: 'Work' };
  expect(accounts.traceLabel(aliased)).toBe('Work (alice@example.com)');
});

test('key identity uses configured alias and mask, never the full credential', () => {
  const key: HostAccount = { ...account, kind: 'key', user: undefined, id: '0123456789', pin: 'fixture/0123456789', label: '' };
  const accounts = new Accounts([key], [], [{ id: 'fixture', keyList: [{ id: key.id, name: 'Production', masked: 'sk-ab…1234' }] }]);
  expect(accounts.label(key)).toBe('Production');
  expect(accounts.hint(key)).toBe('sk-ab…1234');
  expect(accounts.traceLabel(key)).toBe('Production (sk-ab…1234)');
  const unsafe = { ...account, label: 'sk-secret-must-not-leak', user: 'eyJcredentialsMustNeverAppearInDisplay' };
  const hidden = new Accounts([unsafe]);
  expect(hidden.label(unsafe)).toBe('身份未提供 · opaque-a');
  expect(hidden.hint(unsafe)).toBeUndefined();
  expect(new Accounts([{ ...account, pin: 'other' }, unsafe]).label(unsafe)).toBe(hidden.label(unsafe));
});
