import { createHash } from 'node:crypto';
import type { ActionParams, ProviderModels, RpcResult } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import { readAccounts, requestJSON } from './access';
import type { HostAccount, HostOptions } from './access';
import { ref, refs, text } from './collectSafe';
import { executeProviderModelSelection } from './executeCli';
import { executeProviderFilePolicy } from './executeFiles';
import { asObject, pinRequired, requireProvider, requireUnrestricted, resolveLiveAccount } from './executeGateway';

type Row = Record<string, unknown>;
const fingerprint = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 10);
const poolStrategies = new Set(['smart', 'order', 'rotate', 'usage', 'pace', 'weight', 'free', 'fast', 'drain', 'pace-drain']);
const control = /[\p{Cc}\p{Cf}]/u;

export async function requestAdmin(options: HostOptions, path: string, body?: Row): Promise<Row> {
  const key = options.adminKey;
  if (!key || !/^[\x21-\x7e]+$/.test(key)) {
    throw new HostError('UNAVAILABLE', '需在 Mac 上明确配置 Magpie 管理网关键');
  }
  const headers = { Authorization: `Bearer ${key}` };
  const reply = asObject(await requestJSON(options, `/v1/magpie/admin${path}`, body === undefined ? { headers } : {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(25_000),
  }));
  if (!reply || reply.error || reply.fileError) throw new HostError('HOST_ERROR', '未确认本机 Magpie 的操作结果，请刷新检查');
  return reply;
}

export function recordList(value: unknown): Row[] {
  if (!Array.isArray(value) || value.some((entry) => !asObject(entry))) {
    throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法读取的管理状态');
  }
  return value as Row[];
}

function providerFrom(state: Row, id: string): Row {
  const rows = recordList(state.providers).filter((item) => item.id === id);
  if (!rows.length) throw new HostError('NOT_FOUND', '找不到此供应商，请刷新列表');
  if (rows.length !== 1) throw new HostError('CONFLICT', '本机供应商标识不唯一');
  return rows[0]!;
}

function keyFrom(provider: Row, id: string): Row {
  const keys = recordList(provider.keyList).filter((item) => item.id === id);
  if (keys.length !== 1 || !/^[a-f0-9]{10}$/.test(id)) throw new HostError('CONFLICT', '无法确认此 API Key 的本机记录，请刷新列表');
  return keys[0]!;
}

function loginUser(account: HostAccount): string {
  if (!account.user || account.user !== account.user.trim() || control.test(account.user)) {
    throw new HostError('UNAVAILABLE', '无法确认此订阅账号的本机登录名称');
  }
  return account.user;
}

function unconfirmed(): never {
  throw new HostError('HOST_ERROR', '未确认本机 Magpie 已保存更改，请刷新检查');
}

export async function executeProviderModels(options: HostOptions, params: ActionParams<'provider.models.get'> | ActionParams<'provider.models.set'>): Promise<RpcResult> {
  requireUnrestricted(options, '当前 Mac 的供应商白名单限制了模型编辑');
  const id = requireProvider(options, params.providerId);
  const before = await requestAdmin(options, '/providers');
  const account = params.accountPin === undefined ? undefined : resolveLiveAccount(await readAccounts(options, id), params.accountPin);
  if (account && account.provider !== id) throw new HostError('FORBIDDEN', '只能编辑该供应商自己的账号模型');
  const accountRef = account && (account.kind === 'key' ? account.id : loginUser(account));

  function models(state: Row) {
    const provider = providerFrom(state, id);
    const grants = asObject(provider.accountModels) ?? {};
    if (account?.kind === 'key') keyFrom(provider, account.id);
    if (account?.kind === 'account' && asObject(provider.account)?.agent !== id) {
      throw new HostError('UNAVAILABLE', '无法确认此供应商的本机登录管理标识');
    }
    const chosen = refs(accountRef && Object.hasOwn(grants, accountRef.toLowerCase())
      ? grants[accountRef.toLowerCase()] : accountRef ? [] : provider.chosen);
    const mode: ProviderModels['mode'] = accountRef ? chosen.length ? 'picked' : 'all'
      : provider.noModels === true ? 'none' : provider.bestInFamily === true ? 'best'
        : provider.freeOnly === true ? 'free' : chosen.length ? 'picked' : 'all';
    const selected = mode === 'picked' ? chosen.sort() : [];
    const catalog = new Map<string, ProviderModels['options'][number]>();
    for (const item of recordList(provider.models ?? [])) {
      const refId = ref(item.id);
      if (refId && (!accountRef || item.on === true)) {
        catalog.set(refId, { id: refId, name: text(item.name, 80) ?? refId.slice(0, 80), enabled: item.on === true });
      }
    }
    if (accountRef) {
      for (const [ids, hidden, names] of [
        [provider.drawIds, provider.hiddenDrawers, provider.drawNames],
        [provider.filmIds, provider.hiddenVideomakers, undefined],
      ]) {
        const excluded = new Set(refs(hidden));
        for (const refId of refs(ids)) if (!excluded.has(refId) && !catalog.has(refId)) {
          catalog.set(refId, { id: refId, name: text(asObject(names)?.[refId], 80) ?? refId.slice(0, 80), enabled: true });
        }
      }
    }
    const offered = [...catalog.keys()];
    for (const refId of selected) if (!catalog.has(refId)) catalog.set(refId, { id: refId, name: refId.slice(0, 80), enabled: false });
    const entries = [...catalog.values()].sort((a, b) => a.id.localeCompare(b.id));
    if (entries.length > 2000 || selected.length > 1000) throw new HostError('UNAVAILABLE', '模型列表超出手机可编辑范围，请在 Mac 上操作');
    const revision = createHash('sha256').update(JSON.stringify([id, params.accountPin, mode, selected, entries])).digest('base64url');
    return { offered, value: { revision, mode, selected, options: entries } };
  }

  const current = models(before);
  if (!('revision' in params)) return { providerModels: current.value };
  if (current.value.revision !== params.revision) throw new HostError('CONFLICT', 'Mac 上的模型设置刚刚发生变化，请刷新模型列表');
  const { mode } = params;
  const selected = [...new Set(params.selected)].sort();
  const known = new Set([...current.offered, ...current.value.selected]);
  if (account && mode !== 'all' && mode !== 'picked' ||
      (mode === 'picked') !== Boolean(selected.length) ||
      selected.some(value => !known.has(value) || !account && ['all', 'none', 'best', 'free'].includes(value.toLowerCase()))) {
    throw new HostError('BAD_REQUEST', '请从当前列表选择有效模型');
  }
  const matches = (value: ProviderModels) => value.mode === mode && JSON.stringify(value.selected) === JSON.stringify(selected);
  if (matches(current.value)) return { providerModels: current.value };
  if (accountRef) {
    await requestAdmin(options, '/provider/accountmodels', { id, account: accountRef, allow: selected,
      ...(selected.length ? { offered: current.offered } : {}) });
  } else {
    await executeProviderModelSelection(options, id, mode === 'picked' ? selected : [mode]);
  }
  const saved = models(await requestAdmin(options, '/providers')).value;
  if (!matches(saved)) unconfirmed();
  return { providerModels: saved };
}

export function checkedWeight(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 1000) throw new HostError('BAD_REQUEST', '权重必须是 0–1000 的整数');
  return value <= 1 ? 0 : value;
}

export async function executeAccountUpdate(options: HostOptions, { accountPin, alias, enabled }: ActionParams<'account.update'>): Promise<RpcResult> {
  requireUnrestricted(options, '启停或重命名账号可能同步其他供应商的模型列表，无法在白名单模式安全执行');
  if (alias === undefined && enabled === undefined) throw new HostError('BAD_REQUEST', '请指定要修改的账号设置');
  if (alias !== undefined && control.test(alias)) throw new HostError('BAD_REQUEST', '备注名不能包含控制字符');
  pinRequired(accountPin);
  const state = await requestAdmin(options, '/providers');
  const post = (path: string, body: Row) => requestAdmin(options, path, body);
  const account = resolveLiveAccount(await readAccounts(options), accountPin);
  const id = requireProvider(options, account.provider);
  const existing = providerFrom(state, id);
  if (enabled === true && existing.off === true) throw new HostError('CONFLICT', '请先在 Mac 上启用此供应商');

  const operations: (() => Promise<void>)[] = [];
  if (account.kind === 'key') {
    const ref = account.id;
    const saved = keyFrom(existing, ref);
    if (alias !== undefined && (saved.name ?? '') !== alias) operations.push(async () => {
      const after = providerFrom(await post('/keys/rename', { id, ref, name: alias }), id);
      if ((keyFrom(after, ref).name ?? '') !== alias) unconfirmed();
    });
    if (enabled !== undefined && saved.on !== enabled) operations.push(async () => {
      const after = providerFrom(await post(enabled ? '/keys/on' : '/keys/off', { id, ref }), id);
      if (keyFrom(after, ref).on !== enabled) unconfirmed();
    });
  } else {
    const user = loginUser(account);
    const login = asObject(existing.account);
    // providerInfo uses the exact ID the login handlers take (including a
    // plugin's provider ID, not the generic Account.Agent value "plugin").
    if (login?.agent !== id) throw new HostError('UNAVAILABLE', '无法确认此供应商的本机登录管理标识');
    if (alias !== undefined) {
      const name = alias.replace(/\s+/gu, ' ');
      if ([...name].length > 64) throw new HostError('BAD_REQUEST', '订阅账号备注名最多 64 个字符');
      if ((asObject(existing.accountNames)?.[user.toLowerCase()] ?? '') !== name) operations.push(async () => {
        const after = providerFrom(await post('/provider/accountname', { id, account: user, alias: name }), id);
        if ((asObject(after.accountNames)?.[user.toLowerCase()] ?? '') !== name) unconfirmed();
      });
    }
    if (enabled !== undefined && account.on !== enabled) operations.push(async () => {
      await post(enabled ? '/login/on' : '/login/off', { agent: id, user });
      const after = resolveLiveAccount(await readAccounts(options, id), accountPin);
      if (after.on !== enabled) unconfirmed();
    });
  }

  // Native alias and enable/disable are separate writes, not a transaction.
  for (const [index, perform] of operations.entries()) {
    try { await perform(); } catch (error) {
      if (index === 0) throw error;
      throw new HostError('HOST_ERROR', '部分账号设置可能已经保存，请刷新列表确认后再试');
    }
  }
  return {};
}

export async function executePoolAndPolicy(options: HostOptions, params: ActionParams<'provider.setPoolAndPolicy'>): Promise<RpcResult> {
  const id = requireProvider(options, params.providerId);
  requireUnrestricted(options, '修改号池可能同步其他供应商的 Agent 模型列表，无法在白名单模式安全执行');
  const { poolStrategy, accountWeights, limitRestOff, restCapOff } = params;
  const routing = poolStrategy === 'smart' ? '' : poolStrategy;
  const entries = Object.entries(accountWeights ?? {});
  if (entries.length > 100) throw new HostError('BAD_REQUEST', '一次最多修改 100 个账号权重');
  for (const [pin, weight] of entries) { pinRequired(pin); checkedWeight(weight); }
  const changes = Number(routing !== undefined) + entries.length + Number(limitRestOff !== undefined) + Number(restCapOff !== undefined);
  if (!changes) throw new HostError('BAD_REQUEST', '请指定要修改的号池设置');
  const state = await requestAdmin(options, '/providers');
  const existing = providerFrom(state, id);
  if (poolStrategy !== undefined && !poolStrategies.has(poolStrategy) && poolStrategy !== existing.routing) {
    throw new HostError('BAD_REQUEST', '本机 Magpie 不支持此号池策略');
  }
  const accounts = entries.length ? await readAccounts(options, id) : [];
  const weights = entries.map(([pin, value]) => {
    const account = resolveLiveAccount(accounts, pin);
    if (account.provider !== id) throw new HostError('FORBIDDEN', '只能修改该供应商的账号权重');
    if (account.kind === 'key') keyFrom(existing, account.id);
    else loginUser(account);
    return { account, weight: checkedWeight(value) };
  });
  if (changes === 1 && routing !== undefined) {
    const after = providerFrom(await requestAdmin(options, '/provider/route', { id, routing }), id);
    if (after.routing !== routing) unconfirmed();
  } else if (changes === 1 && weights[0]) {
    const { account, weight } = weights[0];
    if (account.kind === 'key') {
      const after = providerFrom(await requestAdmin(options, '/keys/weight', { id, ref: account.id, weight }), id);
      if ((keyFrom(after, account.id).weight ?? 0) !== weight) unconfirmed();
    } else {
      const user = loginUser(account);
      const after = providerFrom(await requestAdmin(options, '/provider/accountweight', { id, account: user, weight }), id);
      if ((asObject(after.accountWeights)?.[user.toLowerCase()] ?? 0) !== weight) unconfirmed();
    }
  } else {
    // General provider/save is an edit form, not a patch. It can implicitly
    // clear unrelated fields. FollowEdits reloads the one atomic policy edit.
    const nativeAccount = asObject(existing.account)?.agent === id;
    return executeProviderFilePolicy(options, id, { nativeAccount, routing, weights, limitRestOff, restCapOff });
  }
  return {};
}

export async function executeAddApiKey(options: HostOptions, { presetId, apiKey, alias }: ActionParams<'provider.addApiKey'>): Promise<RpcResult> {
  requireProvider(options, presetId);
  requireUnrestricted(options, '新增供应商会同步全局模型目录，无法在白名单模式安全执行');
  // Native provider/save splits pasted values into several keys. V1 adds
  // exactly one. Never send a credential on a process command line.
  if (/[\s,;，；"'`\p{Cc}\p{Cf}]/u.test(apiKey) || alias && (control.test(alias) || alias.includes(apiKey))) {
    throw new HostError('BAD_REQUEST', '请提供单个 API Key，备注名不能包含密钥或控制字符');
  }
  const before = await requestAdmin(options, '/providers');
  const presets = recordList(before.presets).filter((row) => row.id === presetId);
  if (!presets.length) throw new HostError('NOT_FOUND', '找不到要添加的供应商预设');
  if (presets.length !== 1) throw new HostError('CONFLICT', '本机供应商预设标识不唯一');
  const preset = presets[0]!;
  if (preset.noKey === true || preset.vertex === true || preset.splitAccounts === true || preset.kind === 'remote' ||
    ![preset.chat, preset.responses, preset.anthropic, preset.decide].some((value) => typeof value === 'string' && value && !value.includes('{'))) {
    throw new HostError('UNAVAILABLE', '此供应商不能仅用一个 API Key 添加，请在 Mac 上完成设置');
  }
  const providers = recordList(before.providers);
  const ref = fingerprint(apiKey);
  if (providers.some((p) => p.preset === presetId && recordList(p.keyList).some((k) => k.id === ref))) {
    throw new HostError('CONFLICT', '此供应商已经保存该 API Key，请刷新列表');
  }
  const known = new Set(providers.map((provider) => provider.id));
  const after = await requestAdmin(options, '/provider/save', { new: true, preset: presetId, key: apiKey });
  const matches = recordList(after.providers).filter((p) => !known.has(p.id) && p.preset === presetId &&
    recordList(p.keyList).some((k) => k.id === ref));
  const id = matches[0]?.id;
  if (matches.length !== 1 || typeof id !== 'string') unconfirmed();
  requireProvider(options, id);
  if (alias) {
    try {
      if (keyFrom(providerFrom(await requestAdmin(options, '/keys/rename', { id, ref, name: alias }), id), ref).name !== alias) unconfirmed();
    } catch {
      throw new HostError('HOST_ERROR', '供应商已添加，但未确认备注名已保存，请刷新列表检查');
    }
  }
  return { ok: true };
}
