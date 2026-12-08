import { accountRef, allowedQuotas, beijingTime, botCardSchema, botModelIdSchema, businessWindows, isAlertableCooldown, quotaLink, randomId, timeLabel } from '@magpie-mobile/protocol';
import type { BotAccountRef, BotCard, BotConfig, BotQuickAction } from '@magpie-mobile/protocol';
import { addMessage, amendMessage } from './store';
import type { BotStore, Dedupe } from './store';
import type { BotCapabilities, BoundAction, Quota, Snapshot, StoredAction } from './types';

type Alert = Extract<BotCard, { cardType: 'alert' }>;
type Category = Alert['category'];
const minute = 60_000;
const hour = 60 * minute;
const key = (...parts: Array<string | undefined>) => JSON.stringify(parts);

export function inspectionNotification(alerts: readonly Alert[]) {
  const detail = (card: Alert) => {
    if (card.category === 'checkin_missed' && card.metrics?.length) {
      return card.metrics.slice(0, 2).map(({ label, value }) => `${label}（${value}）`).join('、');
    }
    return [card.summary, ...(card.metrics?.map(({ label, value }) => `${label} ${value}`) ?? [])].join(' ');
  };
  const [first, second] = alerts;
  if (!first) return;
  if (!second) return { subtitle: first.title, body: detail(first) };
  const remaining = alerts.length > 2 ? `\n另有 ${alerts.length - 2} 条，可在管家查看。` : '';
  return { subtitle: `${alerts.length} 条巡检提醒`,
    body: [first, second].map(card => `${card.title} · ${detail(card)}`).join('\n') + remaining };
}

export class CardActions {
  readonly buttons: BotQuickAction[] = [];
  readonly bindings: BoundAction[] = [];
  bind(label: string, command: StoredAction, tone?: 'primary' | 'warning' | 'danger'): BotQuickAction {
    const id = randomId();
    const button = { id, kind: 'rpc', label, tone } as const;
    this.bindings.push({ id, command });
    this.buttons.push(button);
    return button;
  }
  prompt(label: string, query: string): void {
    this.buttons.push({ id: randomId(), kind: 'prompt', label, query });
  }
  quota(target: BotAccountRef): void { this.buttons.push(quotaLink(target)); }
}

export type Signal = Omit<Dedupe, 'active' | 'messageId' | 'touchedAt'> & {
  card: Alert;
  context?: BotAccountRef;
  bindings: BoundAction[];
};
type SignalBody = { category: Category; level?: number; title: string; summary: string; until?: string; metrics?: Alert['metrics'] };

function signal(fingerprint: string, body: SignalBody, actions: CardActions, context?: BotAccountRef, cycle?: string): Signal {
  const { level = 1, category, ...copy } = body;
  return { key: fingerprint, context, accountPin: context?.accountPin, window: context?.window, cycle, category, level,
    card: { cardType: 'alert', category, ...copy, status: 'active', severity: level === 0 ? 'info' : level === 1 ? 'warning' : 'danger',
      actions: actions.buttons }, bindings: actions.bindings };
}

export function inspect(snapshot: Snapshot, rules: BotConfig['rules'], capabilities: BotCapabilities, now: number): Signal[] {
  const quotas = allowedQuotas(snapshot).filter(q => q.enabled);
  const accounts = new Map(quotas.map(q => [q.accountPin, q]));
  const signals: Signal[] = [];
  if (rules.cooldownAlert) for (const seat of snapshot.seatHealth) {
    const q = accounts.get(seat.accountPin);
    if (!q || !isAlertableCooldown(seat) || (seat.restUntil && Date.parse(seat.restUntil) <= now)) continue;
    const model = seat.modelId && (seat.modelId.startsWith(`${q.providerId}/`) ? seat.modelId : `${q.providerId}/${seat.modelId}`);
    const target = accountRef(q, undefined, botModelIdSchema.safeParse(model).data);
    const actions = new CardActions();
    if (seat.canUnrest) actions.bind(`解除${target.displayLabel}冷却`, { kind: 'write', action: { method: 'seat.unrest', params: { restKey: seat.restKey } } });
    actions.prompt('看看还有哪个号能用', '还有哪个号能用');
    signals.push(signal(key('cooldown', seat.restKey, seat.restUntil), {
      category: 'cooldown', level: 2, title: `${target.displayLabel}正在冷却`, summary: seat.reason || '宿主报告此席位暂时不可用。', until: seat.restUntil,
      metrics: seat.restUntil ? [{ label: '预计恢复', value: timeLabel(seat.restUntil) }] : undefined,
    }, actions, target, seat.restUntil));
  }

  for (const q of quotas) {
    const target = accountRef(q);
    const write = (action: Extract<StoredAction, { kind: 'write' }>['action']): StoredAction => ({ kind: 'write', action });
    if (rules.expiryAlert && q.signInStatus === 'expired') {
      const actions = new CardActions();
      if (snapshot.canUpdateAccounts) actions.bind(`停用${target.displayLabel}`, write({ method: 'account.update', params: { accountPin: q.accountPin, enabled: false } }));
      actions.prompt('看看还有哪个号能用', '还有哪个号能用');
      signals.push(signal(key('account_expired', q.accountPin), { category: 'account_expired', level: 2,
        title: `${target.displayLabel}登录已过期`, summary: '继续分配请求可能触发重试。请回 Mac 重新登录。' }, actions, target));
    }
    if (q.signInStatus === 'expired') continue;
    const canReset = capabilities.reset !== 'none' && !!q.resets?.count && (capabilities.reset === 'window' || q.providerId === 'codex');
    const expires = q.resets?.nearestExpiresAt;
    const expiresIn = expires ? Date.parse(expires) - now : Infinity;
    if (rules.expiryAlert && q.resets?.count && !q.resets.autoSpendExpiring && expires && expiresIn > 0 && expiresIn < rules.resetCardLeadHours * hour) {
      const actions = new CardActions();
      if (capabilities.autoReset && q.providerId === 'codex') {
        actions.bind(`为${target.displayLabel}开启临期自动用卡`, write({ method: 'quota.setAutoReset', params: { accountPin: q.accountPin, enabled: true } }));
      }
      if (canReset) actions.bind('使用重置卡', write({ method: 'quota.spendReset', params: { accountPin: q.accountPin } }), 'danger');
      signals.push(signal(key('reset_card_expiring', q.accountPin, expires), {
        category: 'reset_card_expiring', title: `${target.displayLabel}的重置卡即将到期`, summary: `最近一张将于 ${timeLabel(expires)} 到期。`,
      }, actions, target, expires));
    }

    for (const window of businessWindows(q)) {
      const { name, usedPercent: used, resetsAt } = window;
      const resetIn = resetsAt ? Date.parse(resetsAt) - now : Infinity;
      if (used === undefined || resetIn <= 0) continue;
      const item = accountRef(q, name);
      const metrics = resetsAt ? [{ label: '重置时间', value: timeLabel(resetsAt) }] : undefined;
      if (rules.quotaLowAlert && used >= rules.quotaLowThreshold) {
        const actions = new CardActions();
        if (canReset) actions.bind('使用重置卡', write({ method: 'quota.spendReset', params: { accountPin: q.accountPin } }), 'danger');
        actions.prompt('看看还有哪个号能用', '还有哪个号能用');
        actions.quota(item);
        signals.push(signal(key('quota_low', q.accountPin, name, resetsAt), { category: 'quota_low', level: used >= 100 ? 2 : 1,
          title: `${target.displayLabel}的${name.slice(0, 35)}${used >= 100 ? '已耗尽' : '额度将用完'}`,
          summary: `已用 ${used}%，剩余 ${Math.round((100 - used) * 10) / 10}%。`, metrics }, actions, item, resetsAt));
      }
      if (rules.resetWasteAlert && resetsAt && resetIn < rules.resetLeadMinutes * minute && used < rules.resetUnderusedMax) {
        const actions = new CardActions();
        actions.quota(item);
        const pool = snapshot.providers.find(p => p.providerId === q.providerId);
        if (capabilities.pools && pool?.availablePoolStrategies.includes('pace-drain') && pool.poolStrategy !== 'pace-drain') {
          actions.bind(`将${pool.providerName.slice(0, 70)}号池切为临期优先`, write({
            method: 'provider.setPoolAndPolicy', params: { providerId: q.providerId, poolStrategy: 'pace-drain' },
          }));
        }
        signals.push(signal(key('reset_waste', q.accountPin, name, resetsAt), { category: 'reset_waste', level: 0, metrics,
          title: `${target.displayLabel}的${name.slice(0, 35)}快重置`, summary: `还有 ${Math.round((100 - used) * 10) / 10}% 额度可用。` }, actions, item, resetsAt));
      }
    }
  }

  const nowCst = beijingTime(now);
  const localDay = nowCst.slice(0, 10);
  const localHour = Number(nowCst.slice(11, 13));
  const missed = quotas.filter(q => q.signInStatus === 'ok' && q.checkin?.enabled && !q.checkin.checkedInToday &&
    (localHour >= rules.checkinRemindHour || q.checkin.lastMessage === '上次签到失败'));
  if (rules.checkinAlert && missed.length) {
    const actions = new CardActions();
    if (capabilities.checkin) actions.bind('为所有支持的账号签到', { kind: 'write', action: { method: 'account.checkin', params: {} } });
    signals.push(signal(key('checkin_missed', localDay), { category: 'checkin_missed', level: 0,
      title: `${missed.length} 个账号待签到`, summary: '签到适用于本机所有支持的账号。',
      metrics: missed.slice(0, 10).map(q => ({ label: q.displayLabel.slice(0, 100), value: q.checkin?.lastMessage === '上次签到失败' ? '上次签到失败' : '今日待签到' })),
    }, actions, undefined, localDay));
  }
  return signals;
}

const ruleFor: Record<Category, keyof BotConfig['rules']> = {
  cooldown: 'cooldownAlert', quota_low: 'quotaLowAlert', reset_waste: 'resetWasteAlert',
  account_expired: 'expiryAlert', reset_card_expiring: 'expiryAlert', checkin_missed: 'checkinAlert',
};

function missingEvidence(entry: Dedupe, quotas: readonly Quota[], now: number): boolean {
  const quota = quotas.find(q => q.accountPin === entry.accountPin);
  if (!quota?.enabled || quota.signInStatus === 'expired' ||
    (entry.cycle && Date.parse(entry.cycle) <= now)) return false;
  if (entry.category === 'quota_low' || entry.category === 'reset_waste') {
    const window = businessWindows(quota).find(w => w.name === entry.window);
    return !window || window.usedPercent === undefined || (!!entry.cycle && !window.resetsAt);
  }
  if (entry.category === 'reset_card_expiring') return quota.resets === undefined;
  return false;
}

export function applyInspection(store: BotStore, snapshot: Snapshot, capabilities: BotCapabilities, now: number): void {
  const config = store.current.config;
  if (!config.enabled) return;
  const signals = inspect(snapshot, config.rules, capabilities, now);
  const quotas = allowedQuotas(snapshot);
  const seen = new Set<string>();
  store.edit(data => {
    let changed = false;
    for (const item of signals) {
      const exact = data.dedupe.find(entry => entry.key === item.key);
      const sameWindowCycle = (entry: Dedupe) => item.window && item.cycle && entry.window === item.window &&
        entry.category === item.category && entry.accountPin === item.accountPin &&
        (entry.cycle ? Math.abs(Date.parse(entry.cycle) - Date.parse(item.cycle)) < minute : entry.active);
      const prior = exact?.active ? exact : data.dedupe.find(entry => entry.active && sameWindowCycle(entry)) ??
        exact ?? data.dedupe.find(sameWindowCycle);
      // Keep the original reset time as the reference so small shifts cannot accumulate across cycles.
      const recordKey = item.window && prior?.cycle ? prior.key : item.key;
      const cycle = item.window && prior?.cycle ? prior.cycle : item.cycle;
      seen.add(recordKey);
      const message = prior && data.messages.find(message => message.id === prior.messageId);
      const previous = message?.card?.cardType === 'alert' ? message.card : undefined;
      // A temporarily missing reset time must not create a second card for the same window.
      if (!prior && !item.cycle && item.window && data.dedupe.some(entry => entry.active && entry.category === item.category &&
        entry.accountPin === item.accountPin && entry.window === item.window && entry.cycle && Date.parse(entry.cycle) > now)) continue;
      const needAttention = !prior || item.level > prior.level || !prior.active && item.category === 'account_expired';
      if (prior && !needAttention && !message) continue;
      let card = item.card;
      if (prior?.active && previous) {
        card = { ...item.card, status: !needAttention && previous.status === 'handled' ? 'handled' : 'active', actions: previous.actions.map(action => item.card.actions.some(next =>
          action.kind === next.kind && action.label === next.label) ? action : null).filter((action): action is BotQuickAction => action !== null) };
        for (const action of item.card.actions) if (!card.actions.some(existing => existing.kind === action.kind && existing.label === action.label)) card.actions.push(action);
      }
      if (!needAttention && prior?.key === recordKey && previous && JSON.stringify(previous) === JSON.stringify(botCardSchema.parse(card))) continue;
      const body = { role: 'system_alert', status: message?.status ?? 'done', card, context: item.context } as const;
      const updated = message
        ? amendMessage(data, message.id, { ...body, attentionOrder: needAttention ? ++data.lastOrder : message.attentionOrder })!
        : addMessage(data, body, now);
      const priorBindings = data.actions.find(entry => entry.messageId === updated.id)?.bindings ?? [];
      const activeIds = new Set(card.actions.map(action => action.id));
      const bindings = [...priorBindings, ...item.bindings].filter(binding => activeIds.has(binding.id));
      data.actions = data.actions.filter(entry => entry.messageId !== updated.id);
      if (bindings.length) data.actions.push({ messageId: updated.id, bindings });
      const record: Dedupe = { key: recordKey, category: item.category, level: Math.max(prior?.level ?? 0, item.level),
        messageId: updated.id, active: true, accountPin: item.accountPin, window: item.window, cycle, touchedAt: now };
      if (prior) Object.assign(prior, record);
      else data.dedupe.push(record);
      changed = true;
    }

    for (const entry of data.dedupe) {
      if (!entry.active || seen.has(entry.key) || !config.rules[ruleFor[entry.category]] || missingEvidence(entry, quotas, now)) continue;
      entry.active = false;
      entry.touchedAt = now;
      const message = data.messages.find(candidate => candidate.id === entry.messageId);
      if (message?.card?.cardType === 'alert') {
        amendMessage(data, message.id, { card: { ...message.card, status: 'recovered', actions: message.card.actions.filter(action => action.kind !== 'rpc') } });
        data.actions = data.actions.filter(item => item.messageId !== message.id);
      }
      changed = true;
    }
    return changed;
  });
}
