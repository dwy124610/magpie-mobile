import { HostError } from '../hostContract';

export function loopbackGateway(address: string): string {
  const url = new URL(address.includes('://') ? address : `http://${address}`);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new HostError('HOST_ERROR', '本机网关不是有效的回环地址');
  }
  return url.origin;
}
export async function requestJSON(options: { gatewayUrl: string }, path: string, init: RequestInit = {}): Promise<unknown> {
  if (!/^\/(?!\/)/.test(path) || path.includes('\\')) throw new HostError('BAD_REQUEST', '网关接口路径无效');
  const base = loopbackGateway(options.gatewayUrl);
  const headers = new Headers(init.headers);
  let response: Response;
  try {
    // Bun otherwise honors inherited HTTP(S)_PROXY even for loopback. Never
    // send local gateway requests or responses through a proxy.
    response = await fetch(`${base}${path}`, { ...init, headers, proxy: false, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(5_000) });
  } catch { throw new HostError('UNAVAILABLE', '无法连接本机 Magpie 网关'); }
  if (!response.ok) {
    const code = response.status === 401 || response.status === 403 ? 'FORBIDDEN' : response.status === 404 ? 'NOT_FOUND' : response.status === 409 ? 'CONFLICT' : 'HOST_ERROR';
    throw new HostError(code, `本机 Magpie 没有完成操作（HTTP ${response.status}）`);
  }
  if (response.status === 204) return null;
  try { return await response.json(); } catch { throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法读取的状态'); }
}
