import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

type ModelTraceCapability = 'mobile' | 'summary' | 'reports';

async function modelTraceEndpoint(configDir: string, capability: ModelTraceCapability) {
  const name = capability + '-v1.json';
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
  return { origin: `http://127.0.0.1:${port}`, key };
}

export async function modelTraceReportLink(configDir: string, runId: string) {
  const { origin } = await modelTraceEndpoint(configDir, 'reports').catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return modelTraceEndpoint(configDir, 'mobile');
  });
  const url = new URL('/', origin);
  url.searchParams.set('runId', runId);
  url.hash = 'resultsTitle';
  return url.href;
}

export async function modelTraceLocal(configDir: string, capability: ModelTraceCapability, body?: object): Promise<unknown> {
  const { origin, key } = await modelTraceEndpoint(configDir, capability);
  const response = await fetch(`${origin}/v1/${capability}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ModelTrace-Service': key },
    body: body ? JSON.stringify(body) : undefined, proxy: false, redirect: 'error', signal: AbortSignal.timeout(21_000),
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new ModelTraceLocalError(data);
  return data;
}

export class ModelTraceLocalError extends Error {
  readonly code: unknown;

  constructor(result: unknown) {
    const code = result && typeof result === 'object' && 'error' in result ? result.error : undefined;
    const messages = new Map([
      ['admin_required', '请先在 Mac 上配置模型指纹的管理网关键。'],
      ['forbidden', '当前 Mac 未授权此模型指纹操作。'],
      ['run_busy', '当前有检测或账号操作，请完成后重试。'],
      ['write_busy', '当前有检测或账号操作，请完成后重试。'],
      ['invalid_cron', '请填写有效的五字段 Cron，留空可关闭定时巡检。'],
      ['invalid_inspection_accounts', '启用巡检前请选择检测账号。'],
      ['invalid_inspection_models', '请选择有参考指纹的 GPT 模型。'],
      ['invalid_selection', '检测范围已变化，请刷新后重新选择。'],
      ['invalid_concurrency', '并发上限须为 1–6 的整数，留空使用默认值。'],
    ]);
    super((typeof code === 'string' && messages.get(code)) || '模型指纹操作未完成，请刷新结果确认。');
    this.code = code;
  }
}
