import { expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectionReportMessageId, reportRunIdFromMessage } from '@magpie-mobile/protocol';
import type { ModelTraceReport } from '@magpie-mobile/protocol';
import { botFixture, fixtureMac } from '../../../scripts/bot-fixture';
import { BotService } from './bot/service';
import { createModelTraceCaller, readModelTraceReports } from './modelTrace';
import { modelTraceReportLink } from './modelTraceLocal';
import { SubscriptionPush } from './subscriptionPush';

const now = Date.parse('2026-12-09T10:00:00Z');
const report = (sequence: number, counts: Partial<ModelTraceReport['counts']> = {}) => ({
  sequence, runId: randomUUID(), startedAt: now - 1000, finishedAt: now, status: 'completed' as const, reason: null,
  baseline: { runId: randomUUID(), startedAt: now - 90_000 }, comparison: 'compared' as const, accounts: 3, total: 3,
  counts: { newLuna: 0, restored: 0, continuing: 0, modelRestored: 0, incomparable: 0, ...counts }, results: [],
});

test('Bot saves one openable report per run before notifying, including a normal run and after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-modeltrace-reports-'));
  const fixture = botFixture({ now: () => now });
  const reports = [report(1, { newLuna: 2, restored: 1 }), report(2)];
  const notices: string[] = [];
  const ids = reports.map(item => inspectionReportMessageId(item.runId));
  const afters: number[] = [];
  let service: BotService;
  function create() {
    return new BotService({ path: join(dir, 'bot.json'), host: fixture.host, current: () => undefined,
      sample: () => fixture.host.collect(fixtureMac, 1), event: () => {}, online: () => true, now: () => now,
      inspectionReports: async after => {
        afters.push(after);
        return { reports: reports.filter(item => item.sequence > after).slice(0, 1), nextAfter: after === 0 ? 1 : null };
      },
      notify: async ({ body }) => {
        expect(service.store.current.messages.some(item => item.id === ids[notices.length])).toBe(true);
        notices.push(body);
      },
    });
  }
  service = create();
  try {
    await service.request({ method: 'bot.configure', params: { enabled: true, macSystemNotify: true } });
    service.start();
    await Promise.all([service.syncInspectionReports(), service.syncInspectionReports()]);
    expect(notices).toEqual(['已恢复 1 · 新增 Luna 降智 2 · 持续 Luna 降智 0', '已恢复 0 · 新增 Luna 降智 0 · 持续 Luna 降智 0']);
    const cards = service.state().messages.filter(item => item.role === 'system_alert');
    expect(cards.map(item => reportRunIdFromMessage(item.id))).toEqual(reports.map(item => item.runId));
    expect(cards[1]?.card).toMatchObject({ cardType: 'insight', title: 'ChatGPT 巡检报告' });
    expect(afters).toEqual([0, 1]);
    service.stop();
    service = create();
    service.start();
    await service.syncInspectionReports();
    expect(service.state().messages.map(item => item.id)).toEqual(ids);
    expect(notices).toHaveLength(2);
    expect(afters.at(-1)).toBe(2);
  } finally { service.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('paired reports open over the read-only descriptor when the full ModelTrace bridge is disabled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'modeltrace-report-access-'));
  const item = report(1);
  const capability = 'q'.repeat(43);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    expect(new URL(request.url).pathname).toBe('/v1/reports');
    expect(request.headers.get('X-ModelTrace-Service')).toBe(capability);
    const { input } = await request.json() as { input: { op: string } };
    if (input.op === 'inspectionReports') return Response.json({ reports: [item], nextAfter: null });
    if (input.op === 'inspectionReport') return Response.json({ report: item, changes: [], nextAfter: null });
    return Response.json({ version: 1, readOnly: true, manage: false, active: null, scheduled: true, history: [], blocked: [] });
  } });
  try {
    const descriptors = join(dir, 'model-trace-batch');
    mkdirSync(descriptors, { mode: 0o700 });
    writeFileSync(join(descriptors, 'reports-v1.json'), JSON.stringify({ version: 1, port: server.port, key: capability }), { mode: 0o600 });
    expect((await readModelTraceReports(dir, 0))?.reports[0]?.runId).toBe(item.runId);
    const caller = createModelTraceCaller(dir);
    expect(await caller({ op: 'state' })).toMatchObject({ manage: false, readOnly: true });
    expect(await caller({ op: 'inspectionReport', runId: item.runId })).toMatchObject({ report: { runId: item.runId } });
    expect(await modelTraceReportLink(dir, item.runId)).toEndWith('?runId=' + item.runId + '#resultsTitle');
    await expect(caller({ op: 'start' })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(createModelTraceCaller(dir, 'codex')({ op: 'inspectionReport', runId: item.runId })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  } finally { server.stop(true); rmSync(dir, { recursive: true, force: true }); }
});

test('phone retries the earliest report, submits each batch UUID and resumes after the last accepted push', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-modeltrace-reports-'));
  const path = join(dir, 'push.json');
  const macId = 'm'.repeat(24), mobileId = 'p'.repeat(24);
  const findings = [randomUUID(), randomUUID()].map((id, index) => ({ id, at: Date.now(), sequence: index + 1 }));
  const sent: string[] = [];
  let fail = true;
  const send = async (input: unknown, init?: { body?: unknown }) => {
    expect(String(input)).toBe('https://report-push.invalid/v1/quota-push/send');
    const payload = JSON.parse(String(init?.body));
    expect(payload).toMatchObject({ macId, mobileId, topic: 'modeltrace' });
    sent.push(payload.alertId);
    return new Response(null, { status: fail ? 503 : 200 });
  };
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(send, { preconnect: fetch.preconnect }));
  const make = () => new SubscriptionPush(path, macId, 'https://report-push.invalid/v1/quota-push/', id => id === mobileId, undefined,
    async after => ({ findings: findings.filter(item => item.sequence > after), nextAfter: null }));
  const untilSettled = async (push: SubscriptionPush) => {
    for (let delay = 0; delay < 100 && push['flushing']; delay++) await Bun.sleep(5);
    expect(push['flushing']).toBe(false);
  };
  let push = make();
  try {
    writeFileSync(path, JSON.stringify({ devices: { [mobileId]: { capability: 't'.repeat(43),
      expiresAt: Date.now() + 60_000, alerts: {} } }, revocations: [] }), { mode: 0o600 });
    push.start();
    await untilSettled(push);
    expect(sent).toEqual([findings[0]!.id]);
    expect(JSON.parse(readFileSync(path, 'utf8')).devices[mobileId].reportAfter).toBeUndefined();
    fail = false;
    push['tick']();
    await untilSettled(push);
    expect(sent).toEqual([findings[0]!.id, findings[0]!.id, findings[1]!.id]);
    expect(JSON.parse(readFileSync(path, 'utf8')).devices[mobileId].reportAfter).toBe(2);
    push.stop();
    push = make();
    push.start();
    await untilSettled(push);
    expect(sent).toHaveLength(3);
  } finally { push.stop(); fetcher.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
});
