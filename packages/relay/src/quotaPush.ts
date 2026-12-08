import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { pushBindingSchema, pushSecretSchema, pushTicketNonce, pushTicketSchema, pushTopicSchema, randomId, randomSecret, relayAccessHash, transportId, verifyRelayChallenge } from '@magpie-mobile/protocol';
import { z } from 'zod';
import type { PushTopic } from '@magpie-mobile/protocol';

const minute = 60_000;
const day = 1_440 * minute;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const expoToken = z.string().max(120).regex(/^(?:ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]{12,96}\]$/);
const scopedBinding = pushBindingSchema.extend({ topic: pushTopicSchema.optional() });
const challengeSchema = scopedBinding.extend({ token: expoToken, ticket: pushTicketSchema });
const confirmationSchema = z.strictObject({ id: transportId, nonce: pushSecretSchema });
const sendSchema = scopedBinding.extend({ alertId: transportId, expiresAt: z.number().int().positive() });
// A topic-scoped binding can share the existing database without replacing a quota grant.
const mobileBinding = (mobileId: string, topic: PushTopic = 'quota') => topic === 'quota' ? mobileId : 'modeltrace:' + mobileId;
const reply = (status: number, details: object = {}) => Response.json(details, {
  status, headers: { 'Cache-Control': 'no-store' },
});
const expoMessageSchema = z.object({
  status: z.enum(['ok', 'error']), id: z.string().optional(), details: z.object({ error: z.string().optional() }).optional(),
});

type Message = { to: string; title: string; body: string; data: Record<string, string>; ttl: number; priority?: 'high' };
type Grant = { id: string; mac: string; mobile: string; token: string; expires: number };
type Delivery = {
  seq: number; grant: string; mac: string; mobile: string; alert: string; token: string; receipt: string | null; attempts: number; expires: number;
};

export class QuotaPush {
  private readonly db: Database;
  private readonly timer: ReturnType<typeof setInterval>;
  private active?: Promise<void>;

  constructor(path: string, private readonly accessToken: string, private readonly fetcher = fetch, private readonly now = Date.now,
    private readonly report: () => void = () => console.warn('Quota push delivery storage unavailable')) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      try { closeSync(openSync(path, 'wx', 0o600)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if (!lstatSync(path).isFile()) throw new Error('Expected a regular quota push data file');
      chmodSync(path, 0o600);
    }
    this.db = new Database(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS quota_push_challenges (
        id TEXT PRIMARY KEY, nonce TEXT NOT NULL, token TEXT NOT NULL, mac TEXT NOT NULL,
        mobile TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS quota_push_grants (
        id TEXT PRIMARY KEY, mac TEXT NOT NULL, mobile TEXT NOT NULL, token TEXT NOT NULL, expires INTEGER NOT NULL,
        UNIQUE (mac, mobile)
      );
      CREATE TABLE IF NOT EXISTS quota_push_deliveries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, grant_id TEXT NOT NULL REFERENCES quota_push_grants(id) ON DELETE CASCADE,
        alert TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, next INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued', receipt TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        UNIQUE (grant_id, alert)
      );
      CREATE INDEX IF NOT EXISTS quota_push_next ON quota_push_deliveries(status, next);
      UPDATE quota_push_deliveries SET status = 'unknown' WHERE status = 'sending';
    `);
    this.timer = setInterval(() => this.kick(), 5_000);
    (this.timer as unknown as NodeJS.Timeout).unref?.();
  }

  async close() {
    clearInterval(this.timer);
    await this.active;
    this.db.close();
  }

  async request(operation: string, request: Request): Promise<Response> {
    if (request.method !== 'POST') return reply(405);
    let raw: unknown;
    try { raw = await request.json(); } catch { return reply(400); }
    if (operation === 'challenge') return this.challenge(raw);
    if (operation === 'confirm') return this.confirm(raw);
    const grant = this.grant(request);
    if (!grant) return reply(403);
    if (operation === 'revoke') {
      this.db.query('DELETE FROM quota_push_grants WHERE id = ?').run(grant.id);
      return reply(200, { ok: true });
    }
    if (operation === 'verify') {
      const input = scopedBinding.safeParse(raw);
      return input.success && input.data.macId === grant.mac && mobileBinding(input.data.mobileId, input.data.topic) === grant.mobile
        ? reply(200, { ok: true, expiresAt: grant.expires }) : reply(403);
    }
    if (operation !== 'send') return reply(404);
    const input = sendSchema.safeParse(raw);
    if (!input.success) return reply(400);
    const { macId, mobileId, alertId, expiresAt, topic } = input.data;
    if (grant.mac !== macId || grant.mobile !== mobileBinding(mobileId, topic)) return reply(403);
    const now = this.now();
    const duplicate = this.db.query('SELECT seq FROM quota_push_deliveries WHERE grant_id = ? AND alert = ?').get(grant.id, alertId);
    if (duplicate) return reply(202, { ok: true });
    if (expiresAt <= now) return reply(410);
    const rate = this.db.query<{ total: number }, [string, number]>(
      'SELECT count(*) AS total FROM quota_push_deliveries WHERE grant_id = ? AND created > ?').get(grant.id, now - minute)?.total ?? 0;
    if (rate >= 10) return reply(429);
    this.db.query('INSERT INTO quota_push_deliveries (grant_id, alert, created, expires, next) VALUES (?, ?, ?, ?, ?)')
      .run(grant.id, alertId, now, Math.min(grant.expires, expiresAt, now + day), now);
    this.kick();
    return reply(202, { ok: true });
  }

  private grant(request: Request): Grant | null {
    const capability = pushSecretSchema.safeParse(/^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]);
    if (!capability.success) return null;
    return this.db.query<Grant, [string, number]>('SELECT * FROM quota_push_grants WHERE id = ? AND expires > ?')
      .get(hash(capability.data), this.now());
  }

  private async challenge(raw: unknown) {
    const input = challengeSchema.safeParse(raw);
    if (!input.success) return reply(400);
    const { token, macId, mobileId, ticket, topic } = input.data;
    const now = this.now();
    const ticketNonce = pushTicketNonce(mobileId, relayAccessHash(token), ticket.expiresAt, topic);
    if (ticket.expiresAt <= now || ticket.expiresAt > now + 5 * minute ||
        !verifyRelayChallenge(ticket.publicKey, macId, ticketNonce, ticket.signature)) return reply(403);
    const limit = this.db.query<{ total: number }, [number, string]>(
      'SELECT count(*) AS total FROM quota_push_challenges WHERE created > ? AND token = ?').get(now - 3 * minute, token)?.total ?? 0;
    const globalLimit = this.db.query<{ total: number }, [number]>(
      'SELECT count(*) AS total FROM quota_push_challenges WHERE created > ?').get(now - minute)?.total ?? 0;
    if (limit >= 2 || globalLimit >= 60) return reply(429);
    const challenge = randomId();
    const nonce = randomSecret();
    this.db.query('INSERT INTO quota_push_challenges (id, nonce, token, mac, mobile, created) VALUES (?, ?, ?, ?, ?, ?)')
      .run(challenge, hash(nonce), token, macId, mobileBinding(mobileId, topic), now);
    try {
      const result = await this.deliver({ to: token, title: 'Magpie 推送验证', body: '返回 Magpie 完成后台推送验证。',
        ttl: 180, priority: 'high', data: { type: 'magpie-quota-challenge', id: challenge, nonce } }, topic);
      if (result.status !== 'ok') return reply(422);
    } catch { return reply(503); }
    return reply(201, { id: challenge });
  }

  private confirm(raw: unknown) {
    const input = confirmationSchema.safeParse(raw);
    if (!input.success) return reply(400);
    const now = this.now();
    const capability = randomSecret();
    const expiresAt = now + 90 * day;
    const confirmed = this.db.transaction(() => {
      const pending = this.db.query<{ token: string; mac: string; mobile: string }, [string, string, number]>(
        'SELECT token, mac, mobile FROM quota_push_challenges WHERE id = ? AND nonce = ? AND created > ? AND used = 0')
        .get(input.data.id, hash(input.data.nonce), now - 3 * minute);
      if (!pending) return false;
      this.db.query('UPDATE quota_push_challenges SET used = 1 WHERE id = ?').run(input.data.id);
      this.db.query('DELETE FROM quota_push_grants WHERE mac = ? AND mobile = ?').run(pending.mac, pending.mobile);
      this.db.query('INSERT INTO quota_push_grants (id, mac, mobile, token, expires) VALUES (?, ?, ?, ?, ?)')
        .run(hash(capability), pending.mac, pending.mobile, pending.token, expiresAt);
      return true;
    })();
    return confirmed ? reply(201, { capability, expiresAt }) : reply(403);
  }

  private kick() {
    if (!this.active) this.active = this.flush().catch(this.report).finally(() => { this.active = undefined; });
  }

  private expo(endpoint: 'send' | 'getReceipts', body: object) {
    return this.fetcher(`https://exp.host/--/api/v2/push/${endpoint}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.accessToken}` },
      body: JSON.stringify(body),
    });
  }

  private async deliver(message: Message, topic: PushTopic = 'quota') {
    const response = await this.expo('send', { ...message, channelId: topic === 'quota' ? 'subscription-quota' : 'model-fingerprints' });
    if (response.status === 429) return { throttled: true as const, status: 'error' as const, details: undefined };
    if (!response.ok) throw new Error('Push provider unavailable');
    return expoMessageSchema.parse((await response.json() as { data: unknown }).data);
  }

  private async flush() {
    const now = this.now();
    this.db.query('DELETE FROM quota_push_challenges WHERE created <= ?').run(now - 10 * minute);
    this.db.query('DELETE FROM quota_push_grants WHERE expires <= ?').run(now);
    this.db.query('DELETE FROM quota_push_deliveries WHERE created <= ?').run(now - 2 * day);
    this.db.query("UPDATE quota_push_deliveries SET status = 'done' WHERE status = 'queued' AND expires <= ?").run(now);
    const entries = this.db.query<Delivery, [number]>(`
      SELECT d.seq, d.grant_id AS grant, g.mac, g.mobile, d.alert, g.token, d.receipt, d.attempts, d.expires
      FROM quota_push_deliveries d JOIN quota_push_grants g ON g.id = d.grant_id
      WHERE d.status IN ('queued', 'ticket') AND d.next <= ? ORDER BY d.next LIMIT 20
    `).all(now);
    for (const entry of entries) {
      if (entry.receipt) await this.checkReceipt(entry);
      else await this.deliverAlert(entry);
    }
  }

  private async deliverAlert(entry: Delivery) {
    const now = this.now();
    const claim = this.db.query("UPDATE quota_push_deliveries SET status = 'sending' WHERE seq = ? AND status = 'queued' AND expires > ?")
      .run(entry.seq, now);
    if (!claim.changes) return;
    try {
      const topic = entry.mobile.startsWith('modeltrace:') ? 'modeltrace' : 'quota';
      const result = await this.deliver({
        to: entry.token, title: 'Magpie', body: topic === 'modeltrace' ? 'Magpie 管家有一条模型指纹巡检提醒' : 'Magpie 管家有一条订阅额度提醒',
        ttl: Math.ceil((entry.expires - now) / 1000),
        data: { type: topic === 'modeltrace' ? 'magpie-modeltrace-alert' : 'magpie-quota-alert', macId: entry.mac, alertId: entry.alert },
      }, topic);
      if ('throttled' in result && entry.attempts < 5) this.db.query("UPDATE quota_push_deliveries SET status = 'queued', attempts = attempts + 1, next = ? WHERE seq = ?")
        .run(this.now() + minute * 2 ** entry.attempts, entry.seq);
      else if ('id' in result && result.status === 'ok' && result.id) this.db.query("UPDATE quota_push_deliveries SET status = 'ticket', receipt = ?, next = ? WHERE seq = ?")
        .run(result.id, this.now() + 15 * minute, entry.seq);
      else this.complete(entry, result.details?.error);
    } catch {
      // Expo may accept a send before its HTTP response is lost.
      this.db.query("UPDATE quota_push_deliveries SET status = 'unknown' WHERE seq = ?").run(entry.seq);
    }
  }

  private async checkReceipt(entry: Delivery) {
    try {
      const response = await this.expo('getReceipts', { ids: [entry.receipt] });
      if (response.ok) {
        const body = await response.json() as { data?: Record<string, unknown> };
        const result = expoMessageSchema.safeParse(body.data?.[entry.receipt!]);
        if (result.success) return this.complete(entry, result.data.details?.error);
      }
    } catch { /* Do not resend a push while checking its receipt. */ }
    this.db.query('UPDATE quota_push_deliveries SET next = ? WHERE seq = ?').run(this.now() + 30 * minute, entry.seq);
  }

  private complete(entry: Delivery, reason?: string) {
    if (reason === 'DeviceNotRegistered') this.db.query('DELETE FROM quota_push_grants WHERE id = ?').run(entry.grant);
    else this.db.query("UPDATE quota_push_deliveries SET status = 'done' WHERE seq = ?").run(entry.seq);
  }
}
