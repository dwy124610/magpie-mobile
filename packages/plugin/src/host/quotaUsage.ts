import { quotaUsageSchema, quotaWindowMinutes } from '@magpie-mobile/protocol';
import type { QuotaUsage, QuotaWindow } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import { requestJSON } from './access';
import type { HostAccount, HostOptions } from './access';
import { agentIdOf, agentName, count, iso, ref, row, shortFolder, str } from './collectSafe';
import type { Row } from './collectSafe';

const minute = 60_000;
const day = 24 * 60 * minute;
const pageSize = 500;
const maxPages = 4;
const asDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const instant = (ms: number) => new Date(ms).toISOString();
const sessionKey = (agent: string, session: string) => JSON.stringify([agent, session]);
const sameLogin = (first: string, second: string) => first.toLowerCase() === second.toLowerCase();

function projectFolders(routes: readonly Row[], settings: Row) {
  const sources = new Map<string, string | null>();
  const consent = row(settings.sessionReads);
  if (consent.asked !== true) return sources;
  const allowed = row(consent.agents);
  const aliases = row(settings.clientAgents);
  for (const trace of routes) {
    const agent = agentIdOf(trace.agent);
    const session = str(trace.session);
    const folder = str(trace.folder);
    if (!session || !shortFolder(folder) || agent === 'unknown' ||
      (Object.hasOwn(allowed, agent) ? allowed[agent] !== true : consent.all !== true)) continue;
    for (const reported of new Set([agent, str(aliases[agent]) || agent])) {
      const key = sessionKey(reported, session);
      const previous = sources.get(key);
      sources.set(key, previous !== undefined && previous !== folder ? null : folder);
    }
  }
  return sources;
}

export async function readQuotaUsage(options: HostOptions, account: HostAccount, window: QuotaWindow,
  now: Date, routes: readonly Row[], settings: Row): Promise<QuotaUsage> {
  if (options.allowedProvider !== undefined) throw new HostError('FORBIDDEN', '供应商白名单模式下请在 Mac 查看请求明细');
  if (account.kind === 'account' && !account.user) throw new HostError('UNAVAILABLE', '本机未提供可核对的订阅账号标识');
  const end = now.getTime();
  const reset = Date.parse(window.resetsAt ?? '');
  const duration = quotaWindowMinutes(window.name);
  const windowStart = duration === undefined ? NaN : reset - duration * minute;
  const inWindow = Number.isFinite(windowStart) && windowStart <= end && reset > end;
  const start = inWindow ? windowStart : end - day;
  const bucketMinutes = [30, 120, 360, 1440].find(size => (end - start) / (size * minute) <= 56) ?? 1440;
  const bucketSize = bucketMinutes * minute;
  const buckets = Array.from({ length: Math.max(1, Math.ceil((end - start) / bucketSize)) }, (_, index) => {
    const from = start + index * bucketSize;
    return { startsAt: instant(from), endsAt: instant(Math.min(end, from + bucketSize)), calls: 0 };
  });
  const folders = projectFolders(routes, settings);
  const projects = new Map<string, number>();
  const recent: QuotaUsage['recent'] = [];
  let unattributed = 0;
  let calls = 0;
  let offset = 0;
  let coverageStart = end;
  let partial = true;
  const signal = AbortSignal.timeout(6_000);
  for (let page = 0; page < maxPages; page++) {
    // Native reporting days can use a different time zone or day-start setting.
    // Request a padded range and apply the exact window against record timestamps.
    const query = new URLSearchParams({ provider: account.provider, period: `${asDay(start - day)}..${asDay(end + day)}`,
      limit: String(pageSize), offset: String(offset) });
    if (account.kind === 'account' && account.user) query.set('account', account.user);
    const body = row(await requestJSON(options, `/v1/magpie/usage/requests?${query}`, { signal }));
    const total = count(body.total);
    if (total === undefined || !Array.isArray(body.rows) || body.offset !== Math.min(offset, total)) {
      throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法核对的请求账本');
    }
    let oldest = Infinity;
    for (const raw of body.rows) {
      const entry = row(raw);
      const occurredAt = iso(entry.t);
      if (!occurredAt) continue;
      const ms = Date.parse(occurredAt);
      oldest = Math.min(oldest, ms);
      if (ms < start || ms > end || entry.provider !== account.provider || entry.rejected === true ||
        entry.handed_on === true || entry.source === 'probe' || str(entry.computer)) continue;
      const isAccount = account.kind === 'account'
        ? sameLogin(str(entry.providerAccount), account.user!)
        : str(entry.providerKeyId) === account.id;
      if (!isAccount) continue;
      const reported = agentIdOf(entry.agent);
      const folder = folders.get(sessionKey(reported, str(entry.session)));
      const project = shortFolder(folder);
      if (project) projects.set(project, (projects.get(project) ?? 0) + 1);
      else unattributed++;
      buckets[Math.min(buckets.length - 1, Math.floor((ms - start) / bucketSize))]!.calls++;
      calls++;
      if (recent.length < 12) recent.push({ occurredAt, project, agent: agentName(reported),
        model: ref(entry.served) ?? ref(entry.model) ?? '未知模型' });
    }
    offset += body.rows.length;
    coverageStart = Math.min(coverageStart, oldest);
    if (offset >= total || oldest < start) { partial = false; break; }
    if (!body.rows.length) break;
  }
  const ranked = [...projects].map(([name, calls]) => ({ name, calls }))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
  const shares = ranked.slice(0, 4);
  if (ranked.length > 4) shares.push({ name: '其他项目', calls: ranked.slice(4).reduce((sum, project) => sum + project.calls, 0) });
  if (unattributed) shares.push({ name: '未归因项目', calls: unattributed });
  const visibleBuckets = partial ? buckets.filter(bucket => Date.parse(bucket.endsAt) >= coverageStart) : buckets;
  return quotaUsageSchema.parse({ scope: inWindow ? 'window' : 'recent', startsAt: visibleBuckets[0]?.startsAt ?? instant(start), endsAt: instant(end),
    bucketMinutes, partial, calls, buckets: visibleBuckets, projects: shares, recent });
}
