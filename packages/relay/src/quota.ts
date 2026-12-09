import { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { UNLIMITED_RELAY_QUOTA } from '@magpie-mobile/protocol';

export type KeyStatus = 'active' | 'revoked' | 'exhausted';
type Key = { keyId: string; usedBytes: number; quotaBytes: number; status: KeyStatus };
const fields = 'key_id AS keyId, used_bytes AS usedBytes, quota_bytes AS quotaBytes, status';
const hash = (key: string) => createHash('sha256').update(key).digest('hex');

export class QuotaDatabase {
  private readonly db: Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path);
    chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA busy_timeout = 1000;
      CREATE TABLE IF NOT EXISTS keys (
        key_id TEXT PRIMARY KEY,
        key_hash TEXT NOT NULL UNIQUE,
        quota_bytes INTEGER NOT NULL,
        used_bytes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'exhausted')),
        label TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  create(quotaBytes: number, label?: string) {
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0) throw new Error('Invalid KEY quota');
    const keyId = randomUUID();
    const key = `mmk_${randomBytes(32).toString('base64url')}`;
    this.db.query('INSERT INTO keys (key_id, key_hash, quota_bytes, status, label, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(keyId, hash(key), quotaBytes, 'active', label ?? null, new Date().toISOString());
    return { keyId, key };
  }

  list() {
    return this.db.query<Key & { label: string | null; createdAt: string }, []>(
      `SELECT ${fields}, label, created_at AS createdAt FROM keys ORDER BY created_at, key_id`,
    ).all();
  }

  revoke(keyId: string) {
    return this.db.query("UPDATE keys SET status = 'revoked' WHERE key_id = ?").run(keyId).changes > 0;
  }

  lookup(key: string) {
    return this.db.query<Key, [string]>(`SELECT ${fields} FROM keys WHERE key_hash = ?`).get(hash(key));
  }

  status(keyId: string) {
    return this.db.query<{ status: KeyStatus }, [string]>('SELECT status FROM keys WHERE key_id = ?').get(keyId)?.status;
  }

  flush(keyId: string, usedBytes: number) {
    this.db.query(`UPDATE keys SET used_bytes = ?2, status = CASE
      WHEN status = 'active' AND quota_bytes != ${UNLIMITED_RELAY_QUOTA} AND ?2 >= quota_bytes THEN 'exhausted' ELSE status END WHERE key_id = ?1`).run(keyId, usedBytes);
  }

  close() { this.db.close(); }
}
