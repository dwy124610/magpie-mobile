import { startRelay } from './server';
import { parseQuota, QuotaStore } from './quota';

const usage = '用法: magpie-mobile-relay key create --quota 10GiB [--label 名称] | key list | key revoke <key_id>';

function keyCommand(args: string[], path: string) {
  const [command, ...rest] = args;
  const store = new QuotaStore(path);
  try {
    if (command === 'create') {
      let quota: string | undefined;
      let label: string | undefined;
      for (let index = 0; index < rest.length; index += 2) {
        const option = rest[index];
        const value = rest[index + 1];
        if (value === undefined) throw new Error(usage);
        if (option === '--quota' && quota === undefined) quota = value;
        else if (option === '--label' && label === undefined) label = value;
        else throw new Error(usage);
      }
      if (!quota) throw new Error(usage);
      const created = store.create(parseQuota(quota), label);
      // The plaintext appears exactly once, only on this command's stdout.
      console.log(created.key);
      console.error(`KEY ID: ${created.record.keyId}`);
    } else if (command === 'list' && !rest.length) {
      console.log(JSON.stringify(store.list(), null, 2));
    } else if (command === 'revoke' && rest.length === 1) {
      if (!store.revoke(rest[0]!)) throw new Error('KEY ID 不存在');
      console.log('已吊销');
    } else throw new Error(usage);
  } finally { store.close(); }
}

export function main(args = process.argv.slice(2)) {
  const path = process.env.MAGPIE_RELAY_QUOTA_DB ?? '/var/lib/magpie-mobile-relay/quota.sqlite';
  if (args[0] === 'key') { keyCommand(args.slice(1), path); return; }
  if (args.length) throw new Error(usage);
  const port = Number(process.env.RELAY_PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid RELAY_PORT');
  const required = ['1', 'true'].includes(process.env.MAGPIE_RELAY_REQUIRE_KEY ?? '');
  const quota = required ? new QuotaStore(path) : undefined;
  let server: ReturnType<typeof startRelay>;
  try { server = startRelay({ port, quota }); }
  catch (error) { quota?.close(); throw error; }
  console.log(`Magpie Mobile relay listening on ${server.hostname}:${server.port}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      await server.stop(true);
      quota?.close();
    });
  }
}

if (import.meta.main) {
  try { main(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : '中继操作失败');
    process.exitCode = 1;
  }
}
