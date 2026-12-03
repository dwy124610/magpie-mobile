import QRCode from 'qrcode';
import { equalSecret, randomSecret, transportId } from '@magpie-mobile/protocol';
import type { MobileBridge } from './bridge';

export function serveBindingPage(port: number, bridge: MobileBridge) {
  const origin = `http://127.0.0.1:${port}`;
  const localHost = `127.0.0.1:${port}`;
  const csrf = randomSecret();
  const asset = (name: string) => Bun.file(new URL(`../page/${name}`, import.meta.url));
  const headers = {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'self' ${origin}; style-src 'self' ${origin}; img-src data:; connect-src 'self' ${origin}; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* app: wails://localhost; base-uri 'none'; form-action 'none'`,
  };
  // Desktop WKWebView and the Magpie web proxy both give page JS an opaque origin.
  // CORS is allowed for API responses only; neither HTML (which contains the token) nor assets use it.
  const cors = { ...headers, 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' };
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers: cors });
  return Bun.serve({ hostname: '127.0.0.1', port, maxRequestBodySize: 2048, async fetch(request) {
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
    const suppliedOrigin = request.headers.get('origin');
    if (!url.pathname.startsWith('/api/') || (suppliedOrigin && suppliedOrigin !== 'null' && suppliedOrigin !== origin)) return new Response('Not found', { status: 404 });
    if (request.method === 'OPTIONS' && suppliedOrigin === 'null') return new Response(null, { status: 204, headers: {
      ...cors, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'X-Magpie-Bridge, Content-Type', 'Access-Control-Allow-Private-Network': 'true',
    } });
    if (!equalSecret(request.headers.get('x-magpie-bridge') ?? '', csrf)) return json({ error: '请从 Magpie 打开绑定页' }, 403);
    if (url.pathname === '/api/status' && request.method === 'GET') return json(bridge.status());
    if (url.pathname === '/api/pair/create' && request.method === 'POST') {
      try {
        const pair = await bridge.createPairing();
        return json({ ...pair, qr: await QRCode.toDataURL(pair.uri, { width: 240, margin: 3, errorCorrectionLevel: 'M' }) });
      } catch { return json({ error: '暂时无法生成配对二维码，请确认中继已连接' }, 503); }
    }
    if (url.pathname === '/api/device/unbind' && request.method === 'POST') {
      let body: { mobileId?: string };
      try { body = await request.json(); } catch { return json({ error: '设备无效' }, 400); }
      const id = transportId.safeParse(body?.mobileId);
      if (!id.success) return json({ error: '设备无效' }, 400);
      try { await bridge.unbind(id.data); return json({ ok: true }); }
      catch { return json({ error: '没有完成解绑，请刷新设备列表再试' }, 409); }
    }
    return json({ error: '页面不存在' }, 404);
  } });
}
