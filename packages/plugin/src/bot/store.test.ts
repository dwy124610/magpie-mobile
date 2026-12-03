import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomId } from '@magpie-mobile/protocol';
import { addMessage, BotStore, BOT_APPROVAL_MS } from './store';

const now = Date.parse('2026-12-03T05:00:00Z');
test('keeps the latest 50 cards, read cursor, atomic permissions and reminders across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-store-test-'));
  const path = join(dir, 'bot.json');
  try {
    const store = new BotStore(path, () => now);
    store.edit(data => {
      data.config.enabled = true;
      data.config.rules.checkinAlert = false;
      for (let i = 0; i < 50; i++) addMessage(data, { role: 'user', status: 'done', text: `问题 ${i}` }, now);
      const message = addMessage(data, { role: 'system_alert', status: 'done', card: {
        cardType: 'alert', category: 'cooldown', title: 'A 冷却', status: 'active', severity: 'danger', summary: '429', actions: [],
      } }, now);
      data.dedupe.push({ key: 'test', active: true, category: 'cooldown', level: 2, messageId: message.id, touchedAt: now });
      return true;
    });
    expect(store.current.messages).toHaveLength(50);
    expect(store.current.messages[0]?.text).toBe('问题 1');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const firstAlert = store.current.messages.at(-1)!;
    expect(store.cursor().summary.unread).toBe(1);
    expect(store.markRead(randomId()).readThrough).toBe(0);
    expect(store.markRead(firstAlert.id).readThrough).toBe(firstAlert.order);
    expect(store.markRead(store.current.messages[0]!.id).readThrough).toBe(firstAlert.order);
    const restarted = new BotStore(path, () => now + 1000);
    expect(restarted.cursor().summary.unread).toBe(0);
    restarted.clear();
    expect(restarted.current.messages).toEqual([firstAlert]);
    expect(restarted.current.dedupe[0]?.key).toBe('test');
    expect(restarted.current.config.rules.checkinAlert).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('expires pending approvals and never retries a claimed write after restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-approval-test-'));
  const path = join(dir, 'bot.json');
  try {
    const store = new BotStore(path, () => now);
    const ids = [randomId(), randomId()];
    const preview = [{ label: '路由组', before: '仍在使用', after: '已删除' }];
    store.edit(data => {
      for (const [index, id] of ids.entries()) {
        const expiresAt = now + BOT_APPROVAL_MS;
        const message = addMessage(data, { role: 'assistant', status: index ? 'working' : 'done',
          card: { cardType: 'mutation', title: '删除测试组', status: index ? 'working' : 'pending_confirm',
            approvalId: id, confirmLabel: '删除这个路由组', diffs: preview, expiresAt: new Date(expiresAt).toISOString() } }, now);
        data.approvals.push({ id, expiresAt, messageId: message.id, status: index ? 'executing' : 'pending', preview: 'fixture',
          action: { method: 'group.delete', params: { groupId: 'sandbox' } } });
      }
      addMessage(data, { role: 'assistant', status: 'done', card: {
        cardType: 'mutation', title: '删除旧测试组', status: 'cancelled', diffs: preview,
      } }, now);
      return true;
    });
    const restarted = new BotStore(path, () => now + BOT_APPROVAL_MS);
    expect(restarted.current.approvals.map(item => item.status)).toEqual(['expired', 'failed']);
    expect(restarted.current.messages.map(item => item.card)).toMatchObject([
      { status: 'expired', diffs: [] }, { status: 'failed', diffs: [] }, { status: 'cancelled', diffs: [] },
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
