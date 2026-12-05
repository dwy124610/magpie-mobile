import { createHmac } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { arenaReplySchema } from '@magpie-mobile/protocol';
import type { ArenaReply, ArenaRequest } from '@magpie-mobile/protocol';

const missing = '请在已绑定的 Mac 安装或更新竞技场插件。';
const fail = (status: number, error: string): ArenaReply => ({ status, data: JSON.stringify({ error }) });

export function createArenaCaller(configDir: string, identity: string, provider?: string) {
  return async (mobileId: string, request: ArenaRequest): Promise<ArenaReply> => {
    if (process.platform !== 'darwin') return fail(503, '真实模型目前需要连接已绑定的 Mac。');
    let port: number, key: string;
    try {
      const descriptor = await open(join(configDir, 'agent-arena', 'mobile-v1.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await descriptor.stat();
        if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size > 512) return fail(503, missing);
        const entry = JSON.parse(await descriptor.readFile('utf8'));
        if (entry.version !== 1) return fail(426, missing);
        if (!Number.isInteger(entry.port) || entry.port < 1024 || entry.port > 65535 ||
          typeof entry.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(entry.key)) return fail(503, missing);
        ({ port, key } = entry);
      } finally { await descriptor.close(); }
    } catch { return fail(503, missing); }
    const owner = createHmac('sha256', identity).update('arena-mobile-v1\0')
      .update(JSON.stringify([mobileId, provider ?? null])).digest('hex');
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/mobile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Arena-Mobile': key },
        body: JSON.stringify({ ...request, owner, provider }),
        redirect: 'error',
        signal: AbortSignal.timeout(9500),
      });
      if (!response.ok) return fail(503, missing);
      const result = arenaReplySchema.safeParse(await response.json());
      if (!result.success) return fail(426, missing);
      return result.data;
    } catch { return fail(503, 'Mac 上的竞技场暂未连接，请确认插件已启动并重试。'); }
  };
}
