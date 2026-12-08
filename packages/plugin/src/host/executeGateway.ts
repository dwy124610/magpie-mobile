import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionParams, RpcResult } from '@magpie-mobile/protocol';
import manifest from '../../package.json';
import { HostError } from '../hostContract';
import { readAccounts, readJSON, requestJSON } from './access';
import type { HostAccount, HostOptions } from './access';
import { Accounts } from './collectAccounts';
import { row } from './collectSafe';
import { collectRestingSeats } from './collectTrace';

type Row = Record<string, unknown>;
const providerId = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const nativeId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const opaqueId = /^[A-Za-z0-9_-]{43}$/;
const modelId = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;
const mobilePackage = resolve(fileURLToPath(new URL('../../', import.meta.url)));

export function asObject(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

// Go's struct JSON fields are also matched case-insensitively. Reject
// ambiguous spellings rather than reasoning about a different value.
export function nativeField(row: Row, field: string): unknown {
  const keys = Object.keys(row).filter((key) => key.toLowerCase() === field.toLowerCase());
  if (keys.length > 1) throw new HostError('HOST_ERROR', '本机 Magpie 配置包含冲突的字段');
  return keys[0] === undefined ? undefined : row[keys[0]];
}

export function requireProvider(options: HostOptions, id: string): string {
  if (!providerId.test(id) || ['group', 'auto', 'magpie'].includes(id)) throw new HostError('BAD_REQUEST', '请指定有效的供应商 ID');
  if (options.allowedProvider !== undefined && id !== options.allowedProvider) {
    throw new HostError('FORBIDDEN', '此操作只允许在指定供应商内进行');
  }
  return id;
}

async function configGenerations(options: HostOptions, file: string): Promise<Row[]> {
  const current = await readJSON(options, file);
  if (current === undefined) return [{}]; // native does not recover a deliberately absent file
  const backup = await readJSON(options, `${file}.bak`);
  return (backup === undefined ? [current] : [current, backup]).map((value) => {
    const config = asObject(value);
    if (!config) throw new HostError('HOST_ERROR', '本机 Magpie 配置格式无法确认');
    return config;
  });
}

export async function checkScope(options: HostOptions, operation: 'probe' | 'refresh'): Promise<void> {
  for (const settings of await configGenerations(options, 'settings.json')) {
    if (options.allowedProvider !== undefined) {
      // /accounts and /quotas/refresh build All() before narrowing their
      // result. Account discovery can save other logins during that read.
      if (nativeField(settings, 'noAccountDiscovery') !== true) {
        throw new HostError('UNAVAILABLE', '本机账号发现可能更新其他供应商，无法在白名单模式安全执行');
      }
      if (options.allowedProvider === 'commandcode-plan') {
        throw new HostError('UNAVAILABLE', '关闭账号发现时 Magpie 不提供 Command Code Plan 订阅账号，无法在白名单模式安全执行');
      }
      const legacy = nativeField(settings, 'trayUsage');
      const pinned = nativeField(settings, 'trayUsages') ?? (legacy == null || legacy === '' ? [] : [legacy]);
      // Both RefreshUsage and a change in the account that last answered a
      // request wake the tray. Any non-total card makes it call global Quotas.
      if (!Array.isArray(pinned) || pinned.some((id) => typeof id !== 'string' || !id.startsWith('usage:'))) {
        throw new HostError('UNAVAILABLE', '本机菜单栏配额卡可能刷新其他供应商，无法在白名单模式安全执行');
      }
    }
    if (operation === 'probe') {
      const route = nativeField(settings, 'redactRouteTo');
      if (route != null && (typeof route !== 'string' || route.trim() !== '')) {
        throw new HostError('FORBIDDEN', '隐私转发可能在固定账号前改写路由，无法安全测速');
      }
    }
  }
  if (options.allowedProvider !== undefined) {
    // An enabled, unverified plugin may rewrite a request before pinTo,
    // or run account discovery code of its own during catalog construction.
    for (const config of await configGenerations(options, 'plugins.json')) {
      const plugins = nativeField(config, 'plugins') ?? [];
      if (!Array.isArray(plugins) || plugins.some((value) => {
        const plugin = asObject(value);
        if (!plugin) return true;
        if (nativeField(plugin, 'off') === true) return false;
        const spec = nativeField(plugin, 'spec');
        return typeof spec !== 'string' || !(spec === 'magpie-plugin-mobile' ||
          spec === manifest.name || spec === `${manifest.name}@latest` || spec === `${manifest.name}@${manifest.version}` ||
          (spec.startsWith('/') || spec.startsWith('file:///')) && resolve(spec.replace(/^file:\/\//, '')) === mobilePackage);
      })) {
        throw new HostError('UNAVAILABLE', '无法确认其他 Magpie 插件不会改变供应商范围');
      }
    }
  }
}

export async function checkProviderConfig(options: HostOptions, id: string, operation: 'probe' | 'refresh', key: boolean): Promise<void> {
  for (const config of await configGenerations(options, 'providers.json')) {
    const providers = nativeField(config, 'providers') ?? [];
    if (!Array.isArray(providers)) throw new HostError('HOST_ERROR', '本机 Magpie 供应商配置格式无法确认');
    let found = false;
    for (const value of providers) {
      const row = asObject(value);
      if (!row) throw new HostError('HOST_ERROR', '本机 Magpie 供应商配置格式无法确认');
      const pid = nativeField(row, 'id');
      const aliases = nativeField(row, 'was');
      if (aliases != null && !Array.isArray(aliases)) throw new HostError('HOST_ERROR', '本机 Magpie 供应商别名格式无法确认');
      if (pid !== id) {
        if (typeof pid === 'string' && pid.trim().toLowerCase() === id ||
          Array.isArray(aliases) && aliases.some((alias) => typeof alias === 'string' && alias.trim().toLowerCase() === id)) {
          throw new HostError('CONFLICT', '供应商 ID 与本机配置中的其他供应商冲突');
        }
        continue;
      }
      if (found) throw new HostError('CONFLICT', '本机存在重复的供应商 ID');
      found = true;
      const preset = nativeField(row, 'preset');
      if (preset != null && (typeof preset !== 'string' || preset.trim() === 'remote-magpie')) {
        throw new HostError('FORBIDDEN', '远端 Magpie 可能转发到其他供应商，无法确认操作范围');
      }
      if (operation === 'probe') {
        const fallback = nativeField(row, 'fallback');
        const careful = nativeField(row, 'capCareful');
        // The gateway may plan fallback models and read quotas before it
        // applies X-Magpie-Account. The header is not a preflight guard.
        if (fallback != null && (!Array.isArray(fallback) || fallback.length > 0) || careful != null && careful !== false) {
          throw new HostError('FORBIDDEN', '供应商配置了回退路由或请求前配额读取，无法安全测速');
        }
      }
    }
    if (key && !found) throw new HostError('UNAVAILABLE', '无法确认此 API Key 属于本机配置的供应商');
  }
}

export function resolveLiveAccount(accounts: HostAccount[], pin: string, requireOn = false): HostAccount {
  const matches = accounts.filter((entry) => entry.opaquePin === pin);
  const account = matches[0];
  if (!account) throw new HostError('NOT_FOUND', '找不到此账号，请刷新列表');
  if (!nativeId.test(account.id) || account.pin !== `${account.provider}/${account.id}`) {
    throw new HostError('HOST_ERROR', '无法验证本机账号选择标识');
  }
  if (matches.length !== 1 || accounts.some((entry) => entry !== account && entry.provider === account.provider &&
    (entry.id.toLowerCase() === account.id.toLowerCase() ||
      account.user !== undefined && entry.user?.toLowerCase() === account.user.toLowerCase()))) {
    throw new HostError('CONFLICT', '本机账号标识不唯一，请在 Mac 上检查账号列表');
  }
  if (requireOn && !account.on) throw new HostError('FORBIDDEN', '此账号未启用，请在 Mac 上检查账号状态');
  return account;
}

export function pinRequired(pin: string): void {
  if (!opaqueId.test(pin)) throw new HostError('NOT_FOUND', '找不到此账号，请刷新列表');
}

export function requireUnrestricted(options: HostOptions, message: string): void {
  if (options.allowedProvider !== undefined) throw new HostError('UNAVAILABLE', message);
}

export async function executeAccountTest(options: HostOptions, { accountPin, model }: ActionParams<'account.test'>,
  source?: { headers: Record<string, string>; observe: (reply: unknown) => void }): Promise<RpcResult> {
  pinRequired(accountPin);
  const explicitProvider = model?.split('/')[0];
  if (model !== undefined && (!modelId.test(model) || !explicitProvider)) {
    throw new HostError('BAD_REQUEST', '测速必须使用该账号所列的完整供应商/模型 ID');
  }
  const only = explicitProvider ?? options.allowedProvider;
  if (only !== undefined) requireProvider(options, only);
  await checkScope(options, 'probe');
  const account = resolveLiveAccount(await readAccounts(options, only), accountPin, true);
  const id = requireProvider(options, account.provider);
  const eligible = account.models.filter((ref) => ref.length <= 512 && modelId.test(ref) && ref.startsWith(`${id}/`));
  const picked = model ?? eligible[0];
  if (!picked || !eligible.includes(picked)) throw new HostError('NOT_FOUND', '找不到此账号可用的测速模型');
  await checkProviderConfig(options, id, 'probe', account.kind === 'key');

  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  // The OpenAI Luna route rejects a one-token output budget.
  const maxTokens = picked === 'openai/gpt-6-luna' ? 16 : 1;
  try {
    const reply = asObject(await requestJSON(options, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Magpie-Mobile', ...source?.headers, 'X-Magpie-Account': account.pin },
      body: JSON.stringify({ model: picked, messages: [{ role: 'user', content: '.' }], max_tokens: maxTokens, stream: false }),
    }));
    source?.observe(reply);
    if (reply?.error != null || !Array.isArray(reply?.choices) || reply.choices.length === 0) {
      return { ok: false, latencyMs: elapsed(), errorText: '本机网关未返回有效的测速结果' };
    }
    return { ok: true, latencyMs: elapsed() };
  } catch (error) {
    return { ok: false, latencyMs: elapsed(), errorText: error instanceof HostError ? error.message : '未能完成测速，请在 Mac 上检查账号和网关状态' };
  }
}

export async function executeQuotaRefresh(options: HostOptions, { providerId: asked }: ActionParams<'quota.refresh'>): Promise<RpcResult> {
  const target = asked ?? options.allowedProvider;
  if (target === undefined) throw new HostError('BAD_REQUEST', '请选中一个供应商再刷新配额，不支持全量刷新');
  const id = requireProvider(options, target);
  await checkScope(options, 'refresh');
  await checkProviderConfig(options, id, 'refresh', options.allowedProvider !== undefined);
  const result = asObject(await requestJSON(options, `/v1/magpie/quotas/refresh?${new URLSearchParams({ provider: id })}`, {
    method: 'POST', signal: AbortSignal.timeout(35_000),
  }));
  if (!Array.isArray(result?.data)) throw new HostError('HOST_ERROR', '本机网关返回了无法读取的配额状态');
  if (!result.data.some((value: unknown) => asObject(value)?.provider === id)) {
    throw new HostError('UNAVAILABLE', '本机网关没有返回该供应商的配额卡');
  }
  // The endpoint returns kept cards (including rate-limited repeats). It
  // acknowledges the refresh request, not per-vendor freshness or success.
  return {};
}

export async function resolveCodexResetAccount(options: HostOptions, pin: string): Promise<string> {
  pinRequired(pin);
  if (options.allowedProvider !== undefined) {
    throw new HostError('UNAVAILABLE', 'Codex 重置卡需要账号发现，无法在供应商白名单模式安全操作');
  }
  const account = resolveLiveAccount(await readAccounts(options, 'codex'), pin, true);
  if (account.kind !== 'account' || !account.user?.trim() || account.user.trim() !== account.user || /[\x00-\x1f\x7f]/.test(account.user)) {
    throw new HostError('UNAVAILABLE', '没有可操作重置卡的本机 Codex 订阅账号');
  }
  return account.user;
}

export async function executeSpendReset(options: HostOptions, { accountPin, window }: ActionParams<'quota.spendReset'>): Promise<RpcResult> {
  if (window !== undefined) {
    if (!['5h', 'weekly', 'team'].includes(window)) throw new HostError('BAD_REQUEST', '重置窗口不正确');
    throw new HostError('UNAVAILABLE', '本机网关只能使用 Codex 通用重置卡，不支持按窗口使用');
  }
  if (!options.adminKey) throw new HostError('UNAVAILABLE', '使用重置卡需要在 Mac 上明确配置具备完整访问权限的网关键');
  const user = await resolveCodexResetAccount(options, accountPin);
  const result = asObject(await requestJSON(options, `/v1/magpie/quotas/codex-reset?${new URLSearchParams({ user })}`, {
    method: 'POST', headers: { Authorization: `Bearer ${options.adminKey}` }, signal: AbortSignal.timeout(40_000),
  }));
  switch (result?.code) {
    case 'reset': return { ok: true };
    case 'nothing_to_reset': throw new HostError('CONFLICT', '当前没有需要重置的窗口，未使用重置卡');
    case 'no_credit': throw new HostError('CONFLICT', '此账号没有可用的重置卡');
    case 'already_redeemed':
    case 'already_used': throw new HostError('CONFLICT', '重置卡已被使用，请先刷新配额');
    default: throw new HostError('HOST_ERROR', '未确认重置结果，请先刷新配额再检查');
  }
}

export async function executeSeatUnrest(options: HostOptions, { restKey }: ActionParams<'seat.unrest'>): Promise<RpcResult> {
  requireUnrestricted(options, '本机席位恢复接口无法在白名单模式安全执行');
  if (!/^[A-Za-z0-9_-]{43}$/.test(restKey)) throw new HostError('NOT_FOUND', '找不到此席位，请刷新状态');
  const trace = row(await requestJSON(options, '/v1/magpie/trace'));
  if (!Array.isArray(trace.routes)) throw new HostError('HOST_ERROR', '本机网关没有返回有效的路由状态');
  const accounts = new Accounts(await readAccounts(options), undefined, undefined);
  const match = [...collectRestingSeats(options, trace, accounts, new Date()).entries()].find(([, value]) => value.seat.restKey === restKey);
  if (!match) throw new HostError('NOT_FOUND', '此席位的冷却已结束或状态已变化，请刷新');
  requireProvider(options, match[1].seat.providerId);
  const result = row(await requestJSON(options, '/v1/magpie/unrest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: match[0] }),
  }));
  if (result.lifted !== true) throw new HostError('CONFLICT', '本机未解除此席位的冷却，请刷新状态');
  return {};
}
