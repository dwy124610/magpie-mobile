import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { ActionParams, RpcResult } from '@magpie-mobile/protocol';
import { atomicWrite } from '../atomic';
import { HostError } from '../hostContract';
import { readJSON } from './access';
import type { HostAccount, HostOptions } from './access';
import { asObject, nativeField, requireUnrestricted, resolveCodexResetAccount } from './executeGateway';

type Row = Record<string, unknown>;

function fileStamp(path: string): string | undefined {
  try {
    const s = lstatSync(path, { bigint: true });
    if (!s.isFile()) throw new HostError('HOST_ERROR', '本机 Magpie 配置必须是普通文件');
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

type EditableFile = 'profiles.json' | 'settings.json' | 'providers.json';

async function editFile(options: HostOptions, file: EditableFile, edit: (row: Row) => boolean): Promise<RpcResult> {
  const path = join(options.configDir, file);
  const before = fileStamp(path);
  const raw = await readJSON(options, file);
  const row = raw === undefined ? {} : asObject(raw);
  if (!row) throw new HostError('HOST_ERROR', '本机 Magpie 配置格式无法确认');
  if (!edit(row)) return {};
  const json = `${JSON.stringify(row, null, 2)}\n`;
  if (before !== fileStamp(path)) throw new HostError('CONFLICT', 'Mac 上的配置刚刚发生变化，请刷新后重试');
  atomicWrite(path, json);
  return {};
}

function validateProfiles(profiles: Row): Row {
  if (Object.values(profiles).some((value) => value !== null && !asObject(value))) {
    throw new HostError('HOST_ERROR', '本机 Magpie 预设格式无法确认');
  }
  return profiles;
}

export async function readProfiles(options: HostOptions): Promise<Row> {
  const path = join(options.configDir, 'profiles.json');
  const before = fileStamp(path);
  const raw = await readJSON(options, 'profiles.json');
  if (before !== fileStamp(path)) throw new HostError('CONFLICT', 'Mac 上的预设刚刚发生变化，请刷新后重试');
  const profiles = raw === undefined ? {} : asObject(raw);
  if (!profiles) throw new HostError('HOST_ERROR', '本机 Magpie 预设格式无法确认');
  return validateProfiles(profiles);
}

export function executeProfileDelete(options: HostOptions, { name }: ActionParams<'profile.delete'>): Promise<RpcResult> {
  requireUnrestricted(options, '白名单模式不能删除整机预设');
  // profile.Load reads profiles.json anew; native Delete only removes
  // this metadata entry. It never applies a profile or edits an Agent.
  return editFile(options, 'profiles.json', (profiles) => {
    validateProfiles(profiles);
    if (!Object.hasOwn(profiles, name)) throw new HostError('NOT_FOUND', '找不到要删除的预设');
    delete profiles[name];
    return true;
  });
}

interface ProviderPolicy {
  nativeAccount: boolean;
  routing?: string;
  weights: { account: HostAccount; weight: number }[];
  limitRestOff?: boolean;
  restCapOff?: boolean;
}

export function executeProviderFilePolicy(options: HostOptions, id: string, policy: ProviderPolicy): Promise<RpcResult> {
  return editFile(options, 'providers.json', (config) => {
    const rows = nativeField(config, 'providers') ?? [];
    if (!Array.isArray(rows)) throw new HostError('HOST_ERROR', '本机 Magpie 供应商配置格式无法确认');
    const matches = rows.map((value) => {
      const row = asObject(value);
      if (!row) throw new HostError('HOST_ERROR', '本机 Magpie 供应商配置格式无法确认');
      return row;
    }).filter((row) => {
      const stored = nativeField(row, 'id');
      return typeof stored === 'string' && stored.trim().toLowerCase() === id;
    });
    if (!matches.length && !policy.nativeAccount) throw new HostError('UNAVAILABLE', '此供应商没有独立保存的配置，无法原子更新这些设置，请在 Mac 上修改');
    // Discovered subscriptions read an ID-only override even before native Magpie has saved one.
    const row: Row = matches[0] ?? { id };
    if (matches.length > 1 || nativeField(row, 'id') !== id) throw new HostError('CONFLICT', '无法唯一确认本机供应商配置');
    let changed = false;
    const set = (target: Row, field: string, value: unknown): void => {
      if (nativeField(target, field) === value) return;
      const key = Object.keys(target).find((key) => key.toLowerCase() === field.toLowerCase());
      if (key !== undefined) delete target[key];
      if (value !== undefined) target[field] = value;
      changed = true;
    };
    if (policy.routing !== undefined) set(row, 'routing', policy.routing || undefined);
    if (policy.limitRestOff !== undefined) set(row, 'limitRestOff', policy.limitRestOff || undefined);
    if (policy.restCapOff !== undefined) {
      const current = nativeField(row, 'restCap');
      if (current != null && !Number.isSafeInteger(current)) throw new HostError('HOST_ERROR', '本机供应商的冷却上限格式无法确认');
      // -1 turns off transient/5xx rests. Turning the switch back on
      // restores the default only if it was off, not an existing custom cap.
      if (policy.restCapOff || current === -1) set(row, 'restCap', policy.restCapOff ? -1 : undefined);
    }
    for (const { account, weight } of policy.weights) {
      if (account.provider !== id) throw new HostError('FORBIDDEN', '只能修改该供应商的账号权重');
      if (account.kind === 'key') {
        const keys = nativeField(row, 'keys') ?? [];
        if (!Array.isArray(keys)) throw new HostError('HOST_ERROR', '本机供应商的 Key 列表格式无法确认');
        const candidates = [row, ...keys.map((value) => {
          const key = asObject(value);
          if (!key) throw new HostError('HOST_ERROR', '本机供应商的 Key 列表格式无法确认');
          return key;
        })].filter((candidate) => {
          const key = nativeField(candidate, 'key');
          return typeof key === 'string' && key.trim() && createHash('sha256').update(key.trim()).digest('hex').slice(0, 10) === account.id;
        });
        const matched = candidates[0];
        if (!matched || candidates.length !== 1) throw new HostError('CONFLICT', '此 API Key 的本机配置刚刚发生变化，请刷新后重试');
        set(matched, matched === row ? 'keyWeight' : 'weight', weight || undefined);
      } else {
        if (!account.user) throw new HostError('HOST_ERROR', '无法确认此订阅账号的本机登录名称');
        const user = account.user.toLowerCase();
        const weights = asObject(nativeField(row, 'accountWeights') ?? {});
        if (!weights) throw new HostError('HOST_ERROR', '本机供应商的账号权重格式无法确认');
        const names = Object.keys(weights).filter((key) => key.trim().toLowerCase() === user);
        if (names.length > 1) throw new HostError('CONFLICT', '本机存在重复的账号权重记录');
        if ((weights[names[0] ?? user] ?? 0) === weight) continue;
        const next = Object.assign(Object.create(null) as Row, weights);
        if (names[0] !== undefined) delete next[names[0]];
        if (weight) next[user] = weight;
        set(row, 'accountWeights', Object.keys(next).length ? next : undefined);
      }
    }
    if (changed && !matches.length) config.providers = [...rows, row];
    return changed;
  });
}

export async function executeSetAutoReset(options: HostOptions, { accountPin, enabled }: ActionParams<'quota.setAutoReset'>): Promise<RpcResult> {
  const user = (await resolveCodexResetAccount(options, accountPin)).toLowerCase();
  return editFile(options, 'settings.json', (settings) => {
    const accounts = nativeField(settings, 'codexAutoReset') ?? [];
    const modes = asObject(nativeField(settings, 'codexAutoResetOnly') ?? {});
    if (!Array.isArray(accounts) || accounts.some((value) => typeof value !== 'string') || !modes ||
      Object.values(modes).some((mode) => typeof mode !== 'string')) {
      throw new HostError('HOST_ERROR', '本机 Magpie 重置卡设置格式无法确认');
    }
    const isUser = (name: string) => name.trim().toLowerCase() === user;
    const active = (accounts as string[]).some(isUser);
    const modesForUser = Object.keys(modes).filter((key) => key.toLowerCase() === user);
    if (modesForUser.length > 1) throw new HostError('CONFLICT', '本机存在重复的账号重置卡设置');
    const mode = modesForUser[0] === undefined ? undefined : modes[modesForUser[0]];
    const weekly = active && mode !== 'expiring';
    const expiring = active && mode !== 'week';
    if (expiring === enabled) return false;

    // Match SetCodexAutoResetCase: toggling expiring never changes the
    // account's weekly automation. The gateway re-reads settings.Load().
    const next = Object.assign(Object.create(null) as Row, modes);
    if (modesForUser[0] !== undefined) delete next[modesForUser[0]];
    if (weekly !== enabled) next[user] = enabled ? 'expiring' : 'week';
    for (const field of Object.keys(settings)) {
      if (['codexautoreset', 'codexautoresetonly'].includes(field.toLowerCase())) delete settings[field];
    }
    settings.codexAutoReset = weekly || enabled ? active ? accounts : [...accounts, user] : (accounts as string[]).filter((name) => !isUser(name));
    settings.codexAutoResetOnly = next;
    return true;
  });
}
