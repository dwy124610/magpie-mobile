import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { modelTraceSummarySchema } from '@magpie-mobile/protocol';
import type { ModelTraceSummary } from '@magpie-mobile/protocol';

export function createModelTraceSummaryReader(configDir: string) {
  return async (): Promise<ModelTraceSummary> => {
    try {
      const file = await open(join(configDir, 'model-trace-batch', 'summary-v1.json'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      let endpoint: { port?: unknown; key?: unknown; version?: unknown };
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 512 || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
          return { available: false };
        }
        endpoint = JSON.parse(await file.readFile('utf8'));
      } finally { await file.close(); }
      const { port, key, version } = endpoint;
      if (version !== 1 || typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535 ||
        typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return { available: false };
      const response = await fetch(`http://127.0.0.1:${port}/v1/summary`, {
        method: 'POST', redirect: 'error', proxy: false, signal: AbortSignal.timeout(2_500),
        headers: { 'X-ModelTrace-Service': key },
      });
      return response.ok ? modelTraceSummarySchema.parse(await response.json()) : { available: false };
    } catch { return { available: false }; }
  };
}
