import { BOT_ATTACHMENT_COUNT_LIMIT, BOT_ATTACHMENT_FILE_LIMIT, BOT_ATTACHMENT_TOTAL_LIMIT, botAttachmentFormat, botAttachmentMime } from '../../protocol/src/botAttachment';
import type { BotAttachment, BotAttachmentRequest } from '../../protocol/src/botAttachment';
import { downloadBotAttachment, uploadBotAttachment } from '../../protocol/src/botAttachmentTransfer';
import { botReadOrder } from '../../protocol/src/bot';
import type { BotPreset, BotQuickAction, BotState } from '../../protocol/src/bot';
import type { BotChatEvent, BotChatItem, BotChatRequest, BotChatResult, BotChatSummary } from '../../protocol/src/botChat';
import type { ActionParams, BotMethod, RpcResult } from '../../protocol/src/rpc';
import type { z } from 'zod';
import type { quotaSchema } from '../../protocol/src/state';
import { button, dateLabel, facts, messageCards, messageView, node } from './chatViews';

declare function api(path: string, data?: object, options?: { recover: boolean }): Promise<unknown>;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById('chat-' + id) as T;
const panel = byId('panel');
const scroll = byId('scroll');
const messages = byId('messages');
const queryInput = byId<HTMLInputElement>('search');
const input = byId<HTMLTextAreaElement>('input');
const picker = byId<HTMLInputElement>('file-input');
const composer = byId<HTMLFormElement>('form');
const dialog = byId<HTMLDialogElement>('dialog');
const dialogForm = byId<HTMLFormElement>('dialog-form');
const dialogContent = byId('dialog-content');
const dialogSubmit = byId<HTMLButtonElement>('dialog-submit');
const readButton = <T extends HTMLButtonElement = HTMLButtonElement>(id: string) => byId<T>(id);
const errorText = (error: unknown) => error instanceof Error ? error.message : '本机管家暂时不可用，请重试。';
const notFound = (error: unknown) => (error as { code?: string })?.code === 'NOT_FOUND';
const idForRequest = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, '0')).join('');

type SearchResult = Extract<BotChatResult, { kind: 'search' }>;
type FileDraft = { id: string; file: File };
type Draft = { text: string; files: FileDraft[]; attempt?: { key: string; id: string } };
type Poll = { epoch: string; head: number; reset: boolean; events: BotChatEvent[]; alertRevision: number };
let chatId: string | undefined;
let anchorId: string | undefined;
let chats: BotChatSummary[] = [];
let items: BotChatItem[] = [];
let before: number | undefined;
let revision = -1;
let selected = 0;
let loaded = false;
let paging = false;
let ready = false;
let busy = false;
let submitting = false;
let pollGeneration = 0;
let pollTimer: ReturnType<typeof setTimeout>;
let epoch: string | undefined;
let head = 0;
let alertRevision = -1;
let searchTimer: ReturnType<typeof setTimeout>;
let searchGeneration = 0;
let results: SearchResult | undefined;
let dialogAction: (() => Promise<void>) | undefined;
let dialogKind = '';
let dialogUrl: string | undefined;
let dialogBack: (() => void) | undefined;
const drafts = new Map<string, Draft>();
const thoughts = new Map<string, boolean>();
const rows = new Map<string, { key: string; view: HTMLElement }>();
const presets = new Map<BotPreset, string>([['health', '全盘体检'], ['config', '查当前配置'], ['quotas', '查额度'], ['speed', '查看测速排行']]);
const currentKey = () => chatId ?? 'new';
const draft = () => {
  const key = currentKey();
  const value = drafts.get(key) ?? { text: '', files: [] };
  drafts.set(key, value);
  return value;
};

function status(id: string, value: string) {
  const target = byId(id);
  target.textContent = value;
  target.hidden = !value;
}
const issue = (value = '') => status('issue', value);
const dialogIssue = (value = '') => status('dialog-issue', value);
const report = (error: unknown) => dialog.open ? dialogIssue(errorText(error)) : issue(errorText(error));
const setTransfer = (value: string) => { byId('transfer').textContent = value; };

async function call<M extends BotMethod>(method: M, params: ActionParams<M>, requestId?: string) {
  return await api('bot/chat', { method, params, requestId }, { recover: false }) as RpcResult;
}
async function chat(params: BotChatRequest, id?: string) {
  const reply = (await call('bot.chat', params, id)).botChat;
  if (!reply) throw new Error('本机没有返回会话数据。');
  return reply;
}
async function attachment(params: BotAttachmentRequest) {
  const reply = (await call('bot.attachment', params)).botAttachment;
  if (!reply) throw new Error('本机没有返回附件数据。');
  return reply;
}

function setHistory(open: boolean) {
  panel.dataset.history = String(open);
  byId('history-toggle').setAttribute('aria-expanded', String(open));
  if (open) queryInput.focus();
}

function renderHistory() {
  const list = byId('sessions');
  const query = queryInput.value.trim();
  const make = (id: string, title: string, hit?: SearchResult['hits'][number], updatedAt?: string) => {
    const item = button('', () => {
      void selectChat(id, hit?.messageId).catch(report);
    });
    if (id === chatId) item.setAttribute('aria-current', 'true');
    item.append(node('strong', '', title));
    if (hit) {
      const snippet = node('small');
      snippet.append(hit.before, node('mark', '', hit.match), hit.after);
      item.append(snippet);
    } else if (updatedAt) item.append(node('small', '', dateLabel(updatedAt)));
    return item;
  };
  list.replaceChildren(...(query ? (results?.hits ?? []).map(hit => make(hit.chatId, hit.title, hit))
    : chats.map(item => make(item.id, item.title, undefined, item.updatedAt))));
  readButton('more').hidden = !query || !results?.cursor;
  const title = chats.find(item => item.id === chatId)?.title;
  byId('title').textContent = title ?? (chatId ? '对话' : '新会话');
  readButton('rename').hidden = readButton('delete').hidden = !chatId;
}

async function refreshHistory() {
  const reply = await chat({ kind: 'list' });
  if (reply.kind !== 'list') return;
  chats = reply.chats;
  if (!queryInput.value.trim()) status('history-status', chats.length ? '' : '还没有会话。');
  renderHistory();
}
async function search(more = false) {
  const query = queryInput.value.trim();
  if (!query) return;
  const generation = ++searchGeneration;
  readButton('more').disabled = true;
  if (!more) status('history-status', '正在搜索…');
  try {
    const reply = await chat({ kind: 'search', query, cursor: more ? results?.cursor : undefined });
    if (generation !== searchGeneration || queryInput.value.trim() !== query || reply.kind !== 'search') return;
    results = more && results ? { ...reply, hits: [...results.hits, ...reply.hits] } : reply;
    status('history-status', results.hits.length ? '' : '没有匹配的会话或消息。');
    renderHistory();
  } catch (error) {
    if (generation === searchGeneration) status('history-status', errorText(error));
  } finally { if (generation === searchGeneration) readButton('more').disabled = false; }
}

function bottom() { return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 56; }
function latestButton() { readButton('latest').hidden = !items.length || (bottom() && !anchorId); }
function follow() { scroll.scrollTop = scroll.scrollHeight; latestButton(); }
function activeRun() { return items.find(item => item.run?.state === 'running' || item.run?.state === 'waiting'); }

function renderCompose() {
  const value = draft();
  const layout = byId('draft-files');
  layout.hidden = !value.files.length;
  layout.replaceChildren(...value.files.map(({ id, file }) => {
    const chip = node('span', '', file.name);
    const remove = button('移除', () => {
      value.files = value.files.filter(item => item.id !== id);
      value.attempt = undefined;
      void attachment({ kind: 'abort', id }).catch(() => { /* An unstaged file has nothing to release. */ });
      renderCompose();
    });
    remove.setAttribute('aria-label', '移除 ' + file.name);
    remove.disabled = submitting;
    chip.append(remove);
    return chip;
  }));
  readButton('send').disabled = submitting || !ready || !(value.text.trim() || value.files.length);
  readButton('attach').disabled = submitting;
  input.readOnly = submitting;
  const running = activeRun();
  readButton('stop').hidden = !running;
  readButton('stop').disabled = busy;
  for (const control of composer.querySelectorAll<HTMLButtonElement>('[data-preset]')) control.disabled = submitting || !ready;
}

function renderMessages(mode: 'normal' | 'older' | 'bottom' = 'normal') {
  const previousHeight = scroll.scrollHeight;
  const top = scroll.scrollTop;
  const wasBottom = bottom();
  const lastReply = anchorId ? undefined : items.filter(item => item.message.role === 'assistant').at(-1)?.message.id;
  const working = Boolean(activeRun());
  const activeElement = document.activeElement;
  for (const item of items) {
    const id = item.message.id;
    const key = JSON.stringify([item, id === lastReply, working, busy, id === anchorId]);
    let row = rows.get(id);
    if (!row || key !== row.key) {
      const view = messageView(item, {
        busy, working, latestReply: id === lastReply, copy, file: openFile, quick, confirm,
        regenerate: messageId => void operation({ kind: 'regenerate', chatId: chatId!, messageId }, idForRequest()),
        followUp: (messageId, text) => void send(text, undefined, messageId),
        version: (messageId, versionId) => void operation({ kind: 'version', chatId: chatId!, messageId, versionId }),
        thinkingOpen: thoughts.get(id), setThinking: value => { thoughts.set(id, value); },
      });
      view.dataset.focused = String(id === anchorId);
      if (row) {
        const index = activeElement instanceof HTMLButtonElement ? Array.from(row.view.querySelectorAll('button')).indexOf(activeElement) : -1;
        row.view.replaceWith(view);
        if (index >= 0) view.querySelectorAll('button')[index]?.focus({ preventScroll: true });
      }
      row = { key, view };
      rows.set(id, row);
    }
  }
  const present = new Set(items.map(item => item.message.id));
  for (const [id, row] of rows) if (!present.has(id)) { row.view.remove(); rows.delete(id); }
  let cursor = messages.firstElementChild;
  for (const { message } of items) {
    const view = rows.get(message.id)!.view;
    if (view !== cursor) messages.insertBefore(view, cursor);
    cursor = view.nextElementSibling;
  }
  byId('empty').hidden = items.length > 0 || (Boolean(chatId) && !loaded);
  readButton('older').hidden = before === undefined;
  readButton('older').disabled = paging;
  if (mode === 'older') scroll.scrollTop = top + scroll.scrollHeight - previousHeight;
  else if (mode === 'bottom' || (wasBottom && !anchorId)) follow();
  else scroll.scrollTop = top;
  latestButton();
  renderCompose();
}

async function loadMessages(older?: number, replace = false) {
  const id = chatId;
  const generation = selected;
  if (!id) return;
  const reply = await chat({ kind: 'open', chatId: id, before: older,
    anchorMessageId: older === undefined ? anchorId : undefined, includeAttachments: true });
  if (generation !== selected || reply.kind !== 'open' || (reply.revision < revision && older === undefined)) return;
  loaded = true;
  if (older !== undefined) {
    const ids = new Set(items.map(item => item.message.id));
    items = [...reply.items.filter(item => !ids.has(item.message.id)), ...items];
    before = reply.before;
  } else {
    revision = reply.revision;
    const edge = reply.items[0]?.message.order ?? 0;
    const prefix = replace ? [] : items.filter(item => item.message.order < edge);
    items = [...prefix, ...reply.items];
    if (!prefix.length) before = reply.before;
  }
  renderMessages(older !== undefined ? 'older' : replace && !anchorId ? 'bottom' : 'normal');
}

async function selectChat(id?: string, anchor?: string, focus = true) {
  const generation = ++selected;
  chatId = id;
  anchorId = anchor;
  loaded = !id;
  items = [];
  before = undefined;
  revision = -1;
  issue();
  input.value = draft().text;
  try {
    const url = new URL(location.href);
    if (id) url.searchParams.set('chat', id);
    else url.searchParams.delete('chat');
    history.replaceState(null, '', url);
  } catch { /* Embedded pages may restrict history. */ }
  setHistory(false);
  renderHistory();
  renderMessages();
  try { await loadMessages(undefined, true); }
  catch (error) {
    if (generation !== selected) return;
    if (!notFound(error)) throw error;
    if (anchor) await selectChat(id, undefined, false);
    else await selectChat(undefined, undefined, false);
    issue(errorText(error));
    return;
  }
  if (generation !== selected || !focus) return;
  const row = anchor && rows.get(anchor)?.view;
  if (row) {
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
  } else if (!id) input.focus();
  else byId('title').focus({ preventScroll: true });
}

function applyStream(events: BotChatEvent[]) {
  const pending = new Map<string, BotChatItem>();
  for (const event of events) {
    if (event.kind === 'changed' || event.chatId !== chatId) continue;
    const item = pending.get(event.messageId) ?? items.find(entry => entry.message.id === event.messageId);
    if (!item?.run || !['running', 'waiting'].includes(item.run.state)) continue;
    if (event.kind === 'thinking') {
      pending.set(event.messageId, { ...item, run: { ...item.run, thinking: event.thinking, thinkingMs: event.thinkingMs } });
    } else {
      pending.set(event.messageId, { ...item, message: { ...item.message, text: event.text },
        run: { ...item.run, thinkingMs: event.thinkingMs ?? item.run.thinkingMs } });
    }
  }
  if (pending.size) {
    items = items.map(item => pending.get(item.message.id) ?? item);
    renderMessages();
  }
}

async function poll(generation: number) {
  if (generation !== pollGeneration || panel.hidden || document.hidden) return;
  try {
    const cursor = new URLSearchParams({ after: String(head), epoch: epoch ?? '' });
    const reply = await api('bot/chat/events?' + cursor, undefined, { recover: false }) as Poll;
    if (generation !== pollGeneration) return;
    if (reply.reset || reply.events.some(event => event.kind === 'changed')) {
      await refreshHistory();
      if (generation !== pollGeneration) return;
      if (chatId && !chats.some(entry => entry.id === chatId)) {
        await selectChat(undefined, undefined, false);
      } else if (chatId && (reply.reset || reply.events.some(event => event.kind === 'changed' && event.chatId === chatId))) {
        try { await loadMessages(); }
        catch (error) {
          if (anchorId && notFound(error)) await selectChat(chatId, undefined, false);
          else throw error;
        }
      }
      if (queryInput.value.trim()) void search();
    }
    if (!reply.events.some(event => event.kind === 'changed' && event.chatId === chatId)) applyStream(reply.events);
    if (dialogKind === 'alerts' && dialog.open && reply.alertRevision !== alertRevision) await renderAlerts();
    alertRevision = reply.alertRevision;
    epoch = reply.epoch;
    head = reply.head;
    if (!ready) { ready = true; issue(); renderCompose(); }
  } catch (error) {
    if (generation !== pollGeneration) return;
    ready = false;
    epoch = undefined;
    if (!submitting) issue(errorText(error));
    renderCompose();
  } finally {
    if (generation === pollGeneration) pollTimer = setTimeout(() => void poll(generation), activeRun() ? 320 : 850);
  }
}

function activate() {
  clearTimeout(pollTimer);
  if (panel.hidden || document.hidden) { pollGeneration++; return; }
  epoch = undefined;
  void poll(++pollGeneration);
}

function addFiles(files: File[]) {
  if (submitting) return;
  const value = draft();
  let warning = '';
  for (const file of files) {
    if (!botAttachmentFormat(file.name)) { warning = '请添加 JPG、PNG、TXT、Markdown、CSV、PDF 或 DOCX。'; continue; }
    if (!file.size || file.size > BOT_ATTACHMENT_FILE_LIMIT) { warning = '单个附件须大于 0 且不超过 10 MiB。'; continue; }
    if (value.files.length >= BOT_ATTACHMENT_COUNT_LIMIT || value.files.reduce((sum, item) => sum + item.file.size, 0) + file.size > BOT_ATTACHMENT_TOTAL_LIMIT) {
      warning = '每条消息最多 3 个附件，合计 20 MiB。';
      break;
    }
    value.files.push({ id: idForRequest(), file });
    value.attempt = undefined;
  }
  issue(warning);
  renderCompose();
}

async function send(override?: string, preset?: BotPreset, sourceId?: string) {
  if (submitting || !ready) return;
  const value = draft();
  const original = chatId;
  const text = (override ?? value.text).trim();
  const files = override === undefined && !preset ? value.files : [];
  if (!text && !files.length) return;
  const ids = files.map(file => file.id);
  const key = JSON.stringify([original, text, preset, sourceId, ids]);
  if (value.attempt?.key !== key) value.attempt = { key, id: idForRequest() };
  submitting = true;
  issue();
  renderCompose();
  try {
    for (const [index, item] of files.entries()) {
      const { file, id } = item;
      await uploadBotAttachment(attachment, id, {
        name: file.name, size: file.size,
        read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
      }, offset => setTransfer(offset < file.size ? '上传附件 ' + (index + 1) + '/' + files.length + ' · ' + Math.floor(offset / file.size * 100) + '%'
        : 'Mac 正在读取附件 ' + (index + 1) + '/' + files.length + '…'));
    }
    const reply = await chat({ kind: 'send', chatId: original, text, preset, sourceId,
      attachmentIds: ids.length ? ids : undefined }, value.attempt.id);
    if (reply.kind !== 'sent') throw new Error('本机没有确认发送。');
    value.attempt = undefined;
    if (override === undefined && !preset) { value.text = ''; value.files = []; }
    if (chatId === original) {
      if (original !== reply.chatId) {
        if (value.text || value.files.length) { drafts.set(reply.chatId, value); drafts.delete('new'); }
        await selectChat(reply.chatId, undefined, false);
      } else {
        anchorId = undefined;
        input.value = value.text;
        await loadMessages(undefined, true);
      }
      input.focus({ preventScroll: true });
    }
    await refreshHistory();
  } catch (error) { report(error); }
  finally { submitting = false; setTransfer(''); renderCompose(); }
}

async function operation(params: BotChatRequest, requestId?: string) {
  if (busy || !ready) return;
  busy = true;
  issue();
  renderMessages();
  try { await chat(params, requestId); await loadMessages(); }
  catch (error) { report(error); }
  finally { busy = false; renderMessages(); }
}

function copy(value: string, target: HTMLButtonElement) {
  void (async () => {
    try { await navigator.clipboard.writeText(value); }
    catch {
      const field = node('textarea', 'chat-sr');
      field.value = value;
      document.body.append(field);
      field.select();
      let success: boolean;
      try { success = document.execCommand('copy'); } finally { field.remove(); target.focus(); }
      if (!success) { issue('复制失败，请选中文字后按 ⌘C。'); return; }
    }
    const previous = target.textContent;
    target.textContent = '已复制';
    setTimeout(() => { target.textContent = previous; }, 1100);
  })();
}

function openDialog(title: string, kind: string, content: Node[] = [], submitLabel?: string, action?: () => Promise<void>) {
  if (dialogUrl) { URL.revokeObjectURL(dialogUrl); dialogUrl = undefined; }
  dialogKind = kind;
  dialogAction = action;
  dialogBack = undefined;
  byId('dialog-title').textContent = title;
  dialogContent.replaceChildren(...content);
  dialogIssue();
  dialogSubmit.hidden = !submitLabel;
  dialogSubmit.textContent = submitLabel ?? '';
  dialogSubmit.disabled = false;
  byId('dialog-close').textContent = submitLabel ? '取消' : '关闭';
  if (!dialog.open) dialog.showModal();
}

function openFile(messageId: string, file: BotAttachment) {
  const id = chatId;
  if (!id) return;
  const progress = node('p', 'chat-status', '正在从 Mac 读取…');
  const token = progress;
  openDialog(file.name, 'file', [progress]);
  void downloadBotAttachment(attachment, id, messageId, file, size => {
    progress.textContent = '正在读取 · ' + Math.floor(size / file.size * 100) + '%';
  }).then(bytes => {
    if (!dialog.open || !dialogContent.contains(token)) return;
    dialogUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: botAttachmentMime[file.format] }));
    const url = dialogUrl;
    const link = node('a', 'secondary', '下载原件');
    link.href = url;
    link.download = file.name;
    if (file.format === 'jpeg' || file.format === 'png') {
      const image = node('img');
      image.alt = file.name;
      image.src = url;
      dialogContent.replaceChildren(image, node('p', '', (file.size / 1024).toFixed(1) + ' KiB'), link);
    } else {
      dialogContent.replaceChildren(node('p', '', (file.size / 1024).toFixed(1) + ' KiB'), link);
    }
  }, error => { if (dialog.open && dialogContent.contains(token)) dialogIssue(errorText(error)); });
}

async function renderAlerts() {
  const state = await api('bot/state', undefined, { recover: false }) as BotState;
  if (!dialog.open || dialogKind !== 'alerts') return;
  const rows = [...state.messages].sort((a, b) => botReadOrder(b) - botReadOrder(a));
  dialogContent.replaceChildren(...rows.flatMap(message => messageCards(message, { quick, confirm })));
  if (!rows.length) dialogContent.append(node('p', 'chat-status', '暂无巡检提醒。'));
  const latest = rows[0];
  if (latest && botReadOrder(latest) > state.readThrough) {
    await call('bot.markRead', { upToMessageId: latest.id });
  }
}

function quick(messageId: string, action: BotQuickAction) {
  if (action.kind === 'prompt') {
    dialog.close();
    void send(action.query, undefined, messageId);
    return;
  }
  if (action.kind === 'navigate') {
    const loading = node('p', 'chat-status', '正在读取额度…');
    const returnToAlerts = dialog.open && dialogKind === 'alerts';
    openDialog('账号额度', 'quota', [loading]);
    if (returnToAlerts) dialogBack = showAlerts;
    const path = 'bot/chat/quota?' + new URLSearchParams({ accountPin: action.accountPin });
    void api(path, undefined, { recover: false }).then(result => {
      if (!dialog.open || !dialogContent.contains(loading)) return;
      const { account, capturedAt } = result as { account: z.infer<typeof quotaSchema>; capturedAt: string };
      byId('dialog-title').textContent = account.displayLabel;
      dialogContent.replaceChildren(node('p', 'chat-status', account.providerName + ' · ' + dateLabel(capturedAt)),
        facts(account.windows.map(window => [window.name, [window.displayText ?? (window.usedPercent === undefined ? '未知' : '已用 ' + window.usedPercent + '%'),
          window.resetsAt ? '重置 ' + dateLabel(window.resetsAt) : ''].filter(Boolean).join(' · ')])));
    }, report);
    return;
  }
  const fromAlerts = dialog.open && dialogKind === 'alerts';
  void cardAction(async () => {
    const receipt = (await call('bot.runQuickAction', { messageId, actionId: action.id })).botReceipt;
    if (receipt?.status === 'choose_window') {
      const windows = node('div', 'chat-message-actions');
      for (const window of receipt.windows) windows.append(button(window.label, () => void cardAction(async () => {
        await call('bot.runQuickAction', { messageId, actionId: action.id, window: window.id });
        if (fromAlerts) openDialog('巡检提醒', 'alerts');
        else dialog.close();
      })));
      openDialog('选择额度窗口', 'window', [windows]);
      if (fromAlerts) dialogBack = showAlerts;
    }
  });
}

function confirm(approvalId: string, decision: 'confirm' | 'cancel') {
  void cardAction(async () => { await call('bot.confirmAction', { approvalId, decision }); });
}

async function cardAction(action: () => Promise<void>) {
  if (busy || !ready) return;
  busy = true;
  renderMessages();
  try {
    await action();
    await loadMessages();
    if (dialogKind === 'alerts' && dialog.open) await renderAlerts();
  } catch (error) { report(error); }
  finally { busy = false; renderMessages(); }
}

queryInput.addEventListener('input', () => {
  ++searchGeneration;
  clearTimeout(searchTimer);
  results = undefined;
  renderHistory();
  if (queryInput.value.trim()) searchTimer = setTimeout(() => void search(), 180);
  else status('history-status', chats.length ? '' : '还没有会话。');
});
byId('more').addEventListener('click', () => void search(true));
byId('history-toggle').addEventListener('click', () => setHistory(panel.dataset.history !== 'true'));
panel.addEventListener('keydown', event => {
  if (event.key === 'Escape' && panel.dataset.history === 'true') { setHistory(false); byId('history-toggle').focus(); }
});
byId('new').addEventListener('click', () => void selectChat().catch(report));
byId('older').addEventListener('click', async () => {
  if (paging || before === undefined) return;
  paging = true;
  readButton('older').disabled = true;
  try { await loadMessages(before); } catch (error) { report(error); }
  finally { paging = false; readButton('older').disabled = false; }
});
byId('latest').addEventListener('click', () => {
  if (anchorId) void selectChat(chatId, undefined, false).catch(report);
  else follow();
});
scroll.addEventListener('scroll', latestButton, { passive: true });
byId('stop').addEventListener('click', () => {
  const running = activeRun();
  if (chatId && running) void operation({ kind: 'stop', chatId, messageId: running.message.id });
});
byId('attach').addEventListener('click', () => picker.click());
picker.addEventListener('change', () => { addFiles(Array.from(picker.files ?? [])); picker.value = ''; });
input.addEventListener('input', () => { draft().text = input.value; readButton('send').disabled = !ready || !(input.value.trim() || draft().files.length); });
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    void send();
  }
});
input.addEventListener('paste', event => {
  const files = Array.from(event.clipboardData?.files ?? []);
  if (files.length) { event.preventDefault(); addFiles(files); }
});
composer.addEventListener('dragover', event => {
  if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); composer.dataset.dragging = 'true'; }
});
composer.addEventListener('dragleave', event => {
  if (!(event.relatedTarget instanceof Node) || !composer.contains(event.relatedTarget)) delete composer.dataset.dragging;
});
composer.addEventListener('drop', event => {
  delete composer.dataset.dragging;
  if (event.dataTransfer?.files.length) { event.preventDefault(); addFiles(Array.from(event.dataTransfer.files)); }
});
composer.addEventListener('submit', event => { event.preventDefault(); void send(); });
for (const control of composer.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
  control.addEventListener('click', () => {
    const preset = control.dataset.preset as BotPreset;
    void send(presets.get(preset), preset);
  });
}

function showAlerts() {
  openDialog('巡检提醒', 'alerts', [node('p', 'chat-status', '正在读取巡检提醒…')]);
  void renderAlerts().catch(report);
}
byId('alerts').addEventListener('click', showAlerts);
byId('rename').addEventListener('click', () => {
  const id = chatId;
  if (!id) return;
  const field = node('input');
  field.id = 'chat-new-title';
  field.required = true;
  field.maxLength = 80;
  field.value = chats.find(item => item.id === id)?.title ?? '';
  const label = node('label', 'chat-sr', '会话名称');
  label.htmlFor = field.id;
  openDialog('重命名会话', 'rename', [label, field], '保存', async () => {
    await chat({ kind: 'rename', chatId: id, title: field.value.trim() });
    await refreshHistory();
  });
  field.select();
});
byId('delete').addEventListener('click', () => {
  const id = chatId;
  if (!id) return;
  openDialog('删除会话？', 'delete', [node('p', '', '此会话的消息和附件会从电脑与手机的历史中删除。')], '删除', async () => {
    await chat({ kind: 'delete', chatId: id });
    drafts.delete(id);
    if (chatId === id) await selectChat(undefined, undefined, false);
    await refreshHistory();
  });
});
byId('dialog-close').addEventListener('click', () => dialog.close());
dialogForm.addEventListener('submit', async event => {
  event.preventDefault();
  const action = dialogAction;
  if (!action || dialogSubmit.disabled) return;
  dialogSubmit.disabled = true;
  dialogIssue();
  try { await action(); dialog.close(); }
  catch (error) { dialogIssue(errorText(error)); }
  finally { dialogSubmit.disabled = false; }
});
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  if (dialogUrl) URL.revokeObjectURL(dialogUrl);
  dialogUrl = undefined;
  const back = dialogBack;
  dialogBack = undefined;
  dialogKind = '';
  dialogAction = undefined;
  back?.();
});
document.addEventListener('magpie-view-changed', activate);
document.addEventListener('visibilitychange', activate);
if (!panel.hidden) {
  const fromURL = new URLSearchParams(location.search).get('chat');
  if (fromURL) void selectChat(fromURL, undefined, false).catch(report);
  activate();
}
