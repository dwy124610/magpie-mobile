import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { z } from 'zod';
import { count, equalSecret, id, isBotAction, modelTraceRunIdSchema, parseAction, randomSecret, transportId } from '@magpie-mobile/protocol';
import pluginPackage from '../package.json';
import { DESKTOP_OWNER } from './bot/desktopChat';
import type { MobileBridge } from './bridge';
import { HostError } from './hostContract';
import { quotaAnalysisResponse, quotaAnalysisScript } from './quotaAnalysis';
import type { QuotaAnalysisReaders } from './quotaAnalysis';
import { transportDraftSchema } from './transport';
import { relayBundle } from './relayDeploy';
import { relayInstallSchema, relayStopSchema, type RelaySetup } from './relaySetup';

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

const chatBodyLimit = 384 * 1024;
const desktopActions = z.strictObject({
  method: z.enum(['bot.chat', 'bot.attachment', 'bot.runQuickAction', 'bot.confirmAction', 'bot.markRead']),
  params: z.unknown(), requestId: transportId.optional(),
});

class BodyTooLarge extends Error {}

async function readJson(request: Request, limit = 2048): Promise<unknown> {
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

export function serveBindingPage(port: number, bridge: MobileBridge, sessionSecret?: string, appDownload?: AppDownloadConfig, relaySetup?: RelaySetup, quotaAnalysis?: QuotaAnalysisReaders) {
  const origin = `http://127.0.0.1:${port}`;
  const localHost = `127.0.0.1:${port}`;
  const csrf = sessionSecret || randomSecret();
  const asset = (name: string) => Bun.file(new URL(`../page/${name}`, import.meta.url));
  let botAvatarData: Promise<string> | undefined;
  const getBotAvatarData = () => botAvatarData ??= (async () => {
    const packaged = asset('bot-avatar.png');
    const file = await packaged.exists() ? packaged : Bun.file(new URL('../../../apps/mobile/assets/bot-avatar.png', import.meta.url));
    return 'data:image/png;base64,' + Buffer.from(await file.arrayBuffer()).toString('base64');
  })();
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
  let chatScript: Promise<Blob> | undefined;
  const getChatScript = () => chatScript ??= (async () => {
    const packaged = asset('chat.js');
    if (await packaged.exists()) return packaged;
    const result = await Bun.build({
      entrypoints: [fileURLToPath(new URL('../page/chat.ts', import.meta.url))], target: 'browser', format: 'iife',
    });
    if (!result.success || !result.outputs[0]) throw new Error('Could not build the chat page script');
    return result.outputs[0];
  })();
  const headers = {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'self' ${origin}; style-src 'self' ${origin}; img-src data: blob:; connect-src 'self' ${origin}; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* app: wails://localhost http://wails.localhost; base-uri 'none'; form-action 'none'`,
  };
  // Desktop WKWebView and the Magpie web proxy both give page JS an opaque origin.
  // CORS is allowed for API responses only; neither HTML (which contains the token) nor assets use it.
  const cors = { ...headers, 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' };
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers: cors });
  const failed = (error: unknown, message = '没有完成管家操作，请稍后重试') => {
    if (error instanceof BodyTooLarge) return json({ error: '提交的数据过大', code: 'BAD_REQUEST' }, 413);
    const code = error instanceof HostError ? error.code : 'HOST_ERROR';
    return json({ error: error instanceof HostError ? error.message : message, code },
      code === 'BAD_REQUEST' ? 400 : code === 'FORBIDDEN' ? 403 : code === 'NOT_FOUND' ? 404 : code === 'CONFLICT' ? 409 : 503);
  };
  return Bun.serve({ hostname: '127.0.0.1', port, maxRequestBodySize: chatBodyLimit, async fetch(request) {
    const hostname = request.headers.get('host');
    if (hostname !== localHost) return new Response('Forbidden', { status: 403 });
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') {
      const theme = url.searchParams.get('theme');
      const html = (await asset('page.html').text()).replace('{{CSRF}}', csrf)
        .replace('{{THEME}}', theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'auto')
        .replace('{{BOT_AVATAR}}', await getBotAvatarData());
      return new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (request.method === 'GET' && (url.pathname === '/page.css' || url.pathname === '/page.js')) {
      return new Response(asset(url.pathname.slice(1)), { headers });
    }
    if (request.method === 'GET' && url.pathname === '/chat.js') {
      try { return new Response(await getChatScript(), { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' } }); }
      catch { chatScript = undefined; return new Response('Unable to open chat', { status: 503, headers }); }
    }
    if (request.method === 'GET' && url.pathname === '/magpie-mobile-relay.js') {
      try {
        return new Response(await relayBundle(), { headers: { ...headers, 'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="magpie-mobile-relay.js"' } });
      } catch {
        return new Response('中继文件暂时不可下载', { status: 503, headers });
      }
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
    if (url.pathname === '/api/bot/chat' && request.method === 'POST') {
      let raw: unknown;
      try { raw = await readJson(request, chatBodyLimit); }
      catch (error) { return error instanceof BodyTooLarge ? failed(error) : json({ error: '聊天请求格式不正确', code: 'BAD_REQUEST' }, 400); }
      const parsed = desktopActions.safeParse(raw);
      if (!parsed.success) return json({ error: '聊天请求无效', code: 'BAD_REQUEST' }, 400);
      const action = parseAction(parsed.data.method, parsed.data.params);
      if (!action || !isBotAction(action)) return json({ error: '聊天参数无效', code: 'BAD_REQUEST' }, 400);
      if (action.method === 'bot.chat' && (action.params.kind === 'send' || action.params.kind === 'regenerate') && !parsed.data.requestId) {
        return json({ error: '聊天请求缺少发送标识', code: 'BAD_REQUEST' }, 400);
      }
      try { return json(await bridge.requestBot(action, parsed.data.requestId, DESKTOP_OWNER)); }
      catch (error) { return failed(error); }
    }
    if (url.pathname === '/api/bot/chat/events' && request.method === 'GET') {
      const after = count.safeParse(Number(url.searchParams.get('after') ?? '0'));
      if (!after.success) return json({ error: '聊天事件游标无效', code: 'BAD_REQUEST' }, 400);
      try { return json(bridge.desktopChatUpdates(url.searchParams.get('epoch'), after.data)); }
      catch (error) { return failed(error); }
    }
    if (url.pathname === '/api/bot/inspection-report-link' && request.method === 'GET') {
      const runId = modelTraceRunIdSchema.safeParse(url.searchParams.get('runId'));
      if (!runId.success) return json({ error: '巡检批次无效', code: 'BAD_REQUEST' }, 400);
      try { return json({ url: await bridge.inspectionReportLink(runId.data) }); }
      catch (error) { return failed(error); }
    }
    if (url.pathname === '/api/bot/chat/quota' && request.method === 'GET') {
      const accountPin = id.safeParse(url.searchParams.get('accountPin'));
      if (!accountPin.success) return json({ error: '额度账号无效', code: 'BAD_REQUEST' }, 400);
      try { return json(await bridge.botQuotaDetail(accountPin.data)); }
      catch (error) { return failed(error); }
    }
    const botMethod = url.pathname === '/api/bot/state' && request.method === 'GET' ? 'bot.getState'
      : url.pathname === '/api/bot/config' && request.method === 'POST' ? 'bot.configure'
      : url.pathname === '/api/bot/self-test' && request.method === 'POST' ? 'bot.selfTest' : undefined;
    if (botMethod) {
      let raw: unknown = {};
      try { if (request.method === 'POST') raw = await readJson(request); }
      catch (error) { return error instanceof BodyTooLarge ? failed(error) : json({ error: '管家设置格式不正确' }, 400); }
      const action = parseAction(botMethod, raw);
      if (!action || !isBotAction(action)) return json({ error: '请检查模型或提醒设置' }, 400);
      try {
        const result = await bridge.requestBot(action);
        if (result.botState) {
          const { messages, ...state } = result.botState;
          return json({ ...state, messages: messages.filter(message => message.role === 'system_alert') });
        }
        return json(result.botSelfTest);
      } catch (error) { return failed(error); }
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
    if (url.pathname.startsWith('/api/relay-setup/') && relaySetup) {
      try {
        if (request.method === 'GET' && url.pathname === '/api/relay-setup/catalog') return json(await relaySetup.choices());
        if (request.method === 'GET' && url.pathname === '/api/relay-setup/job') return json({ job: relaySetup.status() ?? null });
        if (request.method === 'POST') {
          const action = url.pathname.slice('/api/relay-setup/'.length);
          let body: unknown;
          try { body = await readJson(request); }
          catch (error) { return error instanceof BodyTooLarge ? failed(error) : json({ error: '安装请求格式不正确', code: 'BAD_REQUEST' }, 400); }
          if (action === 'install') {
            const parsed = relayInstallSchema.safeParse(body);
            if (parsed.success) return json({ job: await relaySetup.start(parsed.data) }, 202);
          } else if (action === 'stop') {
            const parsed = relayStopSchema.safeParse(body);
            if (parsed.success) return json({ job: relaySetup.stop(parsed.data.id) });
          } else return new Response('Not found', { status: 404 });
          return json({ error: '请检查服务器地址和 Agent 选项', code: 'BAD_REQUEST' }, 400);
        }
      } catch (error) { return failed(error, '自建中继操作未完成，请稍后重试'); }
    }
    if (request.method === 'POST' && ['/api/transport', '/api/transport/probe'].includes(url.pathname)) {
      let body: unknown;
      try { body = await readJson(request); }
      catch (error) { return error instanceof BodyTooLarge ? failed(error) : json({ error: '连接设置格式不正确' }, 400); }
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
      catch (error) { return error instanceof BodyTooLarge ? failed(error) : json({ error: '设备无效' }, 400); }
      const id = transportId.safeParse(body?.mobileId);
      if (!id.success) return json({ error: '设备无效' }, 400);
      try { await bridge.unbind(id.data); return json({ ok: true }); }
      catch { return json({ error: '没有完成解绑，请刷新设备列表再试' }, 409); }
    }
    return json({ error: '页面不存在' }, 404);
  } });
}
