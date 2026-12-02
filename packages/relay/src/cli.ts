import { startRelay } from './server';

const port = Number(process.env.RELAY_PORT ?? '8787');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid RELAY_PORT');
const server = startRelay({ port });
console.log(`Magpie Mobile relay listening on ${server.hostname}:${server.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void server.stop(true); });
}
