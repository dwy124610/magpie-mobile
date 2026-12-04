import { expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OTP_TTL } from '@magpie-mobile/protocol';
import { startRelay } from '../../relay/src/server';
import { MobileBridge } from './bridge';
import { IdentityStore } from './identity';
import { serveBindingPage } from './page';
import { botFixture, fixtureMac } from '../../../scripts/bot-fixture';

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  return port;
}

test('binding page session survives plugin restarts with derived secret and flags stale tokens as SESSION_EXPIRED', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-page-session-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const fake = botFixture({ mac });
  const sessionSecret = createHmac('sha256', disk.current.exchangeKey)
    .update('magpie-mobile-bridge-page-session-v1').digest('base64url');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;

  const bridge1 = new MobileBridge('ws://127.0.0.1:1', mac, disk, fake.host);
  const page1 = serveBindingPage(port, bridge1, sessionSecret);
  let page2: ReturnType<typeof serveBindingPage> | undefined;
  let bridge2: MobileBridge | undefined;
  try {
    const html = await (await fetch(origin)).text();
    const token = /name="bridge-session" content="([^"]+)"/.exec(html)?.[1];
    expect(token).toBe(sessionSecret);
    expect(html).toContain('<div class="nav-bot" id="bot-nav">');
    expect(html).not.toContain('<div class="nav-bot" id="bot-nav" hidden>');

    const js = await (await fetch(`${origin}/page.js`)).text();
    expect(js).not.toContain("$('bot-nav').hidden");
    expect(js).toContain('SESSION_EXPIRED');

    const css = await (await fetch(`${origin}/page.css`)).text();
    expect(html).toContain('id="confirm-close"');
    expect(html).toContain('class="dialog-panel"');
    expect(html).toContain('id="qr-action"');
    expect(html).toContain('id="qr-placeholder-detail"');
    expect(js).not.toContain("feedback($('pair-feedback'), 'warning', '二维码已过期'");
    expect(css).toContain('height: fit-content;');
    expect(css).not.toContain('dialog[open] { display: grid;');

    // Restart the binding page server with a new bridge instance and same derived secret.
    await page1.stop(true);
    bridge1.stop();

    bridge2 = new MobileBridge('ws://127.0.0.1:1', mac, disk, fake.host);
    page2 = serveBindingPage(port, bridge2, sessionSecret);

    // Existing token from before restart still works for status and enabling inspection on cold start.
    const statusRes = await fetch(`${origin}/api/status`, { headers: { 'X-Magpie-Bridge': token! } });
    expect(statusRes.status).toBe(200);

    const toggleRes = await fetch(`${origin}/api/bot/config`, {
      method: 'POST',
      headers: { 'X-Magpie-Bridge': token!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(toggleRes.status).toBe(200);
    const botState = await toggleRes.json() as { config: { enabled: boolean }; models: unknown[] };
    expect(botState.config.enabled).toBe(true);
    expect(botState.models.length).toBeGreaterThan(0);

    // A stale or missing token returns 403 with SESSION_EXPIRED so the page can auto-recover.
    const staleRes = await fetch(`${origin}/api/status`, { headers: { 'X-Magpie-Bridge': 'stale-token' } });
    expect(staleRes.status).toBe(403);
    expect(await staleRes.json()).toMatchObject({ code: 'SESSION_EXPIRED' });
  } finally {
    await page1.stop(true);
    await page2?.stop(true);
    bridge1.stop();
    bridge2?.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('binding page creates 5-minute pairing QR codes and renders minute-second countdowns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-page-pair-ttl-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const fake = botFixture({ mac });
  const relay = startRelay({ port: 0 });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const bridge = new MobileBridge(`ws://127.0.0.1:${relay.port}`, mac, disk, fake.host);
  const page = serveBindingPage(port, bridge);
  try {
    bridge.start();
    const deadline = Date.now() + 4_000;
    while (!bridge.status().connected && Date.now() < deadline) await Bun.sleep(20);
    expect(bridge.status().connected).toBe(true);

    const html = await (await fetch(origin)).text();
    const token = /name="bridge-session" content="([^"]+)"/.exec(html)?.[1]!;
    const before = Date.now();
    const pairRes = await fetch(`${origin}/api/pair/create`, {
      method: 'POST',
      headers: { 'X-Magpie-Bridge': token, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(pairRes.status).toBe(200);
    const pair = await pairRes.json() as { uri: string; expiresAt: string; qr: string };
    const after = Date.now();
    expect(pair.uri.startsWith('magpie-mobile://pair?')).toBe(true);
    expect(pair.qr.startsWith('data:image/png;base64,')).toBe(true);
    const expiresAt = Date.parse(pair.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(before + OTP_TTL * 1000 - 1000);
    expect(expiresAt).toBeLessThanOrEqual(after + OTP_TTL * 1000 + 1000);

    const js = await (await fetch(`${origin}/page.js`)).text();
    const match = /function formatCountdown\([\s\S]*?\n\}/.exec(js);
    expect(match).toBeTruthy();
    const formatCountdown = new Function(`${match![0]}; return formatCountdown;`)() as (seconds: number) => string;
    expect(formatCountdown(300)).toBe('5 分钟');
    expect(formatCountdown(299.2)).toBe('5 分钟');
    expect(formatCountdown(298.8)).toBe('4 分 59 秒');
    expect(formatCountdown(60)).toBe('1 分钟');
    expect(formatCountdown(59)).toBe('59 秒');
    expect(formatCountdown(0.2)).toBe('1 秒');
  } finally {
    await page.stop(true);
    bridge.stop();
    await relay.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pairing retries with 60 seconds when an older external relay ignores longer TTLs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-page-legacy-pair-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const attempts: number[] = [];
  let legacyExpiry = '';
  const relay = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      return server.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      open(socket) { socket.send(JSON.stringify({ type: 'relay.authenticated' })); },
      message(socket, input) {
        const packet = JSON.parse(String(input));
        if (packet.type !== 'pair.registerOtp') return;
        attempts.push(packet.ttlSec);
        if (packet.ttlSec !== 60) return;
        legacyExpiry = new Date(Date.now() + 60_000).toISOString();
        socket.send(JSON.stringify({ type: 'pair.otpRegistered', requestId: packet.requestId, expiresAt: legacyExpiry }));
      },
    },
  });
  const bridge = new MobileBridge(`ws://127.0.0.1:${relay.port}`, mac, disk, botFixture({ mac }).host);
  try {
    bridge.start();
    const deadline = Date.now() + 1_000;
    while (!bridge.status().connected && Date.now() < deadline) await Bun.sleep(20);
    expect(bridge.status().connected).toBe(true);

    const pair = await bridge.createPairing();
    expect(attempts).toEqual([OTP_TTL, 60]);
    expect(pair.expiresAt).toBe(legacyExpiry);
    expect(pair.uri).toStartWith('magpie-mobile://pair?');
  } finally {
    bridge.stop();
    await relay.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
