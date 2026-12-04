import { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type KeyStatus = 'active' | 'revoked' | 'exhausted';
export type QuotaKey = {
  keyId: string; quotaBytes: number; usedBytes: number; status: KeyStatus;
  label: string | null; createdAt: string;
};
type CachedKey = { value: QuotaKey; savedBytes: number };
const columns = 'key_id AS keyId, quota_bytes AS quotaBytes, used_bytes AS usedBytes, status, label, created_at AS createdAt';
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const MIB = 1024 ** 2;

export function parseQuota(value: string): number {
  const match = /^(\d+)(KiB|MiB|GiB)?$/.exec(value);
  if (!match) throw new Error('配额须为正整数字节或 KiB / MiB / GiB');
  const multiplier = { KiB: 1024, MiB: MIB, GiB: 1024 ** 3 };
  const bytes = Number(match[1]) * (match[2] ? multiplier[match[2] as keyof typeof multiplier] : 1);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('配额须为安全范围内的正整数字节');
  return bytes;
}

/** One relay process shares these counters across every room using a KEY. */
export class QuotaStore {
  private readonly db: Database;
  private readonly cache = new Map<string, CachedKey>();
  private lastFlush = Date.now();
  private closed = false;

  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS keys (
        key_id TEXT PRIMARY KEY,
        key_hash TEXT NOT NULL UNIQUE,
        quota_bytes INTEGER NOT NULL,
        used_bytes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'exhausted')),
        label TEXT,
        created_at TEXT NOT NULL
      );`);
  }

  create(quotaBytes: number, label?: string): { key: string; record: QuotaKey } {
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0) throw new Error('配额须为安全范围内的正整数字节');
    const key = `mmk_${randomBytes(32).toString('base64url')}`;
    const record: QuotaKey = {
      keyId: randomUUID(), quotaBytes, usedBytes: 0, status: 'active', label: label ?? null,
      createdAt: new Date().toISOString(),
    };
    this.db.query('INSERT INTO keys (key_id, key_hash, quota_bytes, status, label, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(record.keyId, hash(key), record.quotaBytes, record.status, record.label, record.createdAt);
    return { key, record };
  }

  list(): QuotaKey[] {
    return this.db.query<QuotaKey, []>(`SELECT ${columns} FROM keys ORDER BY created_at, key_id`).all();
  }

  revoke(keyId: string): boolean {
    const result = this.db.query("UPDATE keys SET status = 'revoked' WHERE key_id = ?").run(keyId);
    const current = this.cache.get(keyId);
    if (current) current.value.status = 'revoked';
    return result.changes > 0;
  }

  authenticate(key: string): QuotaKey | undefined {
    const row = this.db.query<QuotaKey, [string]>(`SELECT ${columns} FROM keys WHERE key_hash = ?`).get(hash(key));
    if (!row) return;
    const cached = this.cache.get(row.keyId);
    if (cached) {
      // Status may be changed by the separate CLI, while unflushed usage belongs to this process.
      cached.value.status = row.status;
      return cached.value;
    }
    this.cache.set(row.keyId, { value: row, savedBytes: row.usedBytes });
    return row;
  }

  get(keyId: string): QuotaKey | undefined {
    return this.cache.get(keyId)?.value;
  }

  charge(keyId: string, bytes: number): QuotaKey {
    const cached = this.cache.get(keyId);
    if (!cached || cached.value.status !== 'active') throw new Error('KEY 不可用');
    const value = cached.value;
    value.usedBytes += bytes;
    if (value.usedBytes >= value.quotaBytes) {
      value.status = 'exhausted';
      // Never overwrite a revocation committed by the independent CLI.
      const row = this.db.query<{ status: KeyStatus }, [number, string]>(
        "UPDATE keys SET used_bytes = ?, status = CASE WHEN status = 'active' THEN 'exhausted' ELSE status END WHERE key_id = ? RETURNING status",
      ).get(value.usedBytes, keyId);
      if (row) value.status = row.status;
      cached.savedBytes = value.usedBytes;
    } else if (value.usedBytes - cached.savedBytes >= MIB) this.flush();
    return value;
  }

  /** Called on the relay's short maintenance interval; no timer is owned by the store. */
  refreshStatuses(keyIds: Iterable<string>): QuotaKey[] {
    const unavailable: QuotaKey[] = [];
    for (const keyId of new Set(keyIds)) {
      const cached = this.cache.get(keyId);
      if (!cached) continue;
      const row = this.db.query<{ status: KeyStatus }, [string]>('SELECT status FROM keys WHERE key_id = ?').get(keyId);
      cached.value.status = row?.status ?? 'revoked';
      if (cached.value.status !== 'active') unavailable.push(cached.value);
    }
    if (Date.now() - this.lastFlush >= 2_000) this.flush();
    return unavailable;
  }

  flush() {
    if (this.closed) return;
    const dirty = [...this.cache.values()].filter(entry => entry.value.usedBytes !== entry.savedBytes);
    this.db.transaction(() => {
      for (const { value } of dirty) {
        this.db.query('UPDATE keys SET used_bytes = ? WHERE key_id = ?').run(value.usedBytes, value.keyId);
      }
    })();
    for (const cached of dirty) cached.savedBytes = cached.value.usedBytes;
    this.lastFlush = Date.now();
  }

  close() {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    this.db.close();
  }
}
