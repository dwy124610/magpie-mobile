import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

export async function modelTraceLocal(configDir: string, capability: 'mobile' | 'summary', body?: object): Promise<unknown> {
  const name = capability === 'mobile' ? 'mobile-v1.json' : 'summary-v1.json';
  const file = await open(join(configDir, 'model-trace-batch', name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let endpoint: { port?: unknown; key?: unknown; version?: unknown };
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 512 || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
      throw new Error('Invalid ModelTrace descriptor');
    }
    endpoint = JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
  const { port, key, version } = endpoint;
  if (version !== 1 || typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535 ||
    typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('Invalid ModelTrace descriptor');
  const response = await fetch(`http://127.0.0.1:${port}/v1/${capability}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ModelTrace-Service': key },
    body: body ? JSON.stringify(body) : undefined, proxy: false, redirect: 'error', signal: AbortSignal.timeout(21_000),
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new ModelTraceLocalError(data);
  return data;
}

export class ModelTraceLocalError extends Error {
  constructor(result: unknown) {
    const code = result && typeof result === 'object' && 'error' in result ? result.error : undefined;
    super(code === 'admin_required' ? '请先在 Mac 上配置模型指纹的管理网关键。'
      : code === 'run_busy' || code === 'write_busy' ? '当前有检测或账号操作，请完成后重试。'
      : '模型指纹操作未完成，请核对本机权限或刷新结果。');
  }
}
