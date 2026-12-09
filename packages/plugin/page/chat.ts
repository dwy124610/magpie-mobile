import { BOT_ATTACHMENT_COUNT_LIMIT, BOT_ATTACHMENT_FILE_LIMIT, BOT_ATTACHMENT_TOTAL_LIMIT, botAttachmentFormat, botAttachmentMime } from '../../protocol/src/botAttachment';
import type { BotAttachment, BotAttachmentRequest } from '../../protocol/src/botAttachment';
import { downloadBotAttachment, uploadBotAttachment } from '../../protocol/src/botAttachmentTransfer';
import { botReadOrder } from '../../protocol/src/bot';
import type { BotPreset, BotQuickAction, BotState } from '../../protocol/src/bot';
import type { BotChatEvent, BotChatItem, BotChatRequest, BotChatResult } from '../../protocol/src/botChat';
import type { ActionParams, BotMethod, RpcResult } from '../../protocol/src/rpc';
import type { z } from 'zod';
import type { quotaSchema } from '../../protocol/src/state';
import { DESKTOP_CHAT_ID } from '../src/bot/desktopChat';
import { button, dateLabel, facts, messageView, node } from './chatViews';

declare function api(path: string, data?: object, options?: { recover: boolean; timeoutMs?: number }): Promise<unknown>;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById('chat-' + id) as T;
const panel = byId('panel');
const scroll = byId('scroll');
const messages = byId('messages');
const input = byId<HTMLTextAreaElement>('input');
const picker = byId<HTMLInputElement>('file-input');
const attachButton = byId<HTMLButtonElement>('attach');
const attachmentTray = byId('attachment-tray');
const composer = byId<HTMLFormElement>('form');
const dialog = byId<HTMLDialogElement>('dialog');
const dialogContent = byId('dialog-content');
const readButton = <T extends HTMLButtonElement = HTMLButtonElement>(id: string) => byId<T>(id);
const errorText = (error: unknown) => error instanceof Error ? error.message : '本机管家暂时不可用，请重试。';
const notFound = (error: unknown) => (error as { code?: string })?.code === 'NOT_FOUND';
const idForRequest = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, '0')).join('');

type SearchResult = Extract<BotChatResult, { kind: 'search' }>;
type FileDraft = { id: string; file: File };
type Draft = { text: string; files: FileDraft[]; attempt?: { key: string; id: string } };
type Poll = { epoch: string; head: number; reset: boolean; events: BotChatEvent[]; alertRevision: number };
let anchorId: string | undefined;
let items: BotChatItem[] = [];
let before: number | undefined;
let revision = -1;
let navigation = 0;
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
let dialogUrl: string | undefined;
let lastReadOrder = 0;
let markingRead = false;
let atLatest = true;
const draft: Draft = { text: '', files: [] };
const thoughts = new Map<string, boolean>();
const rows = new Map<string, { key: string; view: HTMLElement }>();
const presets = new Map<BotPreset, string>([['health', '全盘体检'], ['config', '查当前配置'], ['quotas', '查额度'], ['speed', '查看测速排行']]);

function status(id: string, value: string) {
  const target = byId(id);
  target.textContent = value;
  target.hidden = !value;
}
const issue = (value = '') => status('issue', value);
const dialogIssue = (value = '') => status('dialog-issue', value);
const report = (error: unknown) => dialog.open ? dialogIssue(errorText(error)) : issue(errorText(error));
const setTransfer = (value: string) => status('transfer', value);

async function call<M extends BotMethod>(method: M, params: ActionParams<M>, requestId?: string, timeoutMs?: number) {
  return await api('bot/chat', { method, params, requestId }, { recover: false, timeoutMs }) as RpcResult;
}
async function chat(params: BotChatRequest, id?: string) {
  const withAttachments = params.kind === 'send' && params.attachmentIds?.length;
  const reply = (await call('bot.chat', params, id, withAttachments ? 30_000 : undefined)).botChat;
  if (!reply) throw new Error('本机没有返回会话数据。');
  return reply;
}
async function attachment(params: BotAttachmentRequest) {
  const reply = (await call('bot.attachment', params, undefined, 30_000)).botAttachment;
  if (!reply) throw new Error('本机没有返回附件数据。');
  return reply;
}

function bottom() { return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 56; }
function latestButton() {
  atLatest = bottom() && !anchorId;
  readButton('latest').hidden = !items.length || atLatest;
}
function follow() { scroll.scrollTop = scroll.scrollHeight; latestButton(); }
function activeRun() { return items.filter(item => item.run?.state === 'running' || item.run?.state === 'waiting').at(-1); }

function resizeInput() {
  if (CSS.supports('field-sizing: content')) return;
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 136) + 'px';
}

function markVisibleAlerts() {
  if (!ready || markingRead || panel.hidden || document.hidden || dialog.open) return;
  const bounds = scroll.getBoundingClientRect();
  let order = lastReadOrder;
  let id: string | undefined;
  for (const { message } of items) {
    if (message.role !== 'system_alert' || botReadOrder(message) <= order) continue;
    const row = rows.get(message.id)?.view.getBoundingClientRect();
    if (!row || row.bottom <= bounds.top || row.top >= bounds.bottom) continue;
    order = botReadOrder(message);
    id = message.id;
  }
  if (!id) return;
  markingRead = true;
  void call('bot.markRead', { upToMessageId: id }).then(result => {
    lastReadOrder = Math.max(order, result.botCursor?.readThrough ?? 0);
  }, () => { /* A later poll can mark the still-visible alert. */ }).finally(() => { markingRead = false; });
}

function renderCompose() {
  const layout = byId('draft-files');
  layout.hidden = !draft.files.length;
  layout.replaceChildren(...draft.files.map(({ id, file }) => {
    const chip = node('span', '', file.name);
    const remove = button('移除', () => {
      draft.files = draft.files.filter(item => item.id !== id);
      draft.attempt = undefined;
      void attachment({ kind: 'abort', id }).catch(() => { /* An unstaged file has nothing to release. */ });
      renderCompose();
    });
    remove.setAttribute('aria-label', '移除 ' + file.name);
    remove.disabled = submitting;
    chip.append(remove);
    return chip;
  }));
  readButton('send').disabled = submitting || !ready || !(draft.text.trim() || draft.files.length);
  attachButton.disabled = picker.disabled = submitting;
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
  let previous: BotChatItem | undefined;
  for (const item of items) {
    const id = item.message.id;
    const at = item.message.createdAt;
    const groupStart = !previous || new Date(at).toDateString() !== new Date(previous.message.createdAt).toDateString() ||
      Date.parse(at) - Date.parse(previous.message.createdAt) >= 15 * 60_000;
    const showName = groupStart || item.message.role !== previous?.message.role;
    const key = JSON.stringify([item, id === lastReply, working, busy, id === anchorId, groupStart, showName]);
    let row = rows.get(id);
    if (!row || key !== row.key) {
      const view = messageView(item, {
        busy, working, latestReply: id === lastReply, copy, file: openFile, quick, confirm, openReport,
        regenerate: messageId => void operation({ kind: 'regenerate', chatId: DESKTOP_CHAT_ID, messageId }, idForRequest()),
        followUp: (messageId, text) => void send(text, undefined, messageId),
        version: (messageId, versionId) => void operation({ kind: 'version', chatId: DESKTOP_CHAT_ID, messageId, versionId }),
        thinkingOpen: thoughts.get(id), setThinking: value => { thoughts.set(id, value); },
        groupStart, showName,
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
    previous = item;
  }
  const present = new Set(items.map(item => item.message.id));
  for (const [id, row] of rows) if (!present.has(id)) { row.view.remove(); rows.delete(id); }
  let cursor = messages.firstElementChild;
  for (const { message } of items) {
    const view = rows.get(message.id)!.view;
    if (view !== cursor) messages.insertBefore(view, cursor);
    cursor = view.nextElementSibling;
  }
  byId('empty').hidden = items.length > 0 || !loaded;
  readButton('older').hidden = before === undefined;
  readButton('older').disabled = paging;
  if (mode === 'older') scroll.scrollTop = top + scroll.scrollHeight - previousHeight;
  else if (mode === 'bottom' || (wasBottom && !anchorId)) follow();
  else scroll.scrollTop = top;
  latestButton();
  renderCompose();
  markVisibleAlerts();
}

async function loadMessages(older?: number, replace = false, refreshAlerts = false) {
  const generation = navigation;
  const reply = await chat({ kind: 'open', chatId: DESKTOP_CHAT_ID, before: older,
    anchorMessageId: older === undefined ? anchorId : undefined, includeAttachments: true });
  if (generation !== navigation || reply.kind !== 'open' || reply.revision < revision) return;
  loaded = true;
  if (older !== undefined) {
    const ids = new Set(items.map(item => item.message.id));
    items = [...reply.items.filter(item => !ids.has(item.message.id)), ...items];
    before = reply.before;
  } else {
    const edge = reply.items[0]?.message.order ?? 0;
    const pageOrders = new Set(reply.items.map(item => item.message.order));
    const overlaps = items.some(item => pageOrders.has(item.message.order));
    let prefix = replace || !overlaps ? [] : items.filter(item => item.message.order < edge);
    if (refreshAlerts && prefix.some(item => item.message.role === 'system_alert')) {
      const state = await api('bot/state', undefined, { recover: false }) as BotState;
      if (generation !== navigation || reply.revision < revision) return;
      const alerts = new Map(state.messages.map(message => [message.id, message]));
      prefix = prefix.flatMap(item => {
        if (item.message.role !== 'system_alert') return [item];
        const latest = alerts.get(item.message.id);
        return latest ? [{ message: latest }] : [];
      });
    }
    revision = reply.revision;
    items = [...prefix, ...reply.items];
    if (!prefix.length) before = reply.before;
  }
  renderMessages(older !== undefined ? 'older' : replace && !anchorId ? 'bottom' : 'normal');
}

async function showMessage(anchor?: string) {
  const generation = ++navigation;
  anchorId = anchor;
  issue();
  try { await loadMessages(undefined, true); }
  catch (error) {
    if (generation !== navigation) return;
    if (!anchor || !notFound(error)) throw error;
    await showMessage();
    issue(errorText(error));
    return;
  }
  if (generation !== navigation) return;
  const row = anchor && rows.get(anchor)?.view;
  if (row) {
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
  }
}

function applyStream(events: BotChatEvent[]) {
  const pending = new Map<string, BotChatItem>();
  for (const event of events) {
    if (event.kind === 'changed') continue;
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
    const restarted = epoch !== undefined && reply.epoch !== epoch;
    if (restarted) { revision = -1; lastReadOrder = 0; }
    if (!loaded || reply.reset || reply.alertRevision !== alertRevision || reply.events.some(event => event.kind === 'changed')) {
      try { await loadMessages(undefined, !loaded || restarted, reply.alertRevision !== alertRevision || reply.reset); }
      catch (error) {
        if (anchorId && notFound(error)) await showMessage();
        else throw error;
      }
    } else applyStream(reply.events);
    if (generation !== pollGeneration) return;
    alertRevision = reply.alertRevision;
    epoch = reply.epoch;
    head = reply.head;
    if (!ready) { ready = true; issue(); renderCompose(); }
    markVisibleAlerts();
  } catch (error) {
    if (generation !== pollGeneration) return;
    ready = false;
    if (!submitting) issue(errorText(error));
    renderCompose();
  } finally {
    if (generation === pollGeneration) pollTimer = setTimeout(() => void poll(generation), activeRun() ? 320 : 850);
  }
}

function activate() {
  clearTimeout(pollTimer);
  if (panel.hidden || document.hidden) { pollGeneration++; return; }
  void poll(++pollGeneration);
}

function addFiles(files: File[]) {
  if (submitting) return;
  let warning = '';
  for (const file of files) {
    if (!botAttachmentFormat(file.name)) { warning = '请添加 JPG、PNG、TXT、Markdown、CSV、PDF 或 DOCX。'; continue; }
    if (!file.size || file.size > BOT_ATTACHMENT_FILE_LIMIT) { warning = '单个附件须大于 0 且不超过 10 MiB。'; continue; }
    if (draft.files.length >= BOT_ATTACHMENT_COUNT_LIMIT || draft.files.reduce((sum, item) => sum + item.file.size, 0) + file.size > BOT_ATTACHMENT_TOTAL_LIMIT) {
      warning = '每条消息最多 3 个附件，合计 20 MiB。';
      break;
    }
    draft.files.push({ id: idForRequest(), file });
    draft.attempt = undefined;
  }
  issue(warning);
  renderCompose();
}

async function send(override?: string, preset?: BotPreset, sourceId?: string) {
  if (submitting || !ready) return;
  const text = (override ?? draft.text).trim();
  const files = override === undefined && !preset ? draft.files : [];
  if (!text && !files.length) return;
  const ids = files.map(file => file.id);
  const key = JSON.stringify([text, preset, sourceId, ids]);
  if (draft.attempt?.key !== key) draft.attempt = { key, id: idForRequest() };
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
    const reply = await chat({ kind: 'send', chatId: DESKTOP_CHAT_ID, text, preset, sourceId,
      attachmentIds: ids.length ? ids : undefined }, draft.attempt.id);
    if (reply.kind !== 'sent') throw new Error('本机没有确认发送。');
    draft.attempt = undefined;
    if (override === undefined && !preset) {
      draft.text = input.value = '';
      draft.files = [];
      resizeInput();
    }
    await showMessage();
    if (!panel.hidden) input.focus({ preventScroll: true });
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

function openDialog(title: string, ...content: Node[]) {
  if (dialogUrl) { URL.revokeObjectURL(dialogUrl); dialogUrl = undefined; }
  byId('dialog-title').textContent = title;
  dialogContent.replaceChildren(...content);
  dialogIssue();
  if (!dialog.open) dialog.showModal();
}

function openFile(messageId: string, file: BotAttachment) {
  const progress = node('p', 'chat-status', '正在从 Mac 读取…');
  openDialog(file.name, progress);
  void downloadBotAttachment(attachment, DESKTOP_CHAT_ID, messageId, file, size => {
    progress.textContent = '正在读取 · ' + Math.floor(size / file.size * 100) + '%';
  }).then(bytes => {
    if (!dialog.open || !dialogContent.contains(progress)) return;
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
  }, error => { if (dialog.open && dialogContent.contains(progress)) dialogIssue(errorText(error)); });
}

function showSearch() {
  const field = node('input');
  field.type = 'search';
  field.maxLength = 80;
  field.placeholder = '输入关键词';
  field.setAttribute('aria-label', '搜索消息');
  const list = node('div', 'chat-search-results');
  const state = node('p', 'chat-status');
  state.setAttribute('role', 'status');
  let cursor: SearchResult['cursor'];
  let timer: ReturnType<typeof setTimeout>;
  let generation = 0;
  const more = button('更多结果', () => void search(cursor));
  more.hidden = true;
  async function search(after?: SearchResult['cursor']) {
    const query = field.value.trim();
    if (!query || !dialog.open || !dialogContent.contains(field)) return;
    const requested = ++generation;
    more.disabled = true;
    state.textContent = '正在搜索…';
    try {
      const reply = await chat({ kind: 'search', query, cursor: after });
      if (requested !== generation || reply.kind !== 'search' || !dialog.open || !dialogContent.contains(field)) return;
      for (const hit of reply.hits) {
        if (!hit.messageId) continue;
        const control = button('', () => {
          dialog.close();
          void showMessage(hit.messageId).catch(report);
        });
        const excerpt = node('span');
        excerpt.append(hit.before, node('mark', '', hit.match), hit.after);
        control.append(excerpt, node('small', 'chat-status', dateLabel(hit.at)));
        list.append(control);
      }
      cursor = reply.cursor;
      more.hidden = !cursor;
      state.textContent = list.childElementCount ? '' : '没有匹配的消息。';
    } catch (error) {
      if (requested === generation) state.textContent = errorText(error);
    } finally {
      if (requested === generation) more.disabled = false;
    }
  }
  field.addEventListener('input', () => {
    generation++;
    clearTimeout(timer);
    list.replaceChildren();
    state.textContent = '';
    more.hidden = true;
    timer = setTimeout(() => void search(), 180);
  });
  openDialog('搜索消息', field, state, list, more);
  field.focus();
}

function openReport(runId: string) {
  void api('bot/inspection-report-link?' + new URLSearchParams({ runId }), undefined, { recover: false }).then(value => {
    location.assign((value as { url: string }).url);
  }).catch(report);
}

function quick(messageId: string, action: BotQuickAction) {
  if (action.kind === 'prompt') {
    dialog.close();
    void send(action.query, undefined, messageId);
    return;
  }
  if (action.kind === 'navigate') {
    const loading = node('p', 'chat-status', '正在读取额度…');
    openDialog('账号额度', loading);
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
  void cardAction(async () => {
    const receipt = (await call('bot.runQuickAction', { messageId, actionId: action.id })).botReceipt;
    if (receipt?.status === 'choose_window') {
      const windows = node('div', 'chat-message-actions');
      for (const window of receipt.windows) windows.append(button(window.label, () => void cardAction(async () => {
        await call('bot.runQuickAction', { messageId, actionId: action.id, window: window.id });
        dialog.close();
      })));
      openDialog('选择额度窗口', windows);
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
  } catch (error) { report(error); }
  finally { busy = false; renderMessages(); }
}

byId('search-button').addEventListener('click', showSearch);
byId('older').addEventListener('click', async () => {
  if (paging || before === undefined) return;
  paging = true;
  readButton('older').disabled = true;
  try { await loadMessages(before); } catch (error) { report(error); }
  finally { paging = false; readButton('older').disabled = false; }
});
byId('latest').addEventListener('click', () => {
  if (anchorId) void showMessage().catch(report);
  else follow();
});
scroll.addEventListener('scroll', () => { latestButton(); markVisibleAlerts(); }, { passive: true });
new ResizeObserver(() => {
  if (panel.hidden) return;
  if (atLatest) follow();
  else latestButton();
}).observe(scroll);
byId('stop').addEventListener('click', () => {
  const running = activeRun();
  if (running) void operation({ kind: 'stop', chatId: DESKTOP_CHAT_ID, messageId: running.message.id });
});
function showAttachmentTray(open: boolean) {
  attachmentTray.hidden = !open;
  attachButton.setAttribute('aria-expanded', String(open));
}
attachButton.addEventListener('click', () => showAttachmentTray(attachmentTray.hidden));
composer.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !attachmentTray.hidden && !submitting) {
    showAttachmentTray(false);
    attachButton.focus();
  }
});
picker.addEventListener('change', () => {
  const files = Array.from(picker.files ?? []);
  picker.value = '';
  if (!files.length) return;
  addFiles(files);
  showAttachmentTray(false);
  input.focus({ preventScroll: true });
});
input.addEventListener('input', () => {
  draft.text = input.value;
  resizeInput();
  readButton('send').disabled = submitting || !ready || !(draft.text.trim() || draft.files.length);
});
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

byId('dialog-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  if (dialogUrl) URL.revokeObjectURL(dialogUrl);
  dialogUrl = undefined;
});
document.addEventListener('magpie-view-changed', activate);
document.addEventListener('visibilitychange', activate);
if (!panel.hidden) activate();
