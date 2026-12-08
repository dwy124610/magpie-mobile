import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BotEvent, BotMessage } from '@magpie-mobile/protocol';
import { botFixture, FIXTURE_BACKUP, FIXTURE_PRIMARY, fixtureMac } from '../../../../scripts/bot-fixture';
import type { inspectionNotification } from './monitor';
import { BotService } from './service';
import { BOT_APPROVAL_MS } from './store';
import type { Snapshot } from './types';

async function setup(run: (value: {
  fixture: ReturnType<typeof botFixture>; service: BotService; events: BotEvent[]; advance: (ms: number) => void;
  sample: () => Promise<Snapshot>; notices: NonNullable<ReturnType<typeof inspectionNotification>>[];
}) => Promise<void>) {
  let now = Date.parse('2026-12-03T05:30:00Z');
  const fixture = botFixture({ now: () => now });
  const dir = mkdtempSync(join(tmpdir(), 'bot-service-test-'));
  const events: BotEvent[] = [];
  const notices: NonNullable<ReturnType<typeof inspectionNotification>>[] = [];
  let latest: Snapshot | undefined;
  let service: BotService;
  const sample = async () => {
    latest = await fixture.host.collect(fixtureMac, (latest?.revision ?? 0) + 1);
    service.observe(latest);
    return latest;
  };
  service = new BotService({ host: fixture.host, path: join(dir, 'state.json'), event: event => events.push(event),
    notify: async notice => { notices.push(notice); }, sample, current: () => latest, now: () => now });
  try {
    await service.request({ method: 'bot.configure', params: { enabled: true, primaryModel: FIXTURE_PRIMARY, primaryAccountPin: 'seat-a',
      fallbackModel: FIXTURE_BACKUP, fallbackAccountPin: 'seat-b' } });
    await sample();
    await run({ fixture, service, events, notices, advance: ms => { now += ms; }, sample });
  } finally { service.stop(); rmSync(dir, { recursive: true, force: true }); }
}

test('Mac notifications batch new findings and escalations from one inspection when enabled', async () => setup(async ({ fixture, service, sample, notices, advance }) => {
  expect(notices).toEqual([]);
  await service.request({ method: 'bot.configure', params: { macSystemNotify: true } });
  await sample();
  expect(notices).toEqual([]);

  const main = fixture.state.quotas[0]!.windows[0]!;
  const backup = fixture.state.quotas[1]!.windows[0]!;
  main.usedPercent = 100;
  backup.usedPercent = 96;
  advance(31_000);
  await sample();
  expect(notices).toEqual([{ subtitle: '2 条巡检提醒',
    body: '主力号 A的weekly已耗尽 · 已用 100%，剩余 0%。 重置时间 2026-12-04 13:30（北京时间）\n' +
      '备用号 B的5h额度将用完 · 已用 96%，剩余 4%。 重置时间 2026-12-03 13:50（北京时间）' }]);
  advance(31_000);
  await sample();
  expect(notices).toHaveLength(1);

  backup.usedPercent = 100;
  advance(31_000);
  await sample();
  expect(notices[1]).toEqual({ subtitle: '备用号 B的5h已耗尽',
    body: '已用 100%，剩余 0%。 重置时间 2026-12-03 13:50（北京时间）' });

  await service.request({ method: 'bot.configure', params: { macSystemNotify: false } });
  main.resetsAt = '2026-12-11T05:30:00Z';
  await sample();
  expect(service.state().config.macSystemNotify).toBe(false);
  expect(notices).toHaveLength(2);
}));

test('a new 5h reset notification shows the account and is not sent again when reset time shifts', async () => setup(async ({ fixture, service, sample, notices, advance }) => {
  await service.request({ method: 'bot.configure', params: { macSystemNotify: true } });
  const window = fixture.state.quotas[1]!.windows[0]!;
  window.resetsAt = '2026-12-03T10:50:59Z';
  advance(5 * 60 * 60_000);
  await sample();
  expect(notices).toEqual([{ subtitle: '备用号 B的5h快重置',
    body: '还有 65% 额度可用。 重置时间 2026-12-03 18:50（北京时间）' }]);
  window.resetsAt = '2026-12-03T10:51:00Z';
  advance(31_000);
  await sample();
  expect(notices).toHaveLength(1);
  const card = service.state().messages.at(-1)?.card;
  expect(card).toMatchObject({ title: '备用号 B的5h快重置', metrics: [{ value: '2026-12-03 18:51（北京时间）' }] });
}));

async function waitOn(service: BotService, id: string): Promise<BotMessage> {
  const until = Date.now() + 3_000;
  do {
    const message = service.store.current.messages.find(message => message.id === id);
    if (message && message.status !== 'working') return message;
    await Bun.sleep(15);
  } while (Date.now() < until);
  throw new Error('Timed out waiting for Bot card');
}

test('self-test is a draft, config merges, and locally read results continue during all-429 and live probes', async () => setup(async ({ fixture, service }) => {
  const tested = await service.request({ method: 'bot.selfTest', params: { slot: 'primary', target: { model: FIXTURE_BACKUP, accountPin: 'seat-b' } } });
  expect(tested.botSelfTest).toMatchObject({ ok: true, target: { model: FIXTURE_BACKUP } });
  expect(service.state().config.primaryModel).toBe(FIXTURE_PRIMARY);
  await service.request({ method: 'bot.configure', params: { primaryAccountPin: null } });
  expect(service.state().config.primaryAccountPin).toBeUndefined();
  await Promise.all([
    service.request({ method: 'bot.configure', params: { fallbackModel: FIXTURE_PRIMARY, fallbackAccountPin: 'seat-b' } }),
    service.request({ method: 'bot.configure', params: { rules: { checkinAlert: false } } }),
  ]);
  expect(service.state().config).toMatchObject({ fallbackModel: FIXTURE_PRIMARY, fallbackAccountPin: 'seat-b', rules: { checkinAlert: false } });
  fixture.control.mode = 'all429';
  const ask = await service.request({ method: 'bot.ask', params: { text: '自由提问' } });
  expect(ask.botReceipt?.status).toBe('queued');
  const first = await waitOn(service, ask.botReceipt!.messageId);
  expect(first.status).toBe('failed');
  const live = await service.request({ method: 'bot.ask', params: { text: '现在测速' } });
  expect(live.botReceipt?.status).toBe('queued');
  for (const preset of ['health', 'quotas', 'speed', 'config'] as const) {
    expect((await service.request({ method: 'bot.ask', params: { text: preset, preset } })).botReceipt?.status).toBe('completed');
  }
  const speed = await waitOn(service, live.botReceipt!.messageId);
  expect(speed.card).toMatchObject({ cardType: 'speed_rank', items: [{ ok: false }, { ok: false }, { ok: false }] });
  expect(fixture.actions).toHaveLength(0);
}));

test('one quick write updates the original alert and the actual account; check-in reports partial success', async () => setup(async ({ fixture, service }) => {
  const message = service.state().messages.find(message => message.card?.cardType === 'alert' && message.card.category === 'account_expired')!;
  const card = message.card!;
  if (card.cardType !== 'alert') throw new Error('missing alert');
  const button = card.actions.find(action => action.kind === 'rpc')!;
  const action = { method: 'bot.runQuickAction', params: { messageId: message.id, actionId: button.id } } as const;
  await Promise.all([service.request(action), service.request(action)]);
  expect(await waitOn(service, message.id)).toMatchObject({ card: { status: 'handled' }, effect: {
    status: 'applied', diffs: [{ label: '账号状态', before: '已启用', after: '已停用' }],
  } });
  expect(fixture.actions.filter(action => action.method === 'account.update')).toHaveLength(1);
  expect(fixture.state.quotas.find(account => account.accountPin === 'seat-d')?.enabled).toBe(false);
  const miss = service.state().messages.find(message => message.card?.cardType === 'alert' && message.card.category === 'checkin_missed')!;
  if (miss.card?.cardType !== 'alert') throw new Error('missing check-in alert');
  await service.request({ method: 'bot.runQuickAction', params: { messageId: miss.id, actionId: miss.card.actions[0]!.id } });
  expect(await waitOn(service, miss.id)).toMatchObject({ effect: { status: 'failed', diffs: [{ after: '1 / 2 个' }] } });
}));

test('local shortcuts still return results when all upstream job slots are occupied', async () => setup(async ({ fixture, service }) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const complete = fixture.host.bot.complete;
  fixture.host.bot.complete = async (...args) => {
    await promise;
    return complete(...args);
  };
  const jobs: string[] = [];
  try {
    for (let index = 0; index < 5; index++) {
      const reply = await service.request({ method: 'bot.ask', params: { text: `自由提问 ${index}` } });
      expect(reply.botReceipt?.status).toBe('queued');
      jobs.push(reply.botReceipt!.messageId);
    }
    await expect(service.request({ method: 'bot.ask', params: { text: '另一条自由提问' } })).rejects.toMatchObject({ code: 'CONFLICT' });
    for (const preset of ['health', 'quotas', 'speed', 'config'] as const) {
      const reply = await service.request({ method: 'bot.ask', params: { text: preset, preset } });
      expect(reply.botReceipt?.status).toBe('completed');
    }
  } finally {
    resolve();
    await Promise.all(jobs.map(id => waitOn(service, id)));
  }
}));

test('each destructive action uses a persisted approval; cancel/expiry write nothing, duplicate confirm writes once', async () => setup(async ({ fixture, service, advance }) => {
  const variants = [
    ['为备用号 B使用重置卡', 'quota.spendReset'], ['删除路由组待删测试组', 'group.delete'], ['删除待删 Profile', 'profile.delete'],
  ] as const;
  for (const [text, method] of variants) {
    for (const decision of ['cancel', 'expire', 'confirm'] as const) {
      const queued = await service.request({ method: 'bot.ask', params: { text } });
      const id = queued.botReceipt!.messageId;
      let message = await waitOn(service, id);
      if (method === 'quota.spendReset') {
        if (message.card?.cardType !== 'insight') throw new Error('missing reset window options');
        expect(message.card.actions).toHaveLength(2);
        await service.request({ method: 'bot.runQuickAction', params: { messageId: message.id, actionId: message.card.actions![0]!.id } });
        message = await waitOn(service, id);
      }
      const card = message.effect ?? message.card;
      if (!card || card.cardType !== 'mutation' || !card.approvalId) throw new Error('missing confirmation');
      expect(card.status).toBe('pending_confirm');
      expect(fixture.actions.filter(action => action.method === method)).toHaveLength(0);
      if (decision === 'expire') advance(BOT_APPROVAL_MS);
      const confirm = { method: 'bot.confirmAction', params: { approvalId: card.approvalId, decision: decision === 'cancel' ? 'cancel' : 'confirm' } } as const;
      const outcomes = await Promise.all([service.request(confirm), service.request(confirm)]);
      expect(outcomes[0].botOutcome?.status).toBe(decision === 'expire' ? 'expired' : decision === 'cancel' ? 'cancelled' : 'confirmed');
      expect(outcomes[1]).toEqual(outcomes[0]);
      expect(fixture.actions.filter(action => action.method === method)).toHaveLength(decision === 'confirm' ? 1 : 0);
      const final = await waitOn(service, id);
      const effect = final.effect ?? final.card;
      expect(effect?.cardType === 'mutation' && effect.diffs).toEqual(decision === 'confirm' ? card.diffs : []);
    }
  }
}));
