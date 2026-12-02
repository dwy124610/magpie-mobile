import { test } from 'bun:test';
import { probeRelay } from '../../../scripts/relay-probe';
import { startRelay } from './server';

test('pairs, authenticates both sockets, relays encrypted RPC and unbinds', async () => {
  const service = startRelay({ port: 0 });
  try { await probeRelay(`ws://127.0.0.1:${service.port}`); }
  finally { await service.stop(true); }
}, 15_000);
