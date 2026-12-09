import { chmodSync, lstatSync, readFileSync } from 'node:fs';
import {
  forecastSubscription, projectSubscriptionGroup, pushGrantSchema, quotaPushEndpoint, randomId,
  subscriptionAlertLead, transportId,
} from '@magpie-mobile/protocol';
import type { SubscriptionKind, Subscriptions } from '@magpie-mobile/protocol';
import { z } from 'zod';
import { atomicWrite } from './atomic';
import { HostError } from './hostContract';

const minute = 60_000;
const expiry = z.number().int().positive();
const alertSchema = z.strictObject({
  id: transportId, startsAt: expiry, endsAt: expiry, expiresAt: expiry, finished: z.boolean(),
});
const alertKey = z.string().regex(/^(?:[A-Za-z0-9_-]{12}:(?:5h|week)|modeltrace)$/);
const deviceSchema = pushGrantSchema.extend({ alerts: z.record(alertKey, alertSchema), reportAfter: z.number().int().nonnegative().optional() });
const dataSchema = z.strictObject({ devices: z.record(transportId, deviceSchema), revocations: z.array(pushGrantSchema) });
const verificationSchema = z.strictObject({ ok: z.literal(true), expiresAt: expiry });
type Data = z.infer<typeof dataSchema>;
type Grant = z.infer<typeof pushGrantSchema>;
type Alert = z.infer<typeof alertSchema>;
type Projection = ReturnType<typeof projectSubscriptionGroup>;
type ReportPushPage = { findings: { id: string; at: number; sequence?: number }[]; nextAfter: number | null };

export class SubscriptionPush {
  private data?: Data;
  private timer?: ReturnType<typeof setInterval>;
  private flushing = false;
  private reschedule = false;
  private readonly sends = new Map<string, AbortController>();

  constructor(private readonly path: string, private readonly macId: string, private readonly endpoint: string,
    private readonly allowed: (mobileId: string) => boolean, private readonly read?: () => Promise<Subscriptions>,
    private readonly modelTrace?: (after: number) => Promise<ReportPushPage>) {}

  private get topic() { return this.modelTrace ? 'modeltrace' : undefined; }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), minute);
    (this.timer as unknown as NodeJS.Timeout).unref?.();
    this.tick();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.reschedule = false;
    for (const send of this.sends.values()) send.abort();
  }

  enabled(mobileId: string) {
    if (!this.allowed(mobileId)) return false;
    const device = this.load().devices[mobileId];
    return Boolean(device && device.expiresAt > Date.now());
  }

  async register(mobileId: string, capability?: string) {
    if (!capability) return this.revoke(mobileId);
    if (!this.allowed(mobileId)) throw new HostError('FORBIDDEN', '请在电脑上开启后台通知');
    const binding = { macId: this.macId, mobileId, topic: this.topic };
    let grant: Grant;
    try {
      const response = await this.post('verify', capability, binding);
      if (!response.ok) throw new Error();
      const { expiresAt } = verificationSchema.parse(await response.json());
      if (expiresAt <= Date.now()) throw new Error();
      grant = pushGrantSchema.parse({ capability, expiresAt });
    } catch {
      throw new HostError('UNAVAILABLE', '推送授权无法确认，请在手机上重新开启');
    }
    const state = this.load();
    if (state.revocations.some(pending => pending.capability === capability)) {
      throw new HostError('UNAVAILABLE', '推送授权已经关闭，请在手机上重新开启');
    }
    const previous = state.devices[mobileId];
    const allowed = this.allowed(mobileId);
    this.edit(data => {
      if (previous && previous.capability !== grant.capability) this.queueRevocation(data, previous);
      if (allowed) {
        data.devices[mobileId] = { ...grant, alerts: previous?.alerts ?? {}, reportAfter: previous?.reportAfter };
      } else {
        delete data.devices[mobileId];
        this.queueRevocation(data, grant);
      }
    });
    if (previous?.capability !== grant.capability || !allowed) this.sends.get(mobileId)?.abort();
    this.tick();
    if (!allowed) throw new HostError('FORBIDDEN', '该手机的后台通知授权已撤销');
  }

  revoke(mobileId: string) {
    this.sends.get(mobileId)?.abort();
    const device = this.load().devices[mobileId];
    if (!device) return;
    this.edit(data => {
      delete data.devices[mobileId];
      this.queueRevocation(data, device);
    });
    this.tick();
  }

  private queueRevocation(data: Data, grant: Grant) {
    if (data.revocations.some(pending => pending.capability === grant.capability)) return;
    data.revocations.push({ capability: grant.capability, expiresAt: grant.expiresAt });
  }

  private load(): Data {
    if (this.data) return this.data;
    try {
      const file = lstatSync(this.path);
      if (!file.isFile()) throw new Error();
      if ((file.mode & 0o777) !== 0o600 && process.platform !== 'win32') chmodSync(this.path, 0o600);
      this.data = dataSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new HostError('HOST_ERROR', '无法读取本机的额度推送记录');
      this.data = { devices: {}, revocations: [] };
    }
    return this.data;
  }

  private edit(change: (data: Data) => void) {
    const next = structuredClone(this.load());
    change(next);
    atomicWrite(this.path, JSON.stringify(next) + '\n');
    this.data = next;
  }

  private tick() {
    if (!this.timer) return;
    if (this.flushing) {
      this.reschedule = true;
      return;
    }
    this.flushing = true;
    void this.flush().catch(() => console.warn('Magpie Mobile：额度推送等待重试')).finally(() => {
      this.flushing = false;
      if (this.reschedule) {
        this.reschedule = false;
        this.tick();
      }
    });
  }

  private post(operation: string, capability: string, body: object, cancel?: AbortSignal) {
    const timeout = AbortSignal.timeout(5_000);
    return fetch(quotaPushEndpoint(this.endpoint, operation), {
      method: 'POST', signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout, redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capability}` }, body: JSON.stringify(body),
    });
  }

  private async flush() {
    for (const mobileId of Object.keys(this.load().devices)) {
      if (!this.enabled(mobileId)) this.revoke(mobileId);
    }
    for (const item of this.load().revocations) {
      if (!this.timer) return;
      if (item.expiresAt > Date.now()) {
        const reply = await this.post('revoke', item.capability, {}).catch(() => undefined);
        if (!reply || (!reply.ok && reply.status !== 403)) continue;
      }
      this.edit(data => { data.revocations = data.revocations.filter(other => other.capability !== item.capability); });
    }
    if (!this.timer || !Object.keys(this.load().devices).some(mobileId => this.enabled(mobileId))) return;
    if (this.modelTrace) {
      for (const mobileId of Object.keys(this.load().devices)) await this.deliverReports(mobileId, this.modelTrace);
      return;
    }
    const snapshot = await this.read!();
    if (!this.timer || !snapshot.historyAvailable) return;
    const now = Date.now();
    for (const group of snapshot.groups) {
      if (!group.comparable) continue;
      for (const kind of ['5h', 'week'] as const) {
        if (!this.timer) return;
        const forecasts = group.accounts.map(account => {
          const window = account.windows.find(entry => entry.kind === kind);
          return window ? forecastSubscription(window, now) : undefined;
        });
        const count = group.accounts.length;
        const projection = projectSubscriptionGroup(forecasts, count, now);
        const key = `${group.id}:${kind}`;
        this.clearResolvedAlerts(key, projection.points, count, now);
        const { outage } = projection;
        if (outage && outage.startsAt <= now + subscriptionAlertLead(kind)) await this.notify(key, kind, outage, now);
      }
    }
  }

  private async deliverReports(mobileId: string, read: NonNullable<SubscriptionPush['modelTrace']>) {
    let after = this.load().devices[mobileId]?.reportAfter ?? 0;
    while (this.timer && this.enabled(mobileId)) {
      const page = await read(after);
      for (const finding of page.findings) {
        if (!this.timer || !this.enabled(mobileId)) return;
        const expiresAt = finding.at + 120 * minute;
        if (expiresAt > Date.now()) {
          const previous = this.load().devices[mobileId]?.alerts.modeltrace;
          const alert = previous?.id === finding.id ? previous :
            { id: finding.id, startsAt: finding.at, endsAt: expiresAt, expiresAt, finished: false };
          await this.deliver(mobileId, 'modeltrace', alert, expiresAt);
          const sent = this.load().devices[mobileId]?.alerts.modeltrace;
          if (sent?.id !== finding.id || !sent.finished) return;
        }
        if (finding.sequence !== undefined && finding.sequence > after) {
          after = finding.sequence;
          this.edit(data => { if (data.devices[mobileId]) data.devices[mobileId].reportAfter = after; });
        }
      }
      if (!page.nextAfter || page.nextAfter !== after) return;
    }
  }

  private clearResolvedAlerts(key: string, points: Projection['points'], count: number, now: number) {
    const first = points[0];
    const last = points.at(-1);
    if (!count || !first || !last || points.some(point => point.known !== count)) return;
    const resolved = Object.entries(this.load().devices).filter(([, { alerts }]) => {
      const alert = alerts[key];
      if (!alert) return false;
      if (alert.endsAt <= now) return first.available > 0;
      if (last.at < alert.endsAt) return false;
      // A shorter forecasted outage still belongs to the old episode.
      const start = Math.max(now, alert.startsAt);
      let atStart = first;
      for (const point of points) {
        if (point.at > start) break;
        atStart = point;
      }
      return Boolean(atStart?.available) && points.every(point => point.at <= start || point.at >= alert.endsAt || point.available > 0);
    });
    if (!resolved.length) return;
    this.edit(data => {
      for (const [mobileId] of resolved) delete data.devices[mobileId]!.alerts[key];
    });
  }

  private async notify(key: string, kind: SubscriptionKind, outage: NonNullable<Projection['outage']>, observedAt: number) {
    for (const mobileId of Object.keys(this.load().devices)) {
      const now = Date.now();
      if (!this.timer || now > observedAt + minute || outage.startsAt > now + subscriptionAlertLead(kind)) return;
      const device = this.load().devices[mobileId];
      if (!device || !this.enabled(mobileId)) continue;
      const expiresAt = Math.min(now + 15 * minute, outage.startsAt + 15 * minute);
      if (expiresAt <= now) return;
      const alert = device.alerts[key] ?? { id: randomId(), ...outage, expiresAt, finished: false };
      await this.deliver(mobileId, key, alert, expiresAt);
    }
  }

  private async deliver(mobileId: string, key: string, alert: Alert, expiresAt: number) {
    const device = this.load().devices[mobileId];
    if (!device || alert.finished || alert.expiresAt <= Date.now()) return;
    if (device.alerts[key]?.id !== alert.id) this.edit(data => { data.devices[mobileId]!.alerts[key] = alert; });
    const cancel = new AbortController();
    this.sends.set(mobileId, cancel);
    const payload = { macId: this.macId, mobileId, alertId: alert.id, expiresAt: Math.min(alert.expiresAt, expiresAt), topic: this.topic };
    try {
      const response = await this.post('send', device.capability, payload, cancel.signal).catch(() => undefined);
      if (this.load().devices[mobileId]?.capability !== device.capability) return;
      if (response?.status === 403) {
        this.revoke(mobileId);
      } else if (response && (response.ok || (response.status < 500 && ![408, 425, 429].includes(response.status)))) {
        this.edit(data => { data.devices[mobileId]!.alerts[key] = { ...alert, finished: true }; });
      }
    } finally { this.sends.delete(mobileId); }
  }
}
