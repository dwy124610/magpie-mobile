import type { LiveRouteTraceItem, MagpieStateSnapshot, TraceBatch } from '@magpie-mobile/protocol';
import type { BotTrace } from '../bot/advisor';
import type { HostOptions } from './access';
import { opaquePin } from './access';
import type { Accounts } from './collectAccounts';
import { agentIdOf, agentName, array, count, iso, number, ref, requiredArray, row, serviceTier, shortFolder, str, sumCounts, text } from './collectSafe';
import type { Row } from './collectSafe';

// gateway/routing.go: only these failure categories, never the adjoining Error/Link.
const reasons = new Map(Object.entries({
  credit: '余额不足', quota: '额度用尽', rate: '限流', other: '服务异常', auth: '登录或授权失败', canceled: '请求取消',
  foreign: '跨账号上下文不可用', floor: '输出长度不足', sight: '不支持图片', update: '不支持配置更新', verify: '需要验证账号',
  refused: '请求被拒绝', shape: '请求格式不受支持', prompt: '系统指令被拒绝', effort: '不支持此推理档位', proxy: '代理连接失败',
  offline: '网络不可用', overflow: '超出上下文上限', room: '可用输出空间不足', slow: '首 Token 超时', loop: '生成循环',
  restricted: '账号受限', cut: '上游响应中断',
}));

const candidates = (r: Row): Row[] => [...array(r.order), ...array(r.left)].map(row);
const providerId = (value: unknown): string | undefined => {
  const id = ref(value);
  return id && !id.includes('/') ? id : undefined;
};
const baseProvider = (value: unknown): string | undefined => providerId(str(value).split(/[@#/]/, 1)[0]);
const observations = (r: Row) => array(r.tries).map(row);
const statusCode = (value: unknown): number | undefined => {
  const n = count(value);
  return n !== undefined && n >= 100 && n <= 599 ? n : undefined;
};

export function traceRoutes(trace: unknown): Row[] {
  return requiredArray(trace, 'routes', '路由轨迹').map(row);
}

function matchTry(attempt: Row, order: Row[], accounts: Accounts) {
  const id = str(attempt.id);
  const same = order.filter((candidate) => candidate.id === id && id !== '');
  const candidate = same.find((candidate) => candidate.model === attempt.model) ?? same[0];
  const provider = providerId(candidate?.provider) ?? baseProvider(id);
  return { provider, account: provider ? accounts.seat(id, provider, str(candidate?.who)) : undefined,
    model: ref(attempt.model) ?? ref(candidate?.model) };
}

function contextWindow(r: Row, cached: number | undefined): LiveRouteTraceItem['contextWindow'] {
  const prompt = row(r.prompt);
  const usedTokens = count(prompt.tokens);
  if (usedTokens === undefined || !Array.isArray(prompt.parts)) return;
  let systemTokens = 0, toolsTokens = 0, historyTokens = 0;
  for (const item of prompt.parts) {
    const { kind, tokens: n } = row(item);
    const tokens = count(n) ?? 0;
    if (kind === 'system' || kind === 'skills' || kind === 'memory') systemTokens = sumCounts(systemTokens, tokens);
    else if (kind === 'tools') toolsTokens = sumCounts(toolsTokens, tokens);
    else if (kind === 'chat' || kind === 'files' || kind === 'results') historyTokens = sumCounts(historyTokens, tokens);
  }
  // Cache hits overlap the prompt parts. Magpie doesn't attribute them to a particular part.
  return { usedTokens, limitTokens: count(prompt.window) ?? 0, systemTokens, toolsTokens, historyTokens, cachedTokens: cached ?? 0 };
}

function traceItem(options: HostOptions, r: Row, accounts: Accounts, pid: number): LiveRouteTraceItem | undefined {
  const id = count(r.id);
  const startedAt = iso(r.time);
  if (id === undefined || !startedAt || typeof r.done !== 'boolean') return;
  const order = candidates(r);
  const tries = observations(r);
  const matched = tries.map((attempt) => matchTry(attempt, order, accounts));
  const last = tries.at(-1);
  const chosen = matched.at(-1);
  const httpStatus = statusCode(r.status);
  const status = !r.done ? 'in_flight' : httpStatus === undefined || httpStatus >= 400 || str(r.error) !== '' ? 'error' : 'ok';
  const finalUsage = row(array(r.usage).at(-1));
  const outputTokens = count(r.out);
  const total = count(r.tokens);
  const attemptUsage = chosen?.provider && chosen.model && finalUsage.provider === chosen.provider && finalUsage.model === chosen.model;
  const cacheReadTokens = attemptUsage && finalUsage.cache_unknown !== true ? count(finalUsage.cache_read) ?? 0 : undefined;
  const rule = row(r.rule);
  const classified = row(rule.classified);
  const intent = (count(rule.n) ?? 0) > 0 && array(classified.intents).includes(classified.intent) ? text(classified.intent) : undefined;
  const agentId = agentIdOf(r.agent);
  return {
    routeId: opaquePin(options, `route\0${pid}\0${id}\0${startedAt}`), startedAt, status, httpStatus,
    agentId, agentName: agentName(agentId), folder: shortFolder(r.folder), requestedModel: ref(r.model) ?? '未知模型',
    servedProvider: chosen?.provider, servedModel: ref(r.served) ?? ref(last?.served) ?? chosen?.model,
    servedAccountLabel: chosen?.account && accounts.traceLabel(chosen.account),
    serviceTier: serviceTier(last?.tierServed) ?? serviceTier(last?.tier) ?? serviceTier(r.tier), intentMatched: intent,
    attempts: tries.flatMap((attempt, i) => {
      const info = matched[i]!;
      const status = attempt.done === false ? 'in_flight' : statusCode(attempt.status);
      return status === undefined ? [] : [{ provider: info.provider ?? '未知供应商', model: info.model ?? '未知模型', status,
        accountLabel: info.account && accounts.traceLabel(info.account), reason: reasons.get(str(attempt.fail)) ?? reasons.get(str(row(attempt.rest).why)), ms: number(attempt.ms) }];
    }),
    contextWindow: contextWindow(r, cacheReadTokens), ttftMs: number(r.ttft), durationMs: number(r.ms),
    inputTokens: total === undefined ? undefined : Math.max(0, total - (outputTokens ?? 0)),
    outputTokens: outputTokens ?? (total !== undefined ? 0 : undefined), cacheReadTokens, maskedCount: count(row(r.masked).n),
  };
}

export function collectTraces(options: HostOptions, trace: unknown, accounts: Accounts): TraceBatch {
  const routes = traceRoutes(trace);
  const pid = count(row(trace).pid) ?? 0;
  // TraceState.Routes comes oldest first. The protocol cap applies to displayed rows, not the active count.
  const items: TraceBatch['items'] = [];
  for (let i = routes.length - 1; i >= 0 && items.length < 200; i--) {
    const item = traceItem(options, routes[i]!, accounts, pid);
    if (item) items.push(item);
  }
  return { inFlightCount: routes.filter((r) => r.done === false).length, items };
}

export function collectBotTraces(options: HostOptions, trace: unknown, accounts: Accounts, botResponseIds: ReadonlySet<string>): BotTrace[] {
  const pid = count(row(trace).pid) ?? 0;
  const only = options.allowedProvider;
  return [...traceRoutes(trace)].reverse().flatMap(route => {
    // Native Route.Agent records the User-Agent product. Route.Session
    // independently retains X-Magpie-Session when it is supplied.
    const agent = str(route.agent);
    const isBot = botResponseIds.has(str(route.responseId)) || /^magpie-mobile(?:-bot)?$/i.test(agent) ||
      /^magpie-mobile-bot-[A-Za-z0-9_-]+$/.test(str(route.session));
    const knownAgent = agent && agent !== 'magpie' && agentName(agent) !== agent;
    if (isBot || !knownAgent || route.for != null) return [];
    const item = traceItem(options, route, accounts, pid);
    if (!item || only && (!item.requestedModel.startsWith(`${only}/`) ||
      item.servedProvider !== only || item.attempts.some(attempt => attempt.provider !== only))) return [];
    return [{ ...item, source: 'business' as const }];
  }).slice(0, 20);
}

type Seat = MagpieStateSnapshot['seatHealth'][number];
export function collectRestingSeats(options: HostOptions, trace: unknown, accounts: Accounts, now: Date, canUnrest = false) {
  const rests = new Map<string, { at: number; seat: Seat }>();
  const failedCooldowns = new Set<string>();
  const lifted = row(row(trace).lifted);
  const observe = (rest: Row, id: string, provider: string | undefined, who: string, at: number, failed: boolean) => {
    const key = str(rest.key);
    const restUntil = iso(rest.until);
    const liftedAt = Object.hasOwn(lifted, key) ? iso(lifted[key]) : undefined;
    if (!key || !restUntil || !Number.isFinite(at) || Date.parse(restUntil) <= now.getTime() ||
        (liftedAt && Date.parse(liftedAt) >= at)) return;
    const account = accounts.seat(id, provider, who);
    if (!account) return;
    if (failed && rest.why === 'other') failedCooldowns.add(JSON.stringify([key, restUntil]));
    if ((rests.get(key)?.at ?? -Infinity) > at) return;
    rests.set(key, { at, seat: { restKey: opaquePin(options, `rest\0${key}`), providerId: account.provider,
      accountPin: account.opaquePin, providerName: accounts.providerName(account.provider), displayLabel: accounts.label(account),
      accountHint: accounts.hint(account), modelId: ref(rest.model), state: 'resting', reason: reasons.get(str(rest.why)), restUntil,
      canUnrest: canUnrest && options.allowedProvider === undefined, cooldownAlertable: rest.why === 'other' ? false : undefined } });
  };
  for (const r of traceRoutes(trace)) {
    const at = Date.parse(iso(r.time) ?? '');
    const order = candidates(r);
    const tries = observations(r);
    const failed = r.done === true && (statusCode(r.status) ?? 0) >= 500;
    for (const c of order) observe(row(c.rest), str(c.id), providerId(c.provider), str(c.who), at, failed && tries.length === 0);
    for (const attempt of tries) {
      const same = order.find((c) => c.id === attempt.id && c.model === attempt.model) ?? order.find((c) => c.id === attempt.id);
      const started = iso(attempt.start);
      const finished = (started ? Date.parse(started) : at) + (number(attempt.ms) ?? 0);
      const failedAttempt = attempt.done !== false && ((statusCode(attempt.status) ?? 0) >= 500 || attempt.fail === 'other');
      observe(row(attempt.rest), str(attempt.id), providerId(same?.provider), str(same?.who), finished, failed && failedAttempt);
    }
  }
  // A fallback can serve the request while the original seat is still cooling.
  for (const [key, { seat }] of rests) {
    if (seat.cooldownAlertable === false) seat.cooldownAlertable = failedCooldowns.has(JSON.stringify([key, seat.restUntil]));
  }
  return rests;
}

export function collectSeatHealth(options: HostOptions, trace: unknown, concurrency: unknown, accounts: Accounts, now: Date, canUnrest = false): Seat[] {
  const seats = [...collectRestingSeats(options, trace, accounts, now, canUnrest).values()].map(({ seat }) => seat);
  const busyAccounts = new Set<string>();
  for (const [id, raw] of Object.entries(row(row(concurrency).data))) {
    const lane = row(raw);
    const busy = count(lane.busy) ?? 0;
    if (busy === 0 && !(count(lane.waiting) ?? 0)) continue;
    const account = accounts.seat(id);
    if (!account || busyAccounts.has(account.opaquePin)) continue;
    const limit = count(lane.limit);
    seats.push({ restKey: opaquePin(options, `busy\0${account.pin}`), providerId: account.provider, accountPin: account.opaquePin,
      providerName: accounts.providerName(account.provider), displayLabel: accounts.label(account), accountHint: accounts.hint(account), state: 'busy', canUnrest: false,
      loadPercent: limit ? Math.min(100, 100 * busy / limit) : undefined });
    busyAccounts.add(account.opaquePin);
  }
  return seats.sort((a, b) => a.restKey.localeCompare(b.restKey));
}
