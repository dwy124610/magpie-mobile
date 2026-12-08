import assert from 'node:assert/strict';
import { join } from 'node:path';
import { connect as connectTls } from 'node:tls';
import type { ServerWebSocket } from 'bun';
import { envelopeSchema, parsePairUri } from '@magpie-mobile/protocol';
import { Companion } from '../apps/mobile/src/companion';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { serveBindingPage } from '../packages/plugin/src/page';
import { TransportSettings } from '../packages/plugin/src/transport';
import { QuotaDatabase } from '../packages/relay/src/quota';
import { startRelay } from '../packages/relay/src/server';
import { fixtureHost } from './qa-fixture';

type Tunnel = { path: string; upstream?: WebSocket; pending: string[]; closed: boolean };

async function waitFor(check: () => boolean, reason: string) {
  const deadline = Date.now() + 5_000;
  while (!check() && Date.now() < deadline) await Bun.sleep(10);
  assert(check(), reason);
}

async function run(directory: string) {
  assert(directory, 'The fixture requires a temporary certificate directory');
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
  const quota = new QuotaDatabase(join(directory, 'official-quota.sqlite'));
  const issued = quota.create(4 * 1024 ** 2, 'local TLS acceptance');
  const officialServer = startRelay({ hostname: '127.0.0.1', port: 0, quota });
  const officialOrigin = `ws://127.0.0.1:${officialServer.port}`;
  const backend = startRelay({ hostname: '127.0.0.1', port: 0 });
  const backendOrigin = `http://127.0.0.1:${backend.port}`;
  const evidence = { httpsHealthChecks: 0, encryptedFrames: 0, keySentToVps: false, plaintextBusinessOnRelay: false };
  const observe = (wire: string) => {
    const frame: unknown = JSON.parse(wire);
    if (envelopeSchema.safeParse(frame).success) evidence.encryptedFrames++;
    if (typeof frame === 'object' && frame && 'type' in frame && frame.type === 'relay.useKey') evidence.keySentToVps = true;
    if (wire.includes(issued.key)) evidence.keySentToVps = true;
    if (wire.includes('agent.setModel') || wire.includes('commandcode-plan/fixture-deep')) evidence.plaintextBusinessOnRelay = true;
  };
  const tunnels = new Set<ServerWebSocket<Tunnel>>();
  const tls = Bun.serve<Tunnel>({
    hostname: '127.0.0.1', port: 0,
    tls: { key: Bun.file(join(directory, 'relay.key')), cert: Bun.file(join(directory, 'relay.pem')) },
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/ws/')) {
        if (server.upgrade(request, { data: { path, pending: [], closed: false } })) return;
        return new Response(null, { status: 400 });
      }
      if (path === '/health') evidence.httpsHealthChecks++;
      return fetch(`${backendOrigin}${path}`, {
        method: request.method, headers: { 'Content-Type': 'application/json' },
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
        redirect: 'error',
      });
    },
    websocket: {
      open(socket) {
        tunnels.add(socket);
        const data = socket.data;
        const upstream = new WebSocket(`${backendOrigin.replace(/^http/, 'ws')}${data.path}`);
        data.upstream = upstream;
        upstream.onopen = () => {
          if (data.closed) { upstream.close(); return; }
          for (const wire of data.pending) upstream.send(wire);
          data.pending = [];
        };
        upstream.onmessage = ({ data: wire }) => {
          if (data.closed || typeof wire !== 'string') return;
          observe(wire);
          socket.send(wire);
        };
        upstream.onclose = ({ code, reason }) => {
          if (!data.closed) socket.close(code === 1005 || code === 1006 ? 1011 : code, reason);
        };
        upstream.onerror = () => { if (!data.closed) socket.close(1011, 'local_proxy_error'); };
      },
      message(socket, wire) {
        if (typeof wire !== 'string' || socket.data.closed) return;
        observe(wire);
        const { upstream, pending } = socket.data;
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(wire);
        else pending.push(wire);
      },
      close(socket) {
        socket.data.closed = true;
        tunnels.delete(socket);
        socket.data.upstream?.close();
      },
    },
  });
  const vpsOrigin = `wss://localhost:${tls.port}`;
  const folder = join(directory, 'mac');
  const disk = new IdentityStore(folder);
  const mac = { macId: disk.current.macId, hostname: 'TLS fixture Mac', magpieVersion: 'fixture', gatewayPort: 3425 };
  const host = fixtureHost(mac);
  const transport = new TransportSettings(folder, undefined, officialOrigin);
  const bridge = new MobileBridge(transport, mac, disk, host);
  const vault = new Map<string, string>();
  const phone = new Companion({
    async get(key) { return vault.get(key) ?? null; },
    async set(key, value) { vault.set(key, value); },
    async remove(key) { vault.delete(key); },
  });
  const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const pagePort = reservation.port!;
  await reservation.stop(true);
  const page = serveBindingPage(pagePort, bridge);
  const pageOrigin = `http://127.0.0.1:${pagePort}`;
  try {
    const tlsProtocol = await new Promise<string>((resolve, reject) => {
      const socket = connectTls({ host: '127.0.0.1', port: tls.port!, servername: 'localhost', rejectUnauthorized: true }, () => {
        if (!socket.authorized) { socket.destroy(); reject(new Error('TLS peer certificate was not authorized')); return; }
        const protocol = socket.getProtocol();
        socket.end();
        resolve(protocol ?? 'TLS');
      });
      socket.on('error', reject);
    });
    const health = await fetch(`${vpsOrigin.replace(/^wss/, 'https')}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, service: 'magpie-mobile-relay' });
    const html = await (await fetch(pageOrigin)).text();
    const csrf = /name="bridge-session" content="([^"]+)"/.exec(html)?.[1];
    assert(csrf, 'Binding page must provide a CSRF token');
    const api = async <T>(path: string, body?: object, expectedStatus = 200): Promise<T> => {
      const response = await fetch(`${pageOrigin}/api/${path}`, {
        method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'x-magpie-bridge': csrf, Origin: pageOrigin },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(response.status, expectedStatus, `Binding API ${path} status`);
      return await response.json() as T;
    };
    bridge.start();
    await api('transport', { mode: 'official', lanPort: 18787, officialKey: issued.key });
    await waitFor(() => bridge.status().connected, 'Official fixture bridge did not authenticate');
    const initialPair = await api<{ uri: string }>('pair/create', { shareUsage: true });
    await phone.bind(initialPair.uri, 'TLS fixture phone');
    await waitFor(() => phone.store.getState().status === 'online', 'Official fixture phone did not connect');
    assert.equal(phone.store.getState().snapshot?.transport?.kind, 'official');
    const oldRelay = phone.store.getState().macs[0]?.relay;
    assert.equal(oldRelay, officialOrigin);
    const oldMobileId = disk.current.pairedMobiles[0]!.mobileId;
    const probe = await api<{ relay: string; latencyMs: number }>('transport/probe', { mode: 'vps', vpsUrl: vpsOrigin });
    assert(probe.latencyMs >= 0);
    assert.equal(probe.relay, vpsOrigin);
    const draft = { mode: 'vps', vpsUrl: vpsOrigin, lanPort: 18787 };
    const confirmation = await api<{ confirm: boolean }>('transport', draft, 409);
    assert.equal(confirmation.confirm, true);
    assert.equal(bridge.status().transport.mode, 'official');
    await api('transport', { ...draft, confirmed: true });
    await waitFor(() => phone.store.getState().transportFailure === 'rebind', 'Old phone did not receive rebind notice');
    assert.equal(phone.store.getState().macs[0]?.relay, oldRelay);
    assert.equal(disk.current.pairedMobiles.length, 0);
    await waitFor(() => bridge.status().connected && bridge.status().transport.mode === 'vps', 'VPS bridge did not authenticate over WSS');
    const status = await api<ReturnType<MobileBridge['status']>>('status');
    assert.equal(status.transport.vpsUrl, vpsOrigin);
    assert.equal(status.transport.hasOfficialKey, true);
    assert.equal(status.transport.quota, undefined);
    assert(!JSON.stringify(status).includes(issued.key), 'Status must not include a full KEY');
    const pair = await api<{ uri: string }>('pair/create', { shareUsage: true });
    assert.equal(parsePairUri(pair.uri).relay, vpsOrigin);
    assert(!pair.uri.includes(issued.key), 'Pairing must not include an official KEY');
    await phone.bind(pair.uri, 'TLS fixture phone');
    await waitFor(() => phone.store.getState().status === 'online', 'Phone did not complete encrypted pairing over WSS');
    assert.equal(phone.store.getState().snapshot?.transport?.kind, 'vps');
    assert.equal(phone.store.getState().snapshot?.transport?.quota, undefined);
    assert.equal(phone.store.getState().macs.length, 1);
    assert.equal(phone.store.getState().macs[0]?.relay, vpsOrigin);
    assert.notEqual(disk.current.pairedMobiles[0]?.mobileId, oldMobileId);
    const usedOfficialBytesBeforeVps = quota.lookup(issued.key)!.usedBytes;
    assert(usedOfficialBytesBeforeVps > 0, 'The preceding official session must have been metered');
    const originalModel = phone.store.getState().snapshot!.agents.find(agent => agent.id === 'fixture-agent')!.currentModel;
    await phone.run('agent.setModel', { agentId: 'fixture-agent', model: 'commandcode-plan/fixture-deep' });
    assert.equal(phone.store.getState().snapshot?.agents.find(agent => agent.id === 'fixture-agent')?.currentModel, 'commandcode-plan/fixture-deep');
    assert.equal((await host.collect(mac, 99)).agents.find(agent => agent.id === 'fixture-agent')?.currentModel, 'commandcode-plan/fixture-deep');
    await phone.run('agent.setModel', { agentId: 'fixture-agent', model: originalModel });
    const usedOfficialBytesAfterVps = quota.lookup(issued.key)!.usedBytes;
    assert.equal(usedOfficialBytesAfterVps, usedOfficialBytesBeforeVps, 'VPS forwarding must not use the saved official KEY quota');
    assert.equal(evidence.keySentToVps, false);
    assert.equal(evidence.plaintextBusinessOnRelay, false);
    return { tlsAuthorized: true, tlsProtocol, pairingKind: 'vps', configurationSynced: true, rescanCompleted: true,
      usedOfficialBytesBeforeVps, usedOfficialBytesAfterVps, ...evidence };
  } finally {
    phone.dispose();
    bridge.stop();
    await page.stop(true);
    for (const socket of tunnels) { socket.data.upstream?.close(); socket.close(); }
    await tls.stop(true);
    await backend.stop(true);
    await officialServer.stop(true);
    quota.close();
  }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await run(process.argv[2] ?? ''))); }
  catch (error) { console.error(error instanceof Error ? error.stack : 'TLS fixture failed'); process.exitCode = 1; }
}
