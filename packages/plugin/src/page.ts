import QRCode from 'qrcode';
import { z } from 'zod';
import { equalSecret, randomSecret, transportId } from '@magpie-mobile/protocol';
import pluginPackage from '../package.json';
import type { MobileBridge } from './bridge';
import { HostError } from './hostContract';
import { quotaAnalysisResponse, quotaAnalysisScript } from './quotaAnalysis';
import type { QuotaAnalysisReaders } from './quotaAnalysis';
import { transportDraftSchema } from './transport';

export interface AppDownloadConfig {
  apkUrl?: string;
  appVersion?: string;
  iosPublicUrl?: string;
  tfContact?: string;
}

const TESTFLIGHT_APP_URL = 'https://apps.apple.com/app/testflight/id899247664';
const DEFAULT_ANDROID_APK_URL = 'https://magpie.dwy520ryj.xin/downloads/magpie-mobile.apk';
const DEFAULT_TF_CONTACT = '联系发布者提供你的 Apple ID 邮箱，加入 Core Testers 测试组';
const DEFAULT_TF_REQUEST_TEMPLATE = '你好，我想申请 Magpie Mobile iOS TestFlight 邀请，我的 Apple ID 邮箱是：';

function parseSafeHttpsUrl(raw?: string): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function extractFilename(url: URL): string | null {
  const segment = url.pathname.split('/').filter(Boolean).at(-1);
  if (!segment) return null;
  try {
    const decoded = decodeURIComponent(segment).trim();
    return decoded || null;
  } catch {
    return segment.trim() || null;
  }
}

const bodyLimit = 2048;
const pairingScope = z.strictObject({ shareUsage: z.literal(true) });

class BodyTooLarge extends Error {}

async function readJson(request: Request, limit = bodyLimit): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > limit) throw new BodyTooLarge();
  if (!request.body) throw new Error('Expected a JSON body');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limit) throw new BodyTooLarge();
      text += decoder.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => {}); }
}

export function serveBindingPage(port: number, bridge: MobileBridge, sessionSecret?: string, appDownload?: AppDownloadConfig, quotaAnalysis?: QuotaAnalysisReaders) {
  const origin = `http://127.0.0.1:${port}`;
  const localHost = `127.0.0.1:${port}`;
  const csrf = sessionSecret || randomSecret();
  const asset = (name: string) => Bun.file(new URL(`../page/${name}`, import.meta.url));
  const qrCache = new Map<string, Promise<string>>();
  const qrDataUrl = (target: string) => {
    let cached = qrCache.get(target);
    if (!cached) {
      cached = QRCode.toDataURL(target, { width: 200, margin: 2, errorCorrectionLevel: 'M' });
      qrCache.set(target, cached);
      void cached.catch(() => { qrCache.delete(target); });
    }
    return cached;
  };
  const headers = {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'self' ${origin}; style-src 'self' ${origin}; img-src data: blob:; connect-src 'self' ${origin}; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* app: wails://localhost http://wails.localhost; base-uri 'none'; form-action 'none'`,
  };
  // Desktop WKWebView and the Magpie web proxy both give page JS an opaque origin.
  // CORS is allowed for API responses only; neither HTML (which contains the token) nor assets use it.
  const cors = { ...headers, 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' };
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers: cors });
  return Bun.serve({ hostname: '127.0.0.1', port, maxRequestBodySize: bodyLimit, async fetch(request) {
    const hostname = request.headers.get('host');
    if (hostname !== localHost) return new Response('Forbidden', { status: 403 });
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') {
      const theme = url.searchParams.get('theme');
      const html = (await asset('page.html').text()).replace('{{CSRF}}', csrf)
        .replace('{{THEME}}', theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'auto');
      return new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (request.method === 'GET' && (url.pathname === '/page.css' || url.pathname === '/page.js')) {
      return new Response(asset(url.pathname.slice(1)), { headers });
    }
    if (request.method === 'GET' && url.pathname === '/quotaAnalysis.js') {
      return new Response(await quotaAnalysisScript(), { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' } });
    }
    const suppliedOrigin = request.headers.get('origin');
    if (!url.pathname.startsWith('/api/') || (suppliedOrigin && suppliedOrigin !== 'null' && suppliedOrigin !== origin)) return new Response('Not found', { status: 404 });
    if (request.method === 'OPTIONS' && suppliedOrigin === 'null') return new Response(null, { status: 204, headers: {
      ...cors, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'X-Magpie-Bridge, Content-Type', 'Access-Control-Allow-Private-Network': 'true',
    } });
    if (!equalSecret(request.headers.get('x-magpie-bridge') ?? '', csrf)) {
      return json({ error: '绑定页会话已失效，请重新打开绑定页', code: 'SESSION_EXPIRED' }, 403);
    }
    if (request.method === 'GET' && quotaAnalysis && url.pathname.startsWith('/api/quota-analysis/')) {
      return quotaAnalysisResponse(url, quotaAnalysis, json);
    }
    if (url.pathname === '/api/status' && request.method === 'GET') return json(bridge.status());
    if (url.pathname === '/api/app-download' && request.method === 'GET') {
      try {
        const version = (appDownload?.appVersion ?? process.env.MAGPIE_MOBILE_APP_VERSION)?.trim() || pluginPackage.version || '1.2.0';
        const configuredApkUrl = appDownload?.apkUrl ?? process.env.MAGPIE_MOBILE_APK_URL;
        const apkUrl = parseSafeHttpsUrl(configuredApkUrl ?? DEFAULT_ANDROID_APK_URL);
        const iosPublicUrl = parseSafeHttpsUrl(appDownload?.iosPublicUrl ?? process.env.MAGPIE_MOBILE_IOS_PUBLIC_URL);
        const contactHint = (appDownload?.tfContact ?? process.env.MAGPIE_MOBILE_TF_CONTACT)?.trim() || DEFAULT_TF_CONTACT;
        const [androidQr, iosQr] = await Promise.all([
          apkUrl ? qrDataUrl(apkUrl.href) : Promise.resolve(null),
          qrDataUrl(iosPublicUrl ? iosPublicUrl.href : TESTFLIGHT_APP_URL),
        ]);
        return json({
          version,
          android: {
            available: Boolean(apkUrl),
            ...(configuredApkUrl === undefined ? { latest: true } : {}),
            url: apkUrl ? apkUrl.href : null,
            qr: androidQr,
            filename: apkUrl ? extractFilename(apkUrl) : null,
          },
          ios: {
            mode: iosPublicUrl ? 'public_link' : 'testflight_invite',
            testflightAppUrl: TESTFLIGHT_APP_URL,
            publicUrl: iosPublicUrl ? iosPublicUrl.href : null,
            qr: iosQr,
            contactHint,
            requestTemplate: DEFAULT_TF_REQUEST_TEMPLATE,
          },
        });
      } catch {
        return json({ error: '暂时无法生成移动端下载信息，请稍后重试' }, 503);
      }
    }
    if (request.method === 'POST' && ['/api/transport', '/api/transport/probe'].includes(url.pathname)) {
      let body: unknown;
      try { body = await readJson(request); }
      catch (error) { return json({ error: '连接设置格式不正确' }, error instanceof BodyTooLarge ? 413 : 400); }
      const parsed = transportDraftSchema.safeParse(body);
      if (!parsed.success) return json({ error: '请检查地址、端口或 KEY 格式' }, 400);
      try {
        if (url.pathname === '/api/transport/probe') return json(await bridge.probeTransport(parsed.data.vpsUrl ?? ''));
        const result = await bridge.configureTransport(parsed.data);
        return 'confirm' in result ? json(result, 409) : json(result);
      } catch (error) {
        return error instanceof HostError
          ? json({ error: error.message }, error.code === 'CONFLICT' ? 409 : error.code === 'UNAVAILABLE' ? 503 : 400)
          : json({ error: '没有完成保存，请检查本机连接设置后重试' }, 503);
      }
    }
    if (url.pathname === '/api/pair/create' && request.method === 'POST') {
      let scope: unknown;
      try { scope = await readJson(request); }
      catch (error) { return json({ error: '配对请求无效' }, error instanceof BodyTooLarge ? 413 : 400); }
      if (!pairingScope.safeParse(scope).success) return json({ error: '请先确认向该设备共享用量汇总' }, 400);
      try {
        const pair = await bridge.createPairing();
        return json({ ...pair, qr: await QRCode.toDataURL(pair.uri, { width: 240, margin: 3, errorCorrectionLevel: 'M' }) });
      } catch { return json({ error: '暂时无法生成配对二维码，请确认中继已连接' }, 503); }
    }
    if (url.pathname === '/api/device/subscriptions' && request.method === 'POST') {
      let body: unknown;
      try { body = await readJson(request); }
      catch (error) { return json({ error: '授权设置不正确' }, error instanceof BodyTooLarge ? 413 : 400); }
      const input = z.strictObject({ mobileId: transportId, shared: z.boolean(), notifications: z.boolean() }).safeParse(body);
      if (!input.success) return json({ error: '授权设置不正确' }, 400);
      try {
        return json(await bridge.setSubscriptionAccess(input.data.mobileId, input.data.shared, input.data.notifications));
      } catch (error) {
        return json({ error: error instanceof HostError ? error.message : '授权保存失败，请重试' }, 409);
      }
    }
    if (url.pathname === '/api/device/unbind' && request.method === 'POST') {
      let body: { mobileId?: string };
      try { body = await readJson(request) as typeof body; }
      catch (error) { return json({ error: '设备无效' }, error instanceof BodyTooLarge ? 413 : 400); }
      const id = transportId.safeParse(body?.mobileId);
      if (!id.success) return json({ error: '设备无效' }, 400);
      try { await bridge.unbind(id.data); return json({ ok: true }); }
      catch { return json({ error: '没有完成解绑，请刷新设备列表再试' }, 409); }
    }
    return json({ error: '页面不存在' }, 404);
  } });
}
