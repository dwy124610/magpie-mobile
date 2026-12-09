import { createHash } from 'node:crypto';
import { quotaModelFamily } from '@magpie-mobile/protocol';
import type { MagpieStateSnapshot, QuotaWindow } from '@magpie-mobile/protocol';
import type { HostAccount, HostOptions } from './access';
import { opaquePin } from './access';
import { accountIdentity, array, count, isMaskedKey, iso, number, percent, ref, refs, row, str, text, unique } from './collectSafe';
import type { Row } from './collectSafe';

const poolStrategies = ['smart', 'order', 'rotate', 'usage', 'pace', 'weight', 'fast', 'drain', 'pace-drain'];
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const keyOf = (s: unknown): string => str(s).trim().toLowerCase();
const beijing = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
function providerId(value: unknown): string | undefined {
  const id = ref(value);
  return id && !id.includes('/') ? id : undefined;
}
function mask(key: string): string { return key.length <= 8 ? '•'.repeat(key.length) : `${key.slice(0, 4)}…${key.slice(-4)}`; }
function configuredKeys(config: Row): Row[] {
  return [{ key: config.key, name: config.keyName, weight: config.keyWeight }, ...array(config.keys).map(row)];
}

type ProviderConfig = { name?: string; routing?: string; limitRestOff: boolean; restCapOff: boolean; accountWeights: Map<string, number> };
type KeyInfo = { name: string; masked: string; weight?: number; tag?: string };
export class Accounts {
  readonly byProvider = new Map<string, HostAccount[]>();
  readonly byPin = new Map<string, HostAccount>();
  readonly #configs = new Map<string, ProviderConfig>();
  readonly #keys = new Map<string, KeyInfo>();

  constructor(values: HostAccount[], configured: unknown = [], cached: unknown = []) {
    for (const config of [...array(cached), ...array(configured)].map(row)) {
      const id = providerId(config.id);
      if (!id) continue;
      const old = this.#configs.get(id);
      this.#configs.set(id, { name: text(config.name) ?? old?.name, routing: ref(config.routing) ?? (config.routing === undefined ? old?.routing : undefined),
        limitRestOff: config.limitRestOff === true, restCapOff: config.restCap === -1,
        accountWeights: new Map(Object.entries(row(config.accountWeights)).flatMap(([name, w]) => typeof w === 'number' && w > 0 && Number.isFinite(w) ? [[keyOf(name), w] as const] : [])) });
      for (const k of array(config.keyList).map(row)) {
        const fingerprint = str(k.id);
        if (/^[a-f0-9]{10}$/.test(fingerprint)) this.#keys.set(`${id}/${fingerprint}`, { name: str(k.name), masked: str(k.masked), weight: number(k.weight) });
      }
      // Never retain the raw key: these two digest lengths match KeyID and quota_last.go:keyTag.
      for (const candidate of configuredKeys(config)) {
        const key = str(candidate.key);
        if (!key) continue;
        const tag = hash(key);
        this.#keys.set(`${id}/${tag.slice(0, 10)}`, { name: str(candidate.name), masked: mask(key), weight: number(candidate.weight), tag: tag.slice(0, 16) });
      }
    }
    for (const account of values) {
      if (!providerId(account.provider) || this.byPin.has(account.pin)) continue;
      this.byPin.set(account.pin, account);
      const others = this.byProvider.get(account.provider) ?? [];
      others.push(account);
      this.byProvider.set(account.provider, others);
    }
  }

  customAlias(account: HostAccount): string | undefined {
    const key = this.#keys.get(account.pin);
    const raw = str(account.label || key?.name).trim();
    const alias = keyOf(raw);
    if (!alias || /^(?:账号|账户|account|API Key)\s*\d+$/i.test(raw) || isMaskedKey(raw) || [account.user, account.id, account.pin, key?.masked, account.maskedKey].some((val) => keyOf(val) === alias)) return;
    return accountIdentity(raw, 80);
  }

  hint(account: HostAccount): string | undefined {
    if (account.kind === 'key') {
      return accountIdentity(this.#keys.get(account.pin)?.masked ?? account.maskedKey, 80);
    }
    return accountIdentity(account.user, 80);
  }

  label(account: HostAccount): string {
    return this.customAlias(account) ?? this.hint(account) ??
      `${account.kind === 'key' ? 'API Key' : '身份未提供'} · ${account.opaquePin.slice(0, 8)}`;
  }

  traceLabel(account: HostAccount): string {
    const alias = this.customAlias(account);
    const hint = this.hint(account);
    if (alias && hint && keyOf(alias) !== keyOf(hint)) {
      const compactHint = hint.length > 36 ? `${hint.slice(0, 16)}…${hint.slice(-14)}` : hint;
      return `${alias} (${compactHint})`;
    }
    return alias ?? hint ?? this.label(account);
  }

  providerName(id: string): string {
    return text(this.byProvider.get(id)?.[0]?.providerName) ?? this.#configs.get(id)?.name ?? id;
  }

  weight(account: HostAccount): number | undefined {
    return (account.kind === 'key' ? this.#keys.get(account.pin)?.weight :
      this.#configs.get(account.provider)?.accountWeights.get(keyOf(account.user))) || undefined;
  }

  keptCards(data: unknown): Row[] {
    const file = row(data);
    const out: Row[] = [];
    for (const account of this.byPin.values()) {
      const user = keyOf(account.user);
      const tag = this.#keys.get(account.pin)?.tag;
      const labels = account.kind === 'account' && user ? [['subscription', user]] : tag ? [['plan', `plan ${tag}`], ['balance', `balance ${tag}`]] : [];
      for (const [kind, label] of labels) {
        const entry = row(file[`${account.provider}/${label}`]);
        const quota = row(entry.quota);
        if (quota.provider === account.provider && !quota.from) out.push({ ...quota, kind, user: account.id, windows: array(quota.windows).map((value, i) => {
          const span = row(array(entry.spans)[i]);
          return { ...row(value), aside: span.aside === true || row(value).aside === true };
        }) });
      }
    }
    return out;
  }

  identify(provider: string, identity: string, kind?: HostAccount['kind']): HostAccount | undefined {
    const direct = this.byPin.get(`${provider}/${identity}`);
    if (direct && (!kind || direct.kind === kind)) return direct;
    const values = this.byProvider.get(provider)?.filter((a) => !kind || a.kind === kind) ?? [];
    const lower = keyOf(identity);
    const matches = identity ? values.filter((a) => {
      const key = this.#keys.get(a.pin);
      return keyOf(a.user) === lower || a.label === identity || key?.name === identity || key?.masked === identity;
    }) : values.length === 1 ? values : values.filter((a) => a.on);
    return matches.length === 1 ? matches[0] : undefined;
  }

  // A route/lane labels a chosen seat as provider, provider@user, or
  // provider#key fingerprint. Prefer a typed ID over any presentation name.
  seat(id: string, provider?: string, who = ''): HostAccount | undefined {
    const marker = id.search(/[@#]/);
    const base = marker === -1 ? (provider ?? id) : id.slice(0, marker);
    if (marker !== -1) {
      if (provider && provider !== base) return;
      return this.identify(base, id.slice(marker + 1), id[marker] === '@' ? 'account' : 'key');
    }
    return this.identify(base, who);
  }

  providers(): MagpieStateSnapshot['providers'] {
    return unique([...this.#configs.keys(), ...this.byProvider.keys()]).map((providerId) => {
      const config = this.#configs.get(providerId);
      const poolStrategy = config?.routing ?? 'smart';
      return { providerId, providerName: this.providerName(providerId), accountCount: this.byProvider.get(providerId)?.length ?? 0,
        poolStrategy, availablePoolStrategies: unique([...poolStrategies, poolStrategy]), limitRestOff: config?.limitRestOff === true, restCapOff: config?.restCapOff === true };
    });
  }
}

// Provider cache logins don't carry LoginID. Join the saved login by its agent and name before
// falling back to the exact hash in logins.go:loginID. Never use a saved auth blob.
function savedLogin(logins: Row[], agent: string, user: string): Row | undefined {
  return logins.find((l) => l.agent === agent && keyOf(l.user) === keyOf(user));
}
function pluginIds(value: unknown): Map<string, string> {
  return new Map(array(value).map(row).flatMap((p) => {
    const id = providerId(p.id), pid = providerId(p.pid);
    return id && pid ? [[id, pid] as const] : [];
  }));
}

export function cachedAccounts(options: HostOptions, config: Row, cache: Row, logins: unknown): HostAccount[] {
  const configured = new Map(array(config.providers).map(row).map((p) => [str(p.id), p] as const));
  const providers = new Map(array(cache.providers).map(row).map((p) => [str(p.id), p] as const));
  const plugins = pluginIds(cache.plugins);
  const saved = array(logins).map(row);
  const result: HostAccount[] = [];
  for (const provider of unique([...providers.keys(), ...configured.keys()])) {
    if (!providerId(provider)) continue;
    const p = providers.get(provider) ?? {};
    const c = configured.get(provider);
    const providerName = text(c?.name) ?? text(p.name) ?? provider;
    const models = (c?.off === true || (c?.off === undefined && p.off === true) || c?.noModels === true) ? [] :
      (Array.isArray(c?.models) && c.models.length ? refs(c.models) : array(p.models).map(row).flatMap((m) => m.on === true ? ref(m.id) ?? [] : [])).map((model) => `${provider}/${model}`);
    const add = (id: string, kind: HostAccount['kind'], on: boolean, label: string, user?: string, plan?: string, maskedKey?: string) => {
      if (!id) return;
      const pin = `${provider}/${id}`;
      result.push({ provider, providerName, id, pin, opaquePin: opaquePin(options, pin), kind, on, label, user, maskedKey, plan, models });
    };
    const account = row(p.account);
    const plugin = plugins.get(provider);
    const agent = plugin ? provider : str(account.agent);
    const off = (c ? c.off : p.off) === true;
    if (agent) {
      const all = array(account.logins).map(row);
      if (str(account.user) && !all.some((a) => keyOf(a.user) === keyOf(account.user))) all.unshift({ user: account.user, plan: account.plan, on: true });
      for (const a of all) {
        const user = str(a.user);
        if (!user) continue;
        // For plugin IDs, AccountIDs uses the provider id (not the label "plugin").
        const id = str(savedLogin(saved, agent, user)?.id) || hash(`magpie login\n${agent}\n${keyOf(user)}`).slice(0, 16);
        const label = str(row(c?.accountNames ?? p.accountNames)[keyOf(user)]);
        add(id, 'account', !off && a.on === true && a.paused !== true, label, user, str(a.plan) || undefined);
      }
    } else if (c) {
      for (const k of configuredKeys(c)) {
        const key = str(k.key);
        if (key) add(hash(key).slice(0, 10), 'key', !off && k.off !== true, str(k.name), undefined, undefined, mask(key));
      }
    } else {
      for (const k of array(p.keyList).map(row)) {
        const id = str(k.id);
        if (/^[a-f0-9]{10}$/.test(id)) add(id, 'key', !off && k.on === true, str(k.name), undefined, undefined, str(k.masked) || undefined);
      }
    }
  }
  return result;
}

type Quota = MagpieStateSnapshot['quotas'][number];
const checkinMessages = new Map(Object.entries({ claimed: '已签到', done: '已签到', failed: '上次签到失败', ineligible: '不符合签到条件', inactive: '当前无法签到' }));
function readCheckin(account: HostAccount, cache: Row, settings: Row, pluginId: string | undefined, login: Row | undefined, now: Date): Quota['checkin'] {
  // plugin_checkin.go:pluginCheckinKey uses savedLogin.Home, not the login id or email.
  const home = str(login?.home);
  if (!pluginId || !home || home.split('#', 1)[0] !== pluginId) return;
  const key = `${pluginId}|${home}`;
  if (!Object.hasOwn(cache, key)) return;
  const entry = row(cache[key]);
  const until = iso(entry.until);
  const day = beijing.format(now);
  const claimed = iso(entry.claimed);
  const at = iso(entry.at);
  const current = until ? Date.parse(until) > now.getTime() : entry.day === day;
  // A bare "done" before the Beijing-noon boundary is provisional, even if cached today.
  const confirmed = (claimed && beijing.format(new Date(claimed)) === day) || (at && (new Date(at).getUTCHours() + 8) % 24 >= 12);
  const outcome = str(entry.outcome);
  return { enabled: account.on && !array(settings.checkinOff).includes(key),
    checkedInToday: current && (outcome === 'claimed' || (outcome === 'done' && Boolean(confirmed))),
    streakDays: count(entry.streak), lastMessage: checkinMessages.get(outcome) };
}

export function accountForQuotaCard(accounts: Accounts, provider: string, user: string, kind: string) {
  const account = accounts.identify(provider, user, kind === 'subscription' ? 'account' : 'key');
  // Some plans stand in for a subscription, but a named user must match it.
  return account ?? (kind === 'plan' && user ? accounts.identify(provider, user, 'account') : undefined);
}

export function collectQuotas(options: HostOptions, accounts: Accounts, cards: unknown[], settings: Row, logins: unknown, checkins: Row, cache: Row, now: Date): Quota[] {
  const cardsByPin = new Map<string, Row[]>();
  for (const value of cards) {
    const card = row(value);
    if (card.from || !['subscription', 'plan', 'balance'].includes(str(card.kind))) continue;
    const provider = str(card.provider);
    const matched = accountForQuotaCard(accounts, provider, str(card.user), str(card.kind));
    if (!matched) continue;
    const list = cardsByPin.get(matched.pin) ?? [];
    list.push(card);
    cardsByPin.set(matched.pin, list);
  }
  const saved = array(logins).map(row);
  const plugins = pluginIds(cache.plugins);
  const canSpend = new Set(array(settings.codexAutoReset).map(keyOf));
  return [...accounts.byPin.values()].map((account) => {
    const source = cardsByPin.get(account.pin) ?? [];
    const rawResets = row(source.find((card) => card.resets)?.resets);
    const resetsCount = count(rawResets.count);
    const user = keyOf(account.user);
    const pluginId = plugins.get(account.provider);
    const login = account.kind === 'account' && user ? (pluginId ? savedLogin(saved, `plugin:${pluginId}`, user) : undefined) ??
      savedLogin(saved, account.provider, user) : undefined;
    const cachedProvider = array(cache.providers).map(row).find((p) => p.id === account.provider);
    const cachedLogin = user ? array(row(cachedProvider?.account).logins).map(row).find((a) => keyOf(a.user) === user) : undefined;
    const isExpired = str(login?.lapsed) !== '' || (!login && str(cachedLogin?.lapsed) !== '');
    const windows = source.flatMap((card) => {
      const rows: QuotaWindow[] = array(card.windows).map(row).map((window) => {
        const hasReading = window.text !== true && window.unlimited !== true && typeof window.balance !== 'number';
        const usedPercent = hasReading ? percent(window.used) : undefined;
        const limit = number(window.limit);
        const unit = text(window.unit, 32);
        const amount = number(window.amount);
        const used = amount ?? (limit !== undefined && usedPercent !== undefined ? limit * usedPercent / 100 : undefined);
        return {
          name: text(window.name) ?? '额度', usedPercent,
          displayText: window.unlimited === true ? '不限额' : text(window.display), resetsAt: iso(window.resetsAt), aside: window.aside === true || undefined,
          lane: text(window.lane, 80), pool: text(window.pool, 80),
          capacity: hasReading && unit && limit && used !== undefined ? { unit, limit, remaining: Math.max(0, limit - used) } : undefined,
        };
      });
      const balance = text(card.balance);
      if (!rows.length && balance) rows.push({ name: '余额', usedPercent: undefined, displayText: balance, resetsAt: undefined, aside: undefined });
      return rows;
    });
    const resetCards = array(rawResets.each).map(row).map((card) => ({
      id: str(card.id) ? opaquePin(options, `reset\0${account.pin}\0${str(card.id)}`) : undefined,
      window: ref(card.window), expiresAt: iso(card.until),
    }));
    const families = [...new Set(account.models.map(model => quotaModelFamily(model.split('/').at(-1) ?? '')))];
    const modelFamily = quotaModelFamily(account.provider) ?? (families.length === 1 ? families[0] : undefined);
    return { providerId: account.provider, providerName: accounts.providerName(account.provider), accountPin: account.opaquePin, modelFamily,
      kind: account.kind, displayLabel: accounts.label(account), accountHint: accounts.hint(account), enabled: account.on, weight: accounts.weight(account),
      signInStatus: isExpired ? 'expired' : 'ok', planName: text(source.find((card) => text(card.plan))?.plan) ?? text(account.plan),
      checkin: readCheckin(account, checkins, settings, pluginId, login, now),
      resets: resetsCount === undefined ? undefined : {
        count: resetsCount, byWindow: rawResets.byWindow === true, fiveHour: count(rawResets.fiveHour), weekly: count(rawResets.weekly),
        team: rawResets.team === true ? resetsCount : undefined, nearestExpiresAt: iso(rawResets.until),
        autoSpendExpiring: account.provider === 'codex' && canSpend.has(user) && row(settings.codexAutoResetOnly)[user] !== 'week',
        cards: resetCards.length ? resetCards : undefined,
      }, windows };
  });
}
