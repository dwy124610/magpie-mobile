import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botFixture } from '../../../../scripts/bot-fixture';
import { applyInspection, inspect } from './monitor';
import { BotStore, defaultBotConfig } from './store';

const noon = Date.parse('2026-12-03T04:00:00Z');
test('five rules respect observed fields, business windows, thresholds and Beijing time', () => {
  const fixture = botFixture({ now: () => noon });
  const caps = fixture.host.bot.capabilities;
  const rules = defaultBotConfig.rules;
  const snapshot = fixture.state;
  const categories = () => inspect(snapshot, rules, caps, noon).map(signal => signal.category);
  expect(categories()).not.toContain('cooldown');
  snapshot.inspectionFailures = [{id:'failed', model:'codex/test', at:new Date(noon).toISOString(), statusCode:503}];
  expect(new Set(categories())).toEqual(new Set(['cooldown', 'quota_low', 'reset_waste', 'account_expired', 'reset_card_expiring', 'checkin_missed']));
  const checkin = snapshot.quotas[0]!.checkin!;
  checkin.lastMessage = undefined;
  expect(categories()).not.toContain('checkin_missed');
  const afterHour = inspect(snapshot, rules, caps, noon + 60 * 60_000).find(signal => signal.category === 'checkin_missed');
  expect(afterHour?.card.title).toBe('2 个账号待签到');
  expect(afterHour?.card.actions[0]?.label).toBe('为所有支持的账号签到');
  const window = snapshot.quotas[0]!.windows[0]!;
  window.usedPercent = undefined;
  expect(categories()).not.toContain('quota_low');
  window.usedPercent = 100;
  window.aside = true;
  expect(categories()).not.toContain('quota_low');
  window.aside = false;
  window.usedPercent = 89.9;
  expect(categories()).not.toContain('quota_low');
  window.usedPercent = 90;
  expect(categories()).toContain('quota_low');
  const spare = snapshot.quotas[1]!.windows[0]!;
  spare.usedPercent = 70;
  expect(categories()).not.toContain('reset_waste');
  spare.usedPercent = 69;
  spare.resetsAt = new Date(noon + 30 * 60_000).toISOString();
  expect(categories()).not.toContain('reset_waste');
  spare.resetsAt = new Date(noon + 29.9 * 60_000).toISOString();
  expect(categories()).toContain('reset_waste');
});

test('a quota cycle keeps one ID, upgrades once, preserves unknown observations and survives restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-monitor-test-'));
  const path = join(dir, 'bot.json');
  try {
    const fixture = botFixture({ now: () => noon, mode: 'all429' });
    const caps = fixture.host.bot.capabilities;
    const store = new BotStore(path, () => noon);
    store.edit(data => {
      data.config.enabled = true;
      data.config.rules = { ...defaultBotConfig.rules, cooldownAlert: false, resetWasteAlert: false, expiryAlert: false, checkinAlert: false };
      return true;
    });
    const window = fixture.state.quotas[0]!.windows[0]!;
    const cycle = window.resetsAt!;
    window.resetsAt = undefined;
    applyInspection(store, fixture.state, caps, noon);
    const message = store.current.messages[0]!;
    expect(message.card).toMatchObject({ severity: 'warning', status: 'active' });
    store.markRead(message.id);
    window.resetsAt = cycle;
    applyInspection(store, fixture.state, caps, noon + 1000);
    expect(store.current.messages).toHaveLength(1);
    window.usedPercent = 100;
    applyInspection(store, fixture.state, caps, noon + 2000);
    expect(store.current.messages[0]).toMatchObject({ id: message.id, card: { severity: 'danger' } });
    expect(store.cursor().summary.unread).toBe(1);
    const restarted = new BotStore(path, () => noon + 3000);
    const revision = restarted.current.revision;
    applyInspection(restarted, fixture.state, caps, noon + 4000);
    expect(restarted.current.revision).toBe(revision);
    window.usedPercent = undefined;
    applyInspection(restarted, fixture.state, caps, noon + 5000);
    expect(restarted.current.messages[0]?.card).toMatchObject({ status: 'active' });
    window.usedPercent = 30;
    applyInspection(restarted, fixture.state, caps, noon + 6000);
    expect(restarted.current.messages[0]?.card).toMatchObject({ status: 'recovered' });
    window.usedPercent = 94;
    window.resetsAt = new Date(Date.parse(cycle) + 600_000).toISOString();
    applyInspection(restarted, fixture.state, caps, noon + 7000);
    expect(restarted.current.messages).toHaveLength(2);
    expect(restarted.current.messages[1]?.id).not.toBe(message.id);
    expect(fixture.prompts).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a 5h reset reminder survives timestamp jitter and a restart, and alerts again next cycle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-monitor-test-'));
  const path = join(dir, 'bot.json');
  try {
    const fixture = botFixture({ now: () => noon });
    const caps = fixture.host.bot.capabilities;
    const store = new BotStore(path, () => noon);
    store.edit(data => {
      data.config.enabled = true;
      data.config.rules = { ...defaultBotConfig.rules, cooldownAlert: false, quotaLowAlert: false, expiryAlert: false, checkinAlert: false };
      return true;
    });
    const window = fixture.state.quotas[1]!.windows[0]!;
    const reset = noon + 20 * 60_000;
    window.resetsAt = new Date(reset - 1000).toISOString();
    applyInspection(store, fixture.state, caps, noon);
    const id = store.current.messages[0]!.id;
    store.markRead(id);

    const restarted = new BotStore(path, () => noon + 31_000);
    window.resetsAt = new Date(reset).toISOString();
    applyInspection(restarted, fixture.state, caps, noon + 31_000);
    expect(restarted.current.messages).toHaveLength(1);
    expect(restarted.current.messages[0]).toMatchObject({ id, card: { status: 'active', metrics: [{ value: '2026-12-03 12:20（北京时间）' }] } });
    expect(restarted.cursor().summary.unread).toBe(0);

    window.usedPercent = 75;
    applyInspection(restarted, fixture.state, caps, noon + 62_000);
    window.usedPercent = 35;
    applyInspection(restarted, fixture.state, caps, noon + 93_000);
    expect(restarted.current.messages).toHaveLength(1);
    expect(restarted.current.messages[0]).toMatchObject({ id, card: { status: 'active' } });
    expect(restarted.cursor().summary.unread).toBe(0);

    window.resetsAt = new Date(reset + 5 * 60 * 60_000).toISOString();
    applyInspection(restarted, fixture.state, caps, noon + 5 * 60 * 60_000);
    expect(restarted.current.messages).toHaveLength(2);
    expect(restarted.current.messages[0]).toMatchObject({ id, card: { status: 'recovered' } });
    expect(restarted.cursor().summary.unread).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
