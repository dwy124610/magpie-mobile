import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { SubscriptionKind, SubscriptionPoint, Subscriptions, SubscriptionWindow } from '@magpie-mobile/protocol';
import { subscriptionsSchema } from '@magpie-mobile/protocol';
import { requestJSON } from './access';
import { HostError } from '../hostContract';

const percent = z.number().min(0).max(100);
const currentWindow = z.object({ name: z.string(), used: z.number().nullish(), remaining: z.number().nullish(),
  resetsAt: z.string().nullish(), aside: z.boolean().optional(), lane: z.string().optional() });
const current = z.object({ data: z.array(z.object({ provider: z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/),
  user: z.string().nullish(), name: z.string().nullish(), kind: z.string().optional(), plan: z.string().nullish(), readAt: z.string().nullish(),
  from: z.unknown().optional(), windows: z.array(currentWindow).nullish() })) });
export type SubscriptionSource = Pick<z.infer<typeof current>['data'][number], 'provider' | 'user' | 'kind' | 'from'>;
export type SubscriptionFilter = (source: SubscriptionSource) => boolean;

const historyPoint = z.object({ at: z.string(), left: percent, start: z.string().nullish(), resetsAt: z.string().nullish() });
const previous = z.object({ data: z.array(z.object({ provider: z.string(), user: z.string().nullish(), lines: z.array(z.object({
  name: z.string(), points: z.array(z.unknown()),
})) })) });
const kinds: SubscriptionKind[] = ['5h', 'week'];
const minute = 60_000;
const identity = (user?: string | null) => user?.trim().toLowerCase() || undefined;
const timestamp = (text: string | undefined | null) => {
  const value = text?.startsWith('0001-') ? NaN : Date.parse(text ?? '');
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};

function kindOf(label: string): SubscriptionKind | undefined {
  const name = label.trim().toLowerCase().replace(/\s+/g, '');
  if (/^(5h|5hr|5hours?|5小时)$/.test(name)) return '5h';
  if (/^(7d|7days?|weekly|week|7天|周|每周)$/.test(name)) return 'week';
}

export function createSubscriptionReader(gatewayUrl: string, salt: string, allowedProvider?: string) {
  const key = (...parts: string[]) => createHmac('sha256', salt).update(JSON.stringify(parts)).digest('base64url').slice(0, 12);
  let cached: { expires: number; data: Subscriptions } | undefined;
  let reading: Promise<Subscriptions> | undefined;
  async function read(include?: SubscriptionFilter): Promise<Subscriptions> {
    const [rawCurrent, rawHistory] = await Promise.all([
      requestJSON({ gatewayUrl }, '/v1/magpie/quotas?kept=1'),
      requestJSON({ gatewayUrl }, '/v1/magpie/quotas/history?days=7').catch(() => null),
    ]);
    const data = current.safeParse(rawCurrent);
    if (!data.success) throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法读取的订阅额度');
    const history = previous.safeParse(rawHistory);
    const byAccount = new Map((history.success ? history.data.data : []).map(row => [JSON.stringify([row.provider, identity(row.user)]), row.lines]));
    const groups = new Map<string, Subscriptions['groups'][number]>();
    for (const row of data.data.data) {
      if ((allowedProvider && row.provider !== allowedProvider) || (include && !include(row))) continue;
      const accountWindows = row.windows ?? [];
      if (row.kind !== 'subscription' && row.kind !== 'plan' && !accountWindows.some(window => kindOf(window.name))) continue;
      const id = key('group', row.provider, row.kind ?? '', row.plan ?? '');
      const group = groups.get(id) ?? { id, provider: row.provider, comparable: Boolean(row.plan), accounts: [] };
      groups.set(id, group);
      const user = identity(row.user);
      const accountId = key('account', row.provider, user ?? row.name ?? '', user ? '' : row.plan ?? '');
      const duplicate = group.accounts.some(account => account.id === accountId);
      if (!user || duplicate) group.comparable = false;
      if (duplicate) continue;
      const lines = user ? byAccount.get(JSON.stringify([row.provider, user])) ?? [] : [];
      const windows = kinds.map((kind): SubscriptionWindow => {
        const match = accountWindows.filter(window => !window.aside && !window.lane && kindOf(window.name) === kind);
        const window = match.length === 1 ? match[0] : undefined;
        if (match.length > 1) group.comparable = false;
        const readAt = timestamp(row.readAt);
        const historyLine = lines.filter(line => kindOf(line.name) === kind);
        const points = new Map<number, SubscriptionPoint>();
        if (historyLine.length === 1) for (const raw of historyLine[0]!.points) {
          const parsed = historyPoint.safeParse(raw);
          if (!parsed.success) continue;
          const at = timestamp(parsed.data.at);
          if (at === undefined) continue;
          points.set(at, { at, left: parsed.data.left, resetsAt: timestamp(parsed.data.resetsAt), start: timestamp(parsed.data.start) });
        }
        const left = percent.safeParse(window?.remaining ?? (window?.used == null ? undefined : 100 - window.used));
        return { kind, readAt, resetsAt: timestamp(window?.resetsAt), left: left.data,
          history: [...points.values()].sort((a, b) => a.at - b.at).slice(-180) };
      });
      group.accounts.push({ id: accountId, windows });
    }
    return subscriptionsSchema.parse({ groups: [...groups.values()], historyAvailable: history.success });
  }
  return (include?: SubscriptionFilter) => {
    // The desktop filter comes from the current pool state, so do not reuse a prior filtered result.
    if (include) return read(include);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.data);
    return reading ??= read().then(data => {
      cached = { expires: Date.now() + minute, data };
      return data;
    }).finally(() => { reading = undefined; });
  };
}
