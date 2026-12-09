import { botModelIdSchema, snapshotSchema, traceBatchSchema } from '@magpie-mobile/protocol';
import type { ActionParams, BotModel, MagpieStateSnapshot, RpcResult } from '@magpie-mobile/protocol';
import type { BotHost, MagpieHost } from '../hostContract';
import { HostError } from '../hostContract';
import type { HostOptions } from './access';
import { readAccounts, readJSON, requestJSON } from './access';
import { Accounts, cachedAccounts, collectQuotas } from './collectAccounts';
import { requiredArray, row, str } from './collectSafe';
import { collectAgents, collectGroups, collectPresets, collectProfiles, collectSessions, collectTemplates, desktopCache, unavailableTemplates } from './collectState';
import { collectBotTraces, collectSeatHealth, collectTraces, ConcurrencySamples, terminalFailures, traceRoutes } from './collectTrace';
import { recordList, requestAdmin } from './executeAdmin';
import { UsageReader } from './usage';
import { createInspectionHandoff } from '../inspectionHandoff';
import { NativeUsageReader } from './nativeUsage';
import { readQuotaUsage } from './quotaUsage';

const templateTtlMs = 60_000;
type GroupTemplates = MagpieStateSnapshot['groupTemplates'];

export function createCollector(options: HostOptions, botResponseIds: ReadonlySet<string> = new Set()): Pick<MagpieHost, 'collect' | 'traces'> &
  { botModels: BotHost['models']; botTraces: BotHost['traces']; quotaUsage(params: ActionParams<'quota.usage'>): Promise<RpcResult> } {
  const usage = new UsageReader(options.configDir);
  const nativeUsage = new NativeUsageReader(options);
  const restricted = options.allowedProvider !== undefined;
  const concurrencySamples = new ConcurrencySamples();
  const handoff = restricted ? undefined : createInspectionHandoff(options.configDir);
  let lastAccounts: Accounts | undefined;
  let quotaSample: { accounts: Accounts; quotas: MagpieStateSnapshot['quotas']; trace: unknown; settings: ReturnType<typeof row> } | undefined;
  let traceRequest: Promise<unknown> | undefined;
  let templateSample: { until: number; value: GroupTemplates } | undefined;
  let templateRequest: Promise<GroupTemplates> | undefined;

  function readTrace(): Promise<unknown> {
    // The snapshot and trace subscription can poll together; share only an in-flight request.
    return traceRequest ??= requestJSON(options, '/v1/magpie/trace').finally(() => { traceRequest = undefined; });
  }

  async function loadAccounts(version: string | undefined, liveRead: boolean) {
    const [file, cache, logins, live] = await Promise.all([
      readJSON(options, 'providers.json').then(row), desktopCache(options, 'providers', version), readJSON(options, 'logins.json'),
      // The upstream filter is applied after provider.All(), which can discover and remember other sign-ins.
      liveRead ? readAccounts(options) : undefined,
    ]);
    const saved = cachedAccounts(options, file, cache, logins);
    const savedByPin = new Map(saved.map(account => [account.pin, account]));
    const values = live?.map(account => {
      const cached = savedByPin.get(account.pin);
      if (!cached || cached.kind !== account.kind) return account;
      // Live state owns enablement and models. Fill missing display metadata only
      // from the same typed account, never by list position or a similar label.
      return { ...account, user: account.user || cached.user, maskedKey: account.maskedKey || cached.maskedKey,
        plan: account.plan || cached.plan };
    }) ?? saved;
    const accounts = new Accounts(values, file.providers, cache.providers);
    return { accounts, file, cache, logins };
  }

  async function traceAccounts(): Promise<Accounts> {
    if (lastAccounts) return lastAccounts;
    const gateway = row(await readJSON(options, 'gateway.json'));
    const loaded = await loadAccounts(str(gateway.version) || undefined, false);
    return lastAccounts ??= loaded.accounts;
  }

  async function agentModels() {
    if (restricted) return {};
    try { return row(row(await requestJSON(options, '/v1/magpie/agent-models')).agents); }
    catch (error) {
      if (error instanceof HostError && error.code === 'NOT_FOUND') return {}; // gateway built without agent wiring
      throw error;
    }
  }

  async function templates(): Promise<GroupTemplates> {
    if (restricted) return unavailableTemplates('供应商白名单模式下请在 Mac 上查看模板');
    if (!options.adminKey) return unavailableTemplates('需在 Mac 上配置 Magpie 管理网关键');
    if (templateSample && performance.now() < templateSample.until) return templateSample.value;
    // This is the full native Routing page read. It enumerates providers and can
    // discover sign-ins or schedule model listing, so don't use the 500 ms poll cadence.
    return templateRequest ??= requestAdmin(options, '/routing-groups')
      .then((state) => collectTemplates(recordList(state.templates)))
      .catch((error: unknown) => {
        if (!(error instanceof HostError)) throw error;
        return unavailableTemplates(error.code === 'FORBIDDEN' ? '请在 Mac 上检查管理网关键的权限'
          : error.code === 'NOT_FOUND' ? '本机 Magpie 未提供路由组模板接口'
          : '无法读取本机 Magpie 的路由组模板，请在 Mac 上检查');
      })
      .then((value) => {
        // Only retain the wire projection, and throttle unavailable replies too.
        templateSample = { value, until: performance.now() + templateTtlMs };
        return value;
      })
      .finally(() => { templateRequest = undefined; });
  }

  return {
    async collect(mac, revision) {
      const now = new Date();
      const [{ accounts, file, cache, logins }, state, selected, settings, profiles, trace, concurrency, quotas, checkins, totals, groupTemplates] = await Promise.all([
        loadAccounts(mac.magpieVersion, !restricted), desktopCache(options, 'agents', mac.magpieVersion), agentModels(),
        readJSON(options, 'settings.json').then(row), readJSON(options, 'profiles.json').then(row), readTrace(),
        requestJSON(options, '/v1/magpie/concurrency').then(row),
        // kept=1 never asks vendors. Under the acceptance red line it still
        // isn't passive enough: CachedCards also walks provider.All().
        restricted ? readJSON(options, 'quotas.json') : requestJSON(options, '/v1/magpie/quotas?kept=1'),
        readJSON(options, 'plugin-checkin.json').then(row),
        restricted ? usage.read(now).then(usage => ({ usage, sessions: undefined })) : nativeUsage.read(),
        templates(),
      ]);
      const cards = restricted ? accounts.keptCards(quotas) : requiredArray(quotas, 'data', '缓存额度');
      if (!concurrency.data || !Array.isArray(concurrency.active)) throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法读取的并发状态');
      const { failures, tickets } = terminalFailures(options, trace, accounts, botResponseIds);
      const recent = new Map(failures.map(item => [item.id, item]));
      for (const item of handoff?.(tickets) ?? []) recent.set(item.id, item);
      const seats = collectSeatHealth(options, trace, concurrency, accounts, now, true);
      const snapshot = snapshotSchema.safeParse({
        schemaVersion: 1, revision, capturedAt: now.toISOString(), macInfo: mac, allowedProvider: options.allowedProvider,
        canUpdateAccounts: !restricted && !!options.adminKey, quotaHistorySupported: !restricted,
        agents: collectAgents(state, selected, cache, settings, accounts), profiles: collectProfiles(profiles, state),
        recentSessions: collectSessions(options, traceRoutes(trace), concurrency, settings, totals.sessions),
        inspectionFailures: [...recent.values()], seatHealth: concurrencySamples.observe(seats, now.getTime()), quotas: collectQuotas(options, accounts, cards, settings, logins, checkins, cache, now),
        providers: accounts.providers(), usage: totals.usage, routingGroups: collectGroups(file, state, accounts),
        groupTemplates, providerPresets: collectPresets(cache),
      });
      if (!snapshot.success) throw new HostError('HOST_ERROR', '本机 Magpie 状态不符合移动端协议');
      lastAccounts = accounts;
      if (!restricted) quotaSample = { accounts, quotas: snapshot.data.quotas, trace, settings };
      return snapshot.data;
    },
    async quotaUsage({ accountPin, windowIndex, windowName }) {
      if (restricted) throw new HostError('FORBIDDEN', '供应商白名单模式下请在 Mac 查看请求明细');
      const sample = quotaSample;
      if (!sample) throw new HostError('UNAVAILABLE', '请刷新配额后查看请求明细');
      const account = [...sample.accounts.byPin.values()].find(account => account.opaquePin === accountPin);
      const window = sample.quotas.find(quota => quota.accountPin === accountPin)?.windows[windowIndex];
      if (!account || !window || window.name !== windowName) throw new HostError('CONFLICT', '配额窗口已更新，请返回上一级重新选择');
      return { quotaUsage: await readQuotaUsage(options, account, window, new Date(), traceRoutes(sample.trace), sample.settings) };
    },
    async traces() {
      const [trace, accounts] = await Promise.all([readTrace(), traceAccounts()]);
      const batch = traceBatchSchema.safeParse(collectTraces(options, trace, accounts));
      if (!batch.success) throw new HostError('HOST_ERROR', '本机 Magpie 路由轨迹不符合移动端协议');
      return batch.data;
    },
    botModels() {
      if (!lastAccounts) return [];
      const catalog = new Map<string, BotModel>();
      for (const account of lastAccounts.byPin.values()) {
        if (!account.on || (options.allowedProvider && options.allowedProvider !== account.provider)) continue;
        for (const id of new Set(account.models)) {
          if (!id.startsWith(`${account.provider}/`) || !botModelIdSchema.safeParse(id).success) continue;
          const item = catalog.get(id) ?? { id, providerName: lastAccounts.providerName(account.provider).slice(0, 160), accounts: [] };
          item.accounts.push({ accountPin: account.opaquePin, displayLabel: lastAccounts.label(account).slice(0, 160) });
          catalog.set(id, item);
        }
      }
      return [...catalog.values()];
    },
    async botTraces() {
      const [trace, accounts] = await Promise.all([readTrace(), traceAccounts()]);
      return collectBotTraces(options, trace, accounts, botResponseIds);
    },
  };
}
