import { createHmac } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HostError } from '../hostContract';
import { accountIdentity, isMaskedKey } from './collectSafe';

export interface HostOptions {
  configDir: string;
  gatewayUrl: string;
  pinSalt: string;
  allowedProvider?: string;
  exe?: string;
  adminKey?: string;
  webUrl?: string;
  webKey?: string;
}
export interface HostAccount {
  provider: string;
  providerName: string;
  id: string;
  pin: string;
  opaquePin: string;
  kind: 'account' | 'key';
  label: string;
  user?: string;
  maskedKey?: string;
  plan?: string;
  on: boolean;
  models: string[];
}
const object = (data: unknown): Record<string, unknown> => data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
const str = (data: unknown): string => typeof data === 'string' ? data : '';

export async function readMobileAdminKey(configDir: string, supplied: string | undefined): Promise<string | undefined> {
  const valid = (key: string) => /^[!-~]{1,1024}$/.test(key) ? key : undefined;
  if (supplied !== undefined) return valid(supplied.trim());
  try {
    const file = await open(join(configDir, 'mobile-admin-key'), constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) return;
      return valid((await file.readFile('utf8')).trim());
    } finally { await file.close(); }
  } catch { return undefined; }
}

export function loopbackGateway(address: string): string {
  const url = new URL(address.includes('://') ? address : `http://${address}`);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new HostError('HOST_ERROR', '本机网关不是有效的回环地址');
  }
  return url.origin;
}
export async function requestJSON(options: Pick<HostOptions, 'gatewayUrl'>, path: string, init: RequestInit = {}): Promise<unknown> {
  if (!/^\/(?!\/)/.test(path) || path.includes('\\')) throw new HostError('BAD_REQUEST', '网关接口路径无效');
  const base = loopbackGateway(options.gatewayUrl);
  const headers = new Headers(init.headers);
  let response: Response;
  try {
    // Bun otherwise honors inherited HTTP(S)_PROXY even for loopback. Never
    // send local management credentials or responses through a proxy.
    response = await fetch(`${base}${path}`, { ...init, headers, proxy: false, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(5_000) });
  } catch { throw new HostError('UNAVAILABLE', '无法连接本机 Magpie 网关'); }
  if (!response.ok) {
    const code = response.status === 401 || response.status === 403 ? 'FORBIDDEN' : response.status === 404 ? 'NOT_FOUND' : response.status === 409 ? 'CONFLICT' : 'HOST_ERROR';
    throw new HostError(code, `本机 Magpie 没有完成操作（HTTP ${response.status}）`);
  }
  if (response.status === 204) return null;
  try { return await response.json(); } catch { throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法读取的状态'); }
}
export async function readJSON(options: HostOptions, name: string): Promise<unknown> {
  if (name.split('/').some((part) => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))) throw new HostError('BAD_REQUEST', '配置文件路径无效');
  try { return JSON.parse(await readFile(join(options.configDir, name), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new HostError('HOST_ERROR', '无法读取本机 Magpie 配置');
  }
}
export function opaquePin(options: HostOptions, pin: string): string {
  return createHmac('sha256', options.pinSalt).update(`magpie-mobile/account/1\0${pin}`).digest('base64url');
}

export async function readAccounts(options: HostOptions, providerId?: string): Promise<HostAccount[]> {
  const response = object(await requestJSON(options, `/v1/magpie/accounts?models=1${providerId ? `&provider=${encodeURIComponent(providerId)}` : ''}`));
  if (!Array.isArray(response.data)) throw new HostError('HOST_ERROR', '无法读取 Magpie 的账号列表');
  return response.data.flatMap((item: unknown): HostAccount[] => {
    const x = object(item);
    const provider = str(x.provider);
    const id = str(x.id);
    const pin = str(x.pin);
    if (!provider || !id || pin !== `${provider}/${id}` || (x.kind !== 'account' && x.kind !== 'key') || (providerId && provider !== providerId)) return [];
    const user = str(x.user).trim();
    const hostLabel = str(x.label).trim();
    const maskedKey = x.kind === 'key' && isMaskedKey(hostLabel) ? hostLabel : undefined;
    // Magpie documents label as an alias or masked key, but a default account label can be a login.
    const alias = hostLabel !== user && hostLabel !== id && !maskedKey ? accountIdentity(hostLabel, 80) : undefined;
    const label = alias ?? '';
    return [{ provider, id, pin, opaquePin: opaquePin(options, pin), providerName: str(x.providerName) || provider, kind: x.kind,
      label, user: user || undefined, maskedKey, plan: str(x.plan) || undefined, on: x.on === true,
      models: Array.isArray(x.models) ? x.models.filter((value): value is string => typeof value === 'string' && value.length > 0)
        .map((value) => value.startsWith(`${provider}/`) ? value : `${provider}/${value}`) : [] }];
  });
}
