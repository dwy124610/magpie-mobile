import { startRelay } from './server';
import { QuotaPush } from './quotaPush';
import { QuotaDatabase } from './quota';
import { parseArgs } from 'node:util';
import { UNLIMITED_RELAY_QUOTA } from '@magpie-mobile/protocol';

const path = process.env.MAGPIE_RELAY_QUOTA_DB ?? '/var/lib/magpie-mobile-relay/quota.sqlite';
const [command, subcommand, ...args] = process.argv.slice(2);
const usage = 'Usage: magpie-mobile-relay [key create [--quota <bytes|KiB|MiB|GiB|GB|unlimited>] [--label <label>] | key list | key revoke <key_id>] (default: 10GB)';
const mib = 1024 ** 2;

function keyCommand(db: QuotaDatabase) {
  if (subcommand === 'create') {
    const { values } = parseArgs({ args, options: { quota: { type: 'string' }, label: { type: 'string' } } });
    const amount = values.quota ?? '10GB';
    const match = /^(\d+)(KiB|MiB|GiB|GB)?$/.exec(amount);
    const units = { KiB: 1024, MiB: mib, GiB: 1024 ** 3, GB: 1_000_000_000 };
    const bytes = amount === 'unlimited' ? UNLIMITED_RELAY_QUOTA
      : match ? Number(match[1]) * (units[match[2] as keyof typeof units] ?? 1) : 0;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error(usage);
    const { keyId, key } = db.create(bytes, values.label);
    console.log(JSON.stringify({ keyId, key }));
  } else if (subcommand === 'list' && !args.length) {
    console.log(JSON.stringify(db.list()));
  } else if (subcommand === 'revoke' && args.length === 1) {
    if (!db.revoke(args[0]!)) throw new Error('KEY ID not found');
  } else throw new Error(usage);
}

if (command === 'key') {
  const db = new QuotaDatabase(path);
  try { keyCommand(db); } finally { db.close(); }
} else {
  if (command) throw new Error(usage);
  const port = Number(process.env.RELAY_PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid RELAY_PORT');
  const quota = /^(1|true)$/i.test(process.env.MAGPIE_RELAY_REQUIRE_KEY ?? '') ? new QuotaDatabase(path) : undefined;
  const pushDb = process.env.MAGPIE_QUOTA_PUSH_DB;
  const pushAccess = process.env.MAGPIE_EXPO_PUSH_ACCESS_TOKEN;
  if (Boolean(pushAccess) !== Boolean(pushDb)) throw new Error('Configure both quota push settings');
  const quotaPush = pushDb && pushAccess ? new QuotaPush(pushDb, pushAccess) : undefined;
  const server = startRelay({ hostname: process.env.RELAY_HOST ?? '127.0.0.1', port, quota, quotaPush });
  console.log(`Magpie Mobile relay listening on ${server.hostname}:${server.port}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => { await server.stop(true); await quotaPush?.close(); quota?.close(); });
  }
}
