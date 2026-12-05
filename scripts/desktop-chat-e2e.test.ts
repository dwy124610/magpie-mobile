import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOT_ATTACHMENT_CHUNK, downloadBotAttachment, randomId, uploadBotAttachment } from '@magpie-mobile/protocol';
import type { BotAttachmentCall, BotChatRequest, BotChatResult, RpcResult } from '@magpie-mobile/protocol';
import { Companion } from '../apps/mobile/src/companion';
import { DESKTOP_CHAT_ID } from '../packages/plugin/src/bot/desktopChat';
import { harnessPaths } from '../packages/plugin/src/bot/harness';
import { prepareAttachment } from '../packages/plugin/src/bot/prepareAttachment';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { serveBindingPage } from '../packages/plugin/src/page';
import { startRelay } from '../packages/relay/src/server';
import { botFixture, FIXTURE_PRIMARY, fixtureMac } from './bot-fixture';

async function until<T>(read: () => T | Promise<T>, check: (value: T) => boolean, message: string): Promise<T> {
  const until = Date.now() + 8500;
  do {
    const value = await read();
    if (check(value)) return value;
    await Bun.sleep(40);
  } while (Date.now() < until);
  throw new Error(message);
}

test.skipIf(!existsSync(harnessPaths().jar))('local desktop and paired phone share history, search cursors, and verified originals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-chat-e2e-'));
  const relay = startRelay({ port: 0 });
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const fixture = botFixture({ mac });
  const attachmentPayloads: Array<{ content: unknown; tools: string[] }> = [];
  fixture.host.bot.complete = async (_target, payload, _timeout, stream) => {
    const body = payload as { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
    const content = body.messages.filter(item => item.role === 'user').at(-1)?.content;
    attachmentPayloads.push({ content, tools: (body.tools ?? []).map(tool => tool.function.name) });
    stream?.chunk({ choices: [{ delta: { reasoning_content: '先读取文件内容。' } }] });
    await Bun.sleep(100);
    stream?.chunk({ choices: [{ delta: { content: '文件内容已读到。' }, finish_reason: 'stop' }] });
  };
  const bridge = new MobileBridge('ws://127.0.0.1:' + relay.port, mac, disk, fixture.host);
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  const page = serveBindingPage(port, bridge);
  const base = 'http://127.0.0.1:' + page.port;
  const local = new Map<string, string>();
  const phone = new Companion({ get: async key => local.get(key) ?? null,
    set: async (key, value) => { local.set(key, value); }, remove: async key => { local.delete(key); } });
  try {
    bridge.start();
    await until(() => bridge.status().connected, Boolean, 'relay unavailable');
    const html = await (await fetch(base)).text();
    expect(html).toContain('与管家聊');
    const token = /name="bridge-session" content="([^"]+)"/.exec(html)?.[1];
    expect(token).toBeTruthy();
    const headers = { 'X-Magpie-Bridge': token!, 'Content-Type': 'application/json' };
    const get = (path: string) => fetch(base + '/api/bot/' + path, { headers });
    const post = (path: string, payload: object) => fetch(base + '/api/bot/' + path, { method: 'POST', headers, body: JSON.stringify(payload) });
    const invoke = async (method: string, params: object, requestId = randomId()) => {
      const reply = await post('chat', { method, params, requestId });
      if (!reply.ok) throw new Error((await reply.json() as { error: string }).error);
      return await reply.json() as RpcResult;
    };
    const desktop = async (params: BotChatRequest, requestId?: string) => (await invoke('bot.chat', params, requestId)).botChat!;
    const app = async (params: BotChatRequest, requestId?: string) => (await phone.run('bot.chat', params, requestId)).botChat!;
    const upload: BotAttachmentCall = async request => (await invoke('bot.attachment', request)).botAttachment!;
    const download: BotAttachmentCall = async request => (await phone.run('bot.attachment', request)).botAttachment!;
    expect((await fetch(base + '/api/bot/chat/events')).status).toBe(403);
    expect((await fetch(base + '/api/bot/chat/events', { headers: { ...headers, Origin: 'https://unrelated.invalid' } })).status).toBe(404);
    expect((await post('chat', { method: 'bot.configure', params: {} })).status).toBe(400);
    expect((await post('config', { junk: 'a'.repeat(2500) })).status).toBe(413);
    expect((await fetch(base + '/chat.js')).status).toBe(200);
    expect(html).not.toContain('新建会话');
    expect(await desktop({ kind: 'open', chatId: DESKTOP_CHAT_ID })).toMatchObject({ kind: 'open', items: [] });
    expect((await post('config', { primaryModel: FIXTURE_PRIMARY, primaryAccountPin: 'seat-a' })).ok).toBe(true);

    await phone.load();
    await phone.bind((await bridge.createPairing()).uri, '隔离手机');
    await until(() => phone.store.getState().status, value => value === 'online', 'phone did not connect');
    await app({ kind: 'list' });
    expect(await app({ kind: 'capabilities' })).toEqual({ kind: 'capabilities', search: true, attachments: true });

    const started = await desktop({ kind: 'send', preset: 'config', text: '跨端关键字 第一条' });
    if (started.kind !== 'sent') throw new Error('expected a send receipt');
    const { chatId } = started;
    for (let i = 0; i < 22; i += 1) {
      await app({ kind: 'send', chatId, preset: 'config', text: '跨端关键字 ' + i });
    }
    const recent = await desktop({ kind: 'open', chatId });
    if (recent.kind !== 'open') throw new Error('expected history');
    expect(recent.items.some(item => item.message.text === '跨端关键字 第一条')).toBe(false);
    const results = await app({ kind: 'search', query: '跨端关键字' });
    if (results.kind !== 'search') throw new Error('expected search');
    expect(results.hits).toHaveLength(20);
    expect(results.cursor).toBeDefined();
    const old = await desktop({ kind: 'search', query: '跨端关键字', cursor: results.cursor });
    if (old.kind !== 'search') throw new Error('expected second search page');
    const hit = old.hits.find(item => item.after.includes('第一条') && item.messageId);
    expect(hit).toBeDefined();
    const located = await app({ kind: 'open', chatId, anchorMessageId: hit!.messageId });
    expect(located.kind === 'open' && located.items.some(item => item.message.id === hit!.messageId)).toBe(true);

    const fileId = randomId();
    const file = { name: 'Usage跨端.csv', bytes: Buffer.from('quota_marker,65\n' + ' '.repeat(BOT_ATTACHMENT_CHUNK)) };
    const cursor = await (await get('chat/events')).json() as { epoch: string; head: number };
    await upload({ kind: 'begin', id: fileId, name: file.name, size: file.bytes.length });
    const part = { kind: 'chunk' as const, id: fileId, offset: 0, data: file.bytes.subarray(0, BOT_ATTACHMENT_CHUNK).toString('base64url') };
    await upload(part);
    expect(await upload(part)).toMatchObject({ kind: 'upload', offset: BOT_ATTACHMENT_CHUNK });
    const original = await uploadBotAttachment(upload, fileId, {
      name: file.name, size: file.bytes.length, read: async (offset, size) => file.bytes.subarray(offset, offset + size),
    }, () => {});
    await expect(download({ kind: 'read', chatId, messageId: randomId(), id: fileId, offset: 0 })).rejects.toThrow();

    const requestId = randomId();
    const params = { kind: 'send' as const, chatId, text: '', attachmentIds: [fileId] };
    expect(await desktop(params, requestId)).toEqual(await desktop(params, requestId));
    const done = await until(() => app({ kind: 'open', chatId, includeAttachments: true }),
      value => value.kind === 'open' && value.items.at(-1)?.run?.state === 'done' && value.items.at(-1)?.message.id === requestId,
      'attachment turn did not settle on phone');
    if (done.kind !== 'open') throw new Error('expected attachment turn');
    const owner = done.items.find(item => item.attachments?.[0]?.id === fileId)!.message.id;
    expect(attachmentPayloads[0]?.content).toContain('quota_marker,65');
    expect(attachmentPayloads[0]?.tools).not.toContain('apply_change');
    expect(await downloadBotAttachment(download, chatId, owner, original, () => {})).toEqual(new Uint8Array(file.bytes));
    const legacy = await app({ kind: 'open', chatId });
    expect(legacy.kind === 'open' && legacy.items.some(item => 'attachments' in item)).toBe(false);
    expect(await desktop({ kind: 'search', query: 'usage跨端.csv' })).toMatchObject({
      kind: 'search', hits: [expect.objectContaining({ messageId: owner, field: 'attachment', match: file.name })],
    });
    const events = await (await get('chat/events?epoch=' + cursor.epoch + '&after=' + cursor.head)).json();
    expect(events).toMatchObject({ reset: false, events: expect.arrayContaining([expect.objectContaining({ kind: 'text', chatId })]) });

    const pngId = randomId();
    const png = new Uint8Array(await Bun.file(new URL('../apps/mobile/assets/bot-avatar.png', import.meta.url)).arrayBuffer());
    await uploadBotAttachment(download, pngId, { name: 'fixture.png', size: png.length,
      read: async (offset, length) => png.subarray(offset, offset + length) }, () => {});
    const image = await app({ kind: 'send', text: '识别图片', attachmentIds: [pngId] });
    if (image.kind !== 'sent') throw new Error('expected image receipt');
    const settledImage = await until(() => desktop({ kind: 'open', chatId: image.chatId }),
      result => result.kind === 'open' && ['done', 'failed'].includes(result.items.at(-1)?.run?.state ?? ''), 'image turn did not settle on desktop');
    if (settledImage.kind !== 'open') throw new Error('expected image turn');
    expect(settledImage.items.at(-1)).toMatchObject({ run: { state: 'done' }, message: { text: '文件内容已读到。' } });
    const imageBody = attachmentPayloads.at(-1)?.content;
    expect(imageBody).toBeArray();
    expect(imageBody).toContainEqual(expect.objectContaining({
      type: 'image_url', image_url: { url: expect.stringContaining('data:image/jpeg;base64,') },
    }));
    const timeline = await desktop({ kind: 'open', chatId: DESKTOP_CHAT_ID, includeAttachments: true });
    if (timeline.kind !== 'open') throw new Error('expected desktop timeline');
    const imageMessage = timeline.items.find(item => item.attachments?.[0]?.id === pngId);
    expect(imageMessage).toBeDefined();
    expect(timeline.items.some(item => item.message.id === requestId)).toBe(true);
    expect(await downloadBotAttachment(upload, DESKTOP_CHAT_ID, imageMessage!.message.id, imageMessage!.attachments![0]!, () => {})).toEqual(png);
    const unifiedAnchor = await desktop({ kind: 'open', chatId: DESKTOP_CHAT_ID, anchorMessageId: hit!.messageId });
    expect(unifiedAnchor.kind === 'open' && unifiedAnchor.items.some(item => item.message.id === hit!.messageId)).toBe(true);
    for (const text of ['接着看配置', '接着查额度']) {
      expect(await desktop({ kind: 'send', chatId: DESKTOP_CHAT_ID, preset: 'config', text })).toMatchObject({ kind: 'sent', chatId: DESKTOP_CHAT_ID });
    }
    expect(await app({ kind: 'open', chatId: DESKTOP_CHAT_ID })).toMatchObject({ items: [
      expect.objectContaining({ message: expect.objectContaining({ text: '接着看配置' }) }), expect.anything(),
      expect.objectContaining({ message: expect.objectContaining({ text: '接着查额度' }) }), expect.anything(),
    ] });
    expect((await post('config', { enabled: true })).ok).toBe(true);
    await phone.run('state.getNow', {});
    const inspection = await until(() => desktop({ kind: 'open', chatId: DESKTOP_CHAT_ID }),
      result => result.kind === 'open' && result.items.some(item => item.message.role === 'system_alert'), 'inspection did not appear');
    if (inspection.kind !== 'open') throw new Error('expected desktop timeline');
    expect(inspection.items.find(item => item.message.role === 'system_alert')?.message.card?.cardType).toBe('alert');
    expect(await desktop({ kind: 'search', query: '登录已过期' })).toMatchObject({ hits: [expect.objectContaining({ field: 'message' })] });

    const regeneration = await app({ kind: 'regenerate', chatId, messageId: requestId });
    if (regeneration.kind !== 'sent') throw new Error('expected regeneration receipt');
    await until<BotChatResult>(() => desktop({ kind: 'open', chatId }),
      result => result.kind === 'open' && result.items.at(-1)?.message.id === regeneration.messageId && result.items.at(-1)?.run?.state === 'done',
      'regenerated attachment turn did not settle');
    expect(attachmentPayloads.at(-1)?.content).toContain('quota_marker,65');
    await desktop({ kind: 'rename', chatId, title: '双端名称一致' });
    expect(await app({ kind: 'list' })).toMatchObject({ kind: 'list', chats: expect.arrayContaining([expect.objectContaining({ id: chatId, title: '双端名称一致' })]) });
    await desktop({ kind: 'delete', chatId });
    await expect(download({ kind: 'read', chatId, messageId: owner, id: fileId, offset: 0 })).rejects.toThrow();
    expect(existsSync(join(dir, 'mobile-bot-attachments', fileId + '.original'))).toBe(false);
  } finally {
    phone.dispose();
    bridge.stop();
    await page.stop(true);
    await relay.stop(true);
    rmSync(dir, { force: true, recursive: true });
  }
}, 35_000);

test.skipIf(!existsSync(harnessPaths().jar))('extracts PDF and DOCX body text and rejects damaged documents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-doc-e2e-'));
  try {
    const marker = 'Attachment body 482716';
    const text = 'BT /F1 18 Tf 36 740 Td (' + marker + ') Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    for (const [i, object] of objects.entries()) {
      offsets.push(pdf.length);
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    const xref = pdf.length;
    pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    const pdfPath = join(dir, 'sample.pdf');
    writeFileSync(pdfPath, pdf);
    expect(await prepareAttachment(pdfPath, 'pdf')).toContain(marker);

    mkdirSync(join(dir, 'word'));
    writeFileSync(join(dir, '[Content_Types].xml'), '<Types />');
    writeFileSync(join(dir, 'word', 'document.xml'), '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body><w:p><w:r><w:t>' + marker + '</w:t></w:r></w:p></w:body></w:document>');
    const docxPath = join(dir, 'sample.docx');
    expect(Bun.spawnSync(['zip', '-q', docxPath, '[Content_Types].xml', 'word/document.xml'], { cwd: dir }).exitCode).toBe(0);
    expect(await prepareAttachment(docxPath, 'docx')).toBe(marker);

    writeFileSync(pdfPath, 'damaged file');
    await expect(prepareAttachment(pdfPath, 'pdf')).rejects.toThrow('无法读取附件');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
