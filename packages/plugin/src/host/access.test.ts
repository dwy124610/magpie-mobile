import { expect, test } from 'bun:test';

test('loopback requests bypass the inherited proxy', async () => {
  let proxyCalls = 0;
  const proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    proxyCalls++;
    return new Response(null, { status: 502 });
  } });
  const target = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    return Response.json({ local: true });
  } });
  try {
    // Bun reads its proxy environment on process startup.
    const child = Bun.spawn([process.execPath, '-e', `
      import { requestJSON } from ${JSON.stringify(new URL('./access.ts', import.meta.url).href)};
      const response = await requestJSON({ gatewayUrl: ${JSON.stringify(target.url.origin)} }, '/test');
      if (!response.local) process.exit(1);
    `], { env: { HTTP_PROXY: proxy.url.href }, stdout: 'ignore', stderr: 'ignore', timeout: 3_000 });
    expect(await child.exited).toBe(0);
    expect(proxyCalls).toBe(0);
  } finally {
    await Promise.all([target.stop(true), proxy.stop(true)]);
  }
});
