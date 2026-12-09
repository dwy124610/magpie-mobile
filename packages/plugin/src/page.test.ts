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
import { botFixture, FIXTURE_PRIMARY, fixtureMac } from '../../../scripts/bot-fixture';

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  return port;
}

test('binding page session survives plugin restarts, enforces strict CSP, and exposes 4-item desktop form UI', async () => {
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
    const res = await fetch(origin);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('img-src data:');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('https://');

    const html = await res.text();
    const avatar = /href="data:image\/png;base64,([a-zA-Z0-9+/=]+)"/.exec(html)?.[1] ?? '';
    const mobileAvatar = await Bun.file(new URL('../../../apps/mobile/assets/bot-avatar.png', import.meta.url)).arrayBuffer();
    expect(Buffer.from(avatar, 'base64').equals(Buffer.from(mobileAvatar))).toBeTrue();
    const token = /name="bridge-session" content="([^"]+)"/.exec(html)?.[1];
    expect(token).toBe(sessionSecret);
    expect(html).toContain('<html lang="zh-CN" data-theme="auto">');
    expect(html).toContain('id="primary-nav"');
    expect(html).toContain('id="theme-toggle"');
    expect(html).toContain('id="sticky-save-bar"');
    expect(html).toContain('id="dl-tab-android"');
    expect(html).toContain('id="dl-tab-ios"');
    expect(html).toContain('与管家聊');
    expect(html).not.toContain('data-panel="chooser"');
    expect(html).not.toContain('class="columns"');

    const js = await (await fetch(`${origin}/page.js`)).text();
    expect(js).not.toContain("$('bot-nav').hidden");
    expect(js).toContain('SESSION_EXPIRED');
    expect(js).toContain('createCombobox');
    expect(js).toContain("api('app-download')");

    const css = await (await fetch(`${origin}/page.css`)).text();
    expect(html).toContain('id="confirm-close"');
    expect(html).toContain('class="dialog-panel"');
    expect(html).toContain('id="qr-action"');
    expect(html).toContain('id="qr-placeholder-detail"');
    expect(js).not.toContain("feedback($('pair-feedback'), 'warning', '二维码已过期'");
    expect(css).toContain('height: fit-content;');
    expect(css).not.toContain('dialog[open] { display: grid;');
    expect(css).toContain('--bg-canvas: #0B101B;');
    expect(css).toContain('--bg-canvas: #F8FAFC;');

    // Restart the binding page server with a new bridge instance and same derived secret.
    await page1.stop(true);
    bridge1.stop();

    bridge2 = new MobileBridge('ws://127.0.0.1:1', mac, disk, fake.host);
    page2 = serveBindingPage(port, bridge2, sessionSecret);

    // Existing token from before restart still works for status, bot state/config/self-test.
    const statusRes = await fetch(`${origin}/api/status`, { headers: { 'X-Magpie-Bridge': token! } });
    expect(statusRes.status).toBe(200);

    const toggleRes = await fetch(`${origin}/api/bot/config`, {
      method: 'POST',
      headers: { 'X-Magpie-Bridge': token!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, primaryModel: FIXTURE_PRIMARY, primaryAccountPin: 'seat-a' }),
    });
    expect(toggleRes.status).toBe(200);
    const botState = await toggleRes.json() as { config: { enabled: boolean; primaryModel?: string }; models: unknown[] };
    expect(botState.config.enabled).toBe(true);
    expect(botState.config.primaryModel).toBe(FIXTURE_PRIMARY);
    expect(botState.models.length).toBeGreaterThan(0);

    const testRes = await fetch(`${origin}/api/bot/self-test`, {
      method: 'POST',
      headers: { 'X-Magpie-Bridge': token!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 'primary', target: { model: FIXTURE_PRIMARY, accountPin: 'seat-a' } }),
    });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toMatchObject({ ok: true });

    const unbindBad = await fetch(`${origin}/api/device/unbind`, {
      method: 'POST',
      headers: { 'X-Magpie-Bridge': token!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobileId: '' }),
    });
    expect(unbindBad.status).toBe(400);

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

test('GET / injects dark, light, and auto themes via ?theme= query parameter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-page-theme-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const bridge = new MobileBridge('ws://127.0.0.1:1', mac, disk, botFixture({ mac }).host);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const page = serveBindingPage(port, bridge);
  try {
    expect(await (await fetch(`${origin}/?theme=dark`)).text()).toContain('data-theme="dark"');
    expect(await (await fetch(`${origin}/?theme=light`)).text()).toContain('data-theme="light"');
    expect(await (await fetch(`${origin}/`)).text()).toContain('data-theme="auto"');
    expect(await (await fetch(`${origin}/?theme=invalid`)).text()).toContain('data-theme="auto"');
  } finally {
    await page.stop(true);
    bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /api/app-download returns QR codes for valid HTTPS config, enforces CSRF & Origin, and safely downgrades invalid URLs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-page-download-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const bridge = new MobileBridge('ws://127.0.0.1:1', mac, disk, botFixture({ mac }).host);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;

  // 1) Complete valid HTTPS APK configuration + default iOS TestFlight invite mode
  const pageConfigured = serveBindingPage(port, bridge, 'secret-download-1', {
    apkUrl: 'https://downloads.example.com/releases/magpie-mobile-release.apk',
    appVersion: '1.2.0',
    tfContact: '请发邮件至 maintainer@example.com 开通邀请',
  });
  try {
    // Missing or wrong CSRF header -> 403 SESSION_EXPIRED
    const noToken = await fetch(`${origin}/api/app-download`);
    expect(noToken.status).toBe(403);
    expect(await noToken.json()).toMatchObject({ code: 'SESSION_EXPIRED' });

    const badToken = await fetch(`${origin}/api/app-download`, { headers: { 'X-Magpie-Bridge': 'wrong' } });
    expect(badToken.status).toBe(403);
    expect(await badToken.json()).toMatchObject({ code: 'SESSION_EXPIRED' });

    // Illegal Origin -> rejected with 404
    const badOrigin = await fetch(`${origin}/api/app-download`, {
      headers: { 'X-Magpie-Bridge': 'secret-download-1', Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(404);

    // Authorized request returns full metadata + Data URL QR codes under strict CSP
    const okRes = await fetch(`${origin}/api/app-download`, {
      headers: { 'X-Magpie-Bridge': 'secret-download-1' },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(okRes.headers.get('content-security-policy')).toContain('img-src data:');
    const body = await okRes.json() as {
      version: string;
      android: { available: boolean; url: string | null; qr: string | null; filename: string | null };
      ios: { mode: string; testflightAppUrl: string; publicUrl: string | null; qr: string; contactHint: string; requestTemplate: string };
    };
    expect(body.version).toBe('1.2.0');
    expect(body.android.available).toBe(true);
    expect(body.android.url).toBe('https://downloads.example.com/releases/magpie-mobile-release.apk');
    expect(body.android.filename).toBe('magpie-mobile-release.apk');
    expect(body.android.qr?.startsWith('data:image/png;base64,')).toBe(true);
    expect(body.ios.mode).toBe('testflight_invite');
    expect(body.ios.testflightAppUrl).toBe('https://apps.apple.com/app/testflight/id899247664');
    expect(body.ios.publicUrl).toBeNull();
    expect(body.ios.qr.startsWith('data:image/png;base64,')).toBe(true);
    expect(body.ios.contactHint).toBe('请发邮件至 maintainer@example.com 开通邀请');
    expect(body.ios.requestTemplate).toContain('TestFlight');
  } finally {
    await pageConfigured.stop(true);
  }

  // 2) Explicitly disabled or non-HTTPS URLs safely downgrade without throwing 500
  const invalidUrls = ['', 'javascript:alert(1)', 'http://plain.example.com/app.apk', 'https://user:pass@example.com/app.apk', 'not-a-url'];
  for (const invalid of invalidUrls) {
    const p = await freePort();
    const o = `http://127.0.0.1:${p}`;
    const pageBad = serveBindingPage(p, bridge, 'secret-download-2', {
      apkUrl: invalid,
      iosPublicUrl: invalid,
    });
    try {
      const res = await fetch(`${o}/api/app-download`, { headers: { 'X-Magpie-Bridge': 'secret-download-2' } });
      expect(res.status).toBe(200);
      const data = await res.json() as {
        android: { available: boolean; url: string | null; qr: string | null; filename: string | null };
        ios: { mode: string; publicUrl: string | null; qr: string };
      };
      expect(data.android).toEqual({ available: false, url: null, qr: null, filename: null });
      expect(data.ios.mode).toBe('testflight_invite');
      expect(data.ios.publicUrl).toBeNull();
      expect(data.ios.qr.startsWith('data:image/png;base64,')).toBe(true);
    } finally {
      await pageBad.stop(true);
    }
  }

  // 3) Optional iOS public link mode
  const p3 = await freePort();
  const pagePublicIos = serveBindingPage(p3, bridge, 'secret-download-3', {
    iosPublicUrl: 'https://testflight.apple.com/join/ExampleCode',
  });
  try {
    const res = await fetch(`http://127.0.0.1:${p3}/api/app-download`, { headers: { 'X-Magpie-Bridge': 'secret-download-3' } });
    expect(res.status).toBe(200);
    const data = await res.json() as { android: { available: boolean; latest?: boolean; url: string | null; qr: string | null };
      ios: { mode: string; publicUrl: string | null; qr: string } };
    if (process.env.MAGPIE_MOBILE_APK_URL === undefined) {
      expect(data.android).toMatchObject({ available: true, latest: true, url: 'https://magpie.dwy520ryj.xin/downloads/magpie-mobile.apk' });
      expect(data.android.qr).toStartWith('data:image/png;base64,');
    }
    expect(data.ios.mode).toBe('public_link');
    expect(data.ios.publicUrl).toBe('https://testflight.apple.com/join/ExampleCode');
    expect(data.ios.qr.startsWith('data:image/png;base64,')).toBe(true);
  } finally {
    await pagePublicIos.stop(true);
    bridge.stop();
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

    const bindingPage = await fetch(origin);
    expect(bindingPage.headers.get('content-security-policy')).toMatch(/frame-ancestors [^;]*\bhttp:\/\/wails\.localhost;/);
    const html = await bindingPage.text();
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

test('relay setup starts the Agent with free-form SSH details, then connects, stops and retries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-relay-setup-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const bridge = new MobileBridge('ws://127.0.0.1:1', mac, disk, botFixture({ mac }).host);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const { RelaySetup } = await import('./relaySetup');
  const { HostError } = await import('./hostContract');
  const target = { host: 'ssh -p 2222 ubuntu@lab-vps\n公网中继域名 example.com', providerId: 'test', model: 'test/fixture', cliId: 'codex' } as const;
  const connection = { sshHost: 'lab-vps', sshUser: 'ubuntu', sshPort: 2222, relayHost: 'example.com' };
  const provider = { id: 'test', name: '测试供应商', models: [{ id: target.model, name: '测试模型' }] };
  let connections = 0;
  let deployment = 0;
  const relay = new RelaySetup(async () => ({ agents: [{ id: 'codex', name: '测试 CLI', exe: '/test' }], providers: [provider] }),
    async (chosenTarget, host, signal, log) => {
      expect(chosenTarget).toEqual(connection);
      expect(host).toBe('example.com');
      log('启动中继');
      deployment++;
      if (deployment === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      if (deployment === 2) throw new HostError('UNAVAILABLE', 'TLS 校验失败');
      return { relay: 'wss://example.com', latencyMs: 31 };
    }, 'http://127.0.0.1:3425', async chosenTarget => {
      connections++;
      if (chosenTarget.sshUser === undefined) throw new HostError('UNAVAILABLE', 'SSH 登录失败');
      expect(chosenTarget).toEqual(connection);
      return 'example.com';
    }, async (agent, model, gateway, details, connect) => {
      expect(agent.id).toBe(target.cliId);
      expect(model).toBe(target.model);
      expect(gateway).toBe('http://127.0.0.1:3425');
      expect(details).toBe(target.host);
      await expect(connect({ sshHost: 'other.example.com' })).rejects.toThrow('明确给出的 SSH 主机');
      await expect(connect({ sshHost: 'lab-vps' })).rejects.toThrow('SSH 登录失败');
      await connect(connection);
      await expect(connect(connection)).rejects.toThrow('已有连接');
    });
  const page = serveBindingPage(port, bridge, 'fixture-session', undefined, relay);
  const request = (path: string, data?: unknown) => fetch(`${origin}/api/relay-setup/${path}`, {
    method: data ? 'POST' : 'GET', headers: { 'X-Magpie-Bridge': 'fixture-session', 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  });
  async function waitFor(state: string, contains?: string) {
    for (let i = 0; i < 40; i++) {
      const { job } = await (await request('job')).json();
      if (job?.state === state && (!contains || job.logs.some((line: { text: string }) => line.text === contains))) return job;
      await Bun.sleep(15);
    }
    throw new Error(`Job never reached ${state}`);
  }
  try {
    expect((await fetch(`${origin}/api/relay-setup/job`)).status).toBe(403);
    expect(await (await request('catalog')).json()).toEqual({ clis: [{ id: 'codex', name: '测试 CLI' }], providers: [provider] });
    expect((await request('check', { host: '192.0.2.1' })).status).toBe(404);
    expect((await request('install', { ...target, host: ' ' })).status).toBe(400);

    expect((await request('install', { ...target, command: 'unsupported' })).status).toBe(400);
    expect((await request('install', { ...target, providerId: 'other' })).status).toBe(400);
    expect((await request('install', { ...target, model: 'test/hidden' })).status).toBe(400);
    expect((await request('install', { ...target, cliId: 'claude' })).status).toBe(403);
    expect(connections).toBe(0);
    expect((await request('install', target)).status).toBe(202);
    const running = await waitFor('running', '启动中继');
    expect((await request('install', target)).status).toBe(409);
    expect((await request('stop', { id: '00000000-0000-4000-8000-000000000001' })).status).toBe(404);
    expect(await (await request('stop', { id: running.id })).json()).toMatchObject({ job: { state: 'stopping' } });
    await waitFor('stopped');

    expect((await request('install', target)).status).toBe(202);
    await waitFor('failed', 'TLS 校验失败');
    expect((await request('install', target)).status).toBe(202);
    expect(await waitFor('succeeded')).toMatchObject({ relay: 'wss://example.com', latencyMs: 31 });
    expect(connections).toBe(6);
    const bundle = await fetch(`${origin}/magpie-mobile-relay.js`);
    expect(bundle.headers.get('content-disposition')).toContain('magpie-mobile-relay.js');
    expect(await bundle.text()).toContain('Magpie Mobile relay listening');
  } finally {
    relay.shutdown();
    await page.stop(true);
    bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop quota analysis reads through the page session and keeps the edition boundary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-page-quota-'));
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const bridge = new MobileBridge('ws://127.0.0.1:1', mac, disk, botFixture({ mac }).host);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const bucket = { calls: 1, errors: 0, inputTokens: 50, outputTokens: 5, cacheReadTokens: 20,
    costUsd: 0, costComplete: true, byModel: [], byAgent: [] };
  let quotaReads = 0;
  let usageReads = 0;
  let windowReads = 0;
  const at = new Date().toISOString();
  const quota = { providerId: 'openai', providerName: 'OpenAI', accountPin: 'opaque-account-pin',
    kind: 'account' as const, displayLabel: 'Work seat', accountHint: 'private@example.invalid', enabled: true,
    signInStatus: 'ok' as const, windows: [{ name: 'Weekly', resetsAt: at, usedPercent: 40 }],
    resets: { count: 1, byWindow: true, autoSpendExpiring: false,
      cards: [{ id: 'fixture-private-reset-id', window: 'week', expiresAt: at }] } };
  const page = serveBindingPage(port, bridge, 'fixture-quota-session', undefined, undefined, {
    async subscriptions() {
      quotaReads++;
      return { historyAvailable: false, groups: [] };
    },
    async usage() {
      usageReads++;
      return { today: bucket, '7d': { ...bucket, costComplete: false,
        dailyBars: [{ ...bucket, date: '2026-12-08' }] }, '30d': { ...bucket, dailyBars: [] } };
    },
    async accounts() { return { quotas: [quota], quotaHistorySupported: true }; },
    async windowUsage(params) {
      windowReads++;
      expect(params).toEqual({ accountPin: quota.accountPin, windowIndex: 0, windowName: 'Weekly' });
      return { scope: 'window', startsAt: at, endsAt: at, bucketMinutes: 30, partial: false, calls: 0,
        buckets: [], projects: [], recent: [] };
    },
  });
  const headers = { 'X-Magpie-Bridge': 'fixture-quota-session' };
  const endpoint = origin + '/api/quota-analysis/';
  try {
    expect(await (await fetch(origin)).text()).toContain('id="quota-analysis-nav"');
    expect((await fetch(origin + '/quotaAnalysis.js')).headers.get('content-type')).toContain('javascript');
    expect((await fetch(endpoint + 'usage')).status).toBe(403);
    expect((await fetch(endpoint + 'subscriptions', { headers: { ...headers, Origin: 'https://foreign.example' } })).status).toBe(404);
    expect((await fetch(endpoint + 'subscriptions', { headers, method: 'POST' })).status).toBe(404);
    expect(quotaReads).toBe(0);
    expect(usageReads).toBe(0);

    const subscriptions = await fetch(endpoint + 'subscriptions', { headers: { ...headers, Origin: 'null' } });
    expect(subscriptions.headers.get('Cache-Control')).toBe('no-store');
    expect(await subscriptions.json()).toMatchObject({ subscriptions: { historyAvailable: false, groups: [] } });
    expect(quotaReads).toBe(1);
    const usage = await fetch(endpoint + 'usage', { headers }).then(response => response.json());
    expect(usage).toMatchObject({ usage: { today: { costUsd: 0, costComplete: true },
      '7d': { costComplete: false, dailyBars: [{ date: '2026-12-08', costUsd: 0, costComplete: true }] } } });
    expect(usageReads).toBe(1);
    const account = await fetch(endpoint + 'accounts', { headers }).then(response => response.json());
    expect(account).toMatchObject({ quotas: [{ accountPin: quota.accountPin, displayLabel: 'Work seat' }], quotaHistorySupported: true });
    expect(account).toMatchObject({ quotas: [{ resets: { nearestExpiresAt: at, cards: [{ window: 'week', expiresAt: at }] } }] });
    expect(JSON.stringify(account)).not.toContain('fixture-private-reset-id');
    expect(JSON.stringify(account)).not.toContain('private@example.invalid');
    expect((await fetch(endpoint + 'window-usage?windowIndex=', { headers })).status).toBe(400);
    expect(windowReads).toBe(0);
    const detail = await fetch(endpoint + 'window-usage?accountPin=opaque-account-pin&windowIndex=0&windowName=Weekly', { headers });
    expect(await detail.json()).toMatchObject({ quotaUsage: { scope: 'window', calls: 0 } });
    expect(windowReads).toBe(1);
  } finally {
    await page.stop(true);
    bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
