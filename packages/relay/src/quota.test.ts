import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseQuota, QuotaStore } from './quota';

test('quota units and independent create/list/revoke use only hashed secrets on disk', () => {
  expect(parseQuota('10GiB')).toBe(10 * 1024 ** 3);
  expect(parseQuota('2MiB')).toBe(2 * 1024 ** 2);
  expect(parseQuota('3KiB')).toBe(3 * 1024);
  expect(parseQuota('512')).toBe(512);
  expect(() => parseQuota('0')).toThrow();
  expect(() => parseQuota('1.5GiB')).toThrow();
  const dir = mkdtempSync(join(tmpdir(), 'magpie-quota-'));
  const path = join(dir, 'quota.sqlite');
  const store = new QuotaStore(path);
  const cli = new QuotaStore(path);
  try {
    const created = cli.create(1024, '测试流量包');
    expect(created.key).toMatch(/^mmk_[A-Za-z0-9_-]{43}$/);
    expect(store.authenticate(created.key)?.status).toBe('active');
    expect(cli.list()[0]).toEqual(created.record);
    expect(JSON.stringify(cli.list())).not.toContain(created.key);
    expect(readFileSync(path).includes(Buffer.from(created.key))).toBe(false);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    store.charge(created.record.keyId, 80);
    cli.revoke(created.record.keyId);
    store.flush();
    expect(cli.list()[0]?.status).toBe('revoked');
    expect(cli.list()[0]?.usedBytes).toBe(80);
    expect(store.refreshStatuses([created.record.keyId])[0]?.status).toBe('revoked');
  } finally {
    store.close(); cli.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('normal restart retains shared cumulative usage and final frames may cross quota once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-quota-restart-'));
  const path = join(dir, 'quota.sqlite');
  let store = new QuotaStore(path);
  try {
    const created = store.create(1000);
    store.authenticate(created.key);
    store.charge(created.record.keyId, 400);
    store.close();
    store = new QuotaStore(path);
    expect(store.authenticate(created.key)?.usedBytes).toBe(400);
    expect(store.charge(created.record.keyId, 700).status).toBe('exhausted');
    expect(store.list()[0]?.usedBytes).toBe(1100);
    expect(store.list()[0]?.status).toBe('exhausted');
    expect(() => store.charge(created.record.keyId, 1)).toThrow();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
