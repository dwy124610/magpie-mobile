import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNLIMITED_RELAY_QUOTA } from '@magpie-mobile/protocol';
import { QuotaDatabase } from './quota';

test('KEY issuance defaults to 10GB and unlimited keys keep metering without exhaustion across restarts', () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-key-quota-'));
  const path = join(folder, 'quota.sqlite');
  const issue = (...args: string[]) => {
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli.ts'), 'key', 'create', ...args], {
      env: { ...process.env, MAGPIE_RELAY_QUOTA_DB: path }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(child.exitCode).toBe(0);
    return JSON.parse(child.stdout.toString()) as { key: string; keyId: string };
  };
  try {
    const normal = issue();
    const unlimited = issue('--quota', 'unlimited', '--label', 'owner');
    const db = new QuotaDatabase(path);
    try {
      expect(db.lookup(normal.key)?.quotaBytes).toBe(10_000_000_000);
      db.flush(normal.keyId, 10_000_000_000);
      db.flush(unlimited.keyId, 100_000_000_000);
      expect(db.lookup(normal.key)?.status).toBe('exhausted');
      expect(db.lookup(unlimited.key)).toMatchObject({ quotaBytes: UNLIMITED_RELAY_QUOTA, usedBytes: 100_000_000_000, status: 'active' });
    } finally { db.close(); }
    const reopened = new QuotaDatabase(path);
    try {
      expect(reopened.lookup(unlimited.key)).toMatchObject({ usedBytes: 100_000_000_000, status: 'active' });
      expect(reopened.revoke(unlimited.keyId)).toBe(true);
      expect(reopened.lookup(unlimited.key)?.status).toBe('revoked');
    } finally { reopened.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
