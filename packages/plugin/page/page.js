const $ = id => document.getElementById(id);
const token = document.querySelector('meta[name=bridge-session]').content;
let reloadingSession = false;

function clearReloadMark() {
  try {
    if (window.name?.startsWith('magpie-mobile-reload:')) window.name = '';
  } catch { /* ignore */ }
}

function recoverSession() {
  if (reloadingSession) return true;
  let lastReload = 0;
  try {
    const match = /^magpie-mobile-reload:(\d+)$/.exec(window.name || '');
    if (match) lastReload = Number(match[1]);
  } catch { /* ignore */ }
  if (Date.now() - lastReload < 4000) return false;
  reloadingSession = true;
  try { window.name = `magpie-mobile-reload:${Date.now()}`; } catch { /* ignore */ }
  try {
    const next = new URL(location.href);
    if (typeof view === 'string' && view !== 'chooser' && Object.hasOwn(views, view)) next.searchParams.set('view', view);
    else next.searchParams.delete('view');
    location.replace(next.href);
  } catch {
    location.reload();
  }
  return true;
}

async function api(path, data, { recover = true } = {}) {
  let response;
  try {
    response = await fetch(`api/${path}`, {
      method: data ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { 'X-Magpie-Bridge': token, ...(data && { 'Content-Type': 'application/json' }) },
      ...(data ? { body: JSON.stringify(data) } : { signal: AbortSignal.timeout(5000) }),
    });
  } catch {
    throw new Error('暂时无法连接本机服务，请稍后重试。');
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error('本机服务返回了无法识别的响应。');
  }
  if (!response.ok && !(path === 'transport' && response.status === 409 && body?.confirm === true)) {
    const error = new Error(body?.error || '操作未完成，请稍后重试。');
    error.status = response.status;
    error.code = body?.code;
    if (response.status === 403 && (body?.code === 'SESSION_EXPIRED' || !body?.code)) {
      error.code = 'SESSION_EXPIRED';
      if (recover && recoverSession()) error.recovering = true;
    }
    throw error;
  }
  clearReloadMark();
  return body;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function feedback(node, tone, title = '', detail = '') {
  if (node.dataset.tone === tone && node.textContent === title + detail) return;
  node.dataset.tone = tone;
  node.replaceChildren();
  if (title) node.append(element('strong', '', title));
  if (detail) node.append(element('span', '', detail));
}

function dateTime(value) {
  const date = new Date(value);
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// Device authorization and relay reachability have separate lifetimes.
let bindingState;
let bindingRequest;
let bindingReachable = false;
let deviceListKey;
let pair;
let pairGeneration = 0;
let qrActionLabel = '';
let creating = false;
let removing;
let confirmOpener;
let unbinding = false;
let mode = 'official';
let draftEdited = false;
let transportBusy = false;
let confirmDraft;
const modeButtons = [...$('transport-mode').querySelectorAll('button')];
const transportFields = [...document.querySelectorAll('[data-transport]')];
const transportInputs = ['official-key', 'vps-url', 'lan-host', 'lan-port'].map($);
const gib = bytes => (bytes / 1024 ** 3).toFixed(1);

function relayLabel(data) {
  const { mode, host, quota } = data.transport;
  const label = mode === 'official' ? '官方' : mode === 'lan' ? `局域网 · ${host}` : `自建 · ${host}`;
  return data.connected && quota ? `${label} · 余 ${gib(Math.max(0, quota.quotaBytes - quota.usedBytes))} GiB` : label;
}

function routeKey({ mode, host, vpsUrl, lanPort }) {
  return mode === 'vps' ? vpsUrl : mode === 'lan' ? `lan:${host}:${lanPort}` : 'official';
}

function renderTransport() {
  const config = bindingState?.transport;
  if (config) {
    if (!draftEdited) {
      mode = config.mode;
      $('vps-url').value = config.vpsUrl || '';
      $('lan-port').value = config.lanPort;
    }
    const select = $('lan-host');
    const selected = draftEdited ? select.value : config.lanHost;
    const options = config.lanHosts.length ? config.lanHosts : [''];
    if (JSON.stringify(Array.from(select.options, option => option.value)) !== JSON.stringify(options)) {
      select.replaceChildren(...options.map(host => new Option(host || '未发现局域网 IPv4', host)));
    }
    select.value = options.includes(selected) ? selected : options[0];
    $('official-key').placeholder = config.hasOfficialKey ? '已保存 · 留空保留当前 KEY' : '输入官方 KEY';
    const quota = config.quota;
    $('official-quota').hidden = !bindingReachable || !bindingState.connected || !quota;
    if (quota) {
      $('official-usage').textContent = `已用 ${gib(quota.usedBytes)} / ${gib(quota.quotaBytes)} GiB`;
      $('official-progress').max = quota.quotaBytes;
      $('official-progress').value = quota.usedBytes;
    }
  }
  for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  for (const field of transportFields) field.hidden = field.dataset.transport !== mode;
  const disabled = transportBusy || !bindingReachable;
  for (const input of [...modeButtons, ...transportInputs, $('vps-probe'), $('transport-save')]) input.disabled = disabled;
}

function editTransport() {
  draftEdited = true;
  feedback($('message'), 'neutral');
  renderTransport();
}

function transportDraft() {
  if (mode === 'official') return { mode, officialKey: $('official-key').value.trim() };
  if (mode === 'vps') return { mode, vpsUrl: $('vps-url').value.trim() };
  return { mode, lanHost: $('lan-host').value || undefined, lanPort: $('lan-port').valueAsNumber };
}

async function saveTransport(draft) {
  if (!bindingReachable || transportBusy) return;
  transportBusy = true;
  feedback($('message'), 'neutral', '正在保存…');
  renderTransport();
  try {
    const result = await api('transport', draft);
    if (result.confirm) {
      confirmDraft = draft;
      feedback($('message'), 'neutral');
      $('transport-confirm').showModal();
      return;
    }
    await bindingRequest;
    bindingState = result.status;
    draftEdited = false;
    $('official-key').value = '';
    if (result.reconnected) {
      pairGeneration++;
      clearPair('正在等待中继连接', '连接后可生成新的二维码。');
    }
    feedback($('message'), 'success', '连接方式已保存', result.switched ? '请在手机上重新扫码绑定。' : '');
    await refreshBinding();
  } catch (error) {
    feedback($('message'), 'danger', '保存失败', error.message);
  } finally {
    transportBusy = false;
    renderTransport();
  }
}

for (const button of modeButtons) button.addEventListener('click', () => { mode = button.dataset.mode; editTransport(); });
for (const input of transportInputs) input.addEventListener('input', editTransport);
$('transport-save').addEventListener('click', () => void saveTransport(transportDraft()));
$('transport-cancel').addEventListener('click', () => $('transport-confirm').close());
$('transport-confirm').addEventListener('close', () => { confirmDraft = undefined; $('transport-save').focus(); });
$('transport-disconnect').addEventListener('click', () => {
  const draft = confirmDraft;
  $('transport-confirm').close();
  if (draft) void saveTransport({ ...draft, confirmed: true });
});
$('vps-probe').addEventListener('click', async () => {
  if (transportBusy || !bindingReachable) return;
  transportBusy = true;
  feedback($('message'), 'neutral', '正在测活…');
  const draft = transportDraft();
  renderTransport();
  try {
    await api('transport/probe', draft);
    feedback($('message'), 'success', '中继测活通过');
  } catch (error) {
    feedback($('message'), 'danger', '测活失败', error.message);
  } finally {
    transportBusy = false;
    renderTransport();
  }
});

function syncPairActions() {
  const canCreate = !creating && bindingReachable && Boolean(bindingState?.connected);
  $('pair-controls').hidden = !pair;
  $('refresh').disabled = !canCreate;
  $('qr-action').hidden = Boolean(pair) || !qrActionLabel || !canCreate;
  $('qr-action').disabled = !canCreate;
  if (qrActionLabel) $('qr-action-label').textContent = qrActionLabel;
}

function clearPair(title, detail, { action = '', tone = 'neutral', symbol = 'qr', spinning = false } = {}) {
  pair = undefined;
  qrActionLabel = action;
  $('qr').removeAttribute('src');
  $('qr').hidden = true;
  const placeholder = $('qr-placeholder');
  placeholder.hidden = false;
  placeholder.dataset.tone = tone;
  placeholder.classList.toggle('is-loading', spinning);
  $('qr-placeholder-symbol').setAttribute('href', `#icon-${symbol}`);
  $('qr-placeholder-text').textContent = title;
  $('qr-placeholder-detail').textContent = detail;
  $('qr-placeholder-detail').hidden = !detail;
  $('expires').hidden = true;
  $('expires').textContent = '';
  $('qr-progress').hidden = true;
  const restoreFocus = [$('refresh'), $('copy'), $('pair-link')].includes(document.activeElement);
  $('copy').hidden = true;
  $('copy').textContent = '复制配对链接';
  $('pair-link-field').hidden = true;
  $('pair-link').value = '';
  feedback($('pair-feedback'), 'neutral');
  syncPairActions();
  if (restoreFocus) (!$('qr-action').hidden ? $('qr-action') : $('view-title')).focus();
}

function formatCountdown(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  if (!minutes) return `${secs} 秒`;
  return secs ? `${minutes} 分 ${secs} 秒` : `${minutes} 分钟`;
}

function updateCountdown() {
  if (!pair) return;
  const remaining = (Date.parse(pair.expiresAt) - Date.now()) / 1000;
  if (remaining <= 0) {
    clearPair('二维码已过期', '刷新后可用手机扫码或复制链接', { action: '重新生成二维码', tone: 'warning', symbol: 'clock' });
    return;
  }
  $('expires').textContent = `剩余 ${formatCountdown(remaining)}，二维码仅可使用一次。`;
  $('qr-progress').value = remaining;
}

async function createPair() {
  if (creating || !bindingReachable || !bindingState.connected) return;
  creating = true;
  const generation = pairGeneration;
  clearPair('正在生成二维码', '请稍候…', { tone: 'primary', symbol: 'refresh', spinning: true });
  try {
    const invitation = await api('pair/create', {});
    if (!bindingReachable || !bindingState.connected || generation !== pairGeneration) return;
    pair = invitation;
    qrActionLabel = '';
    $('qr').src = pair.qr;
    $('qr').hidden = false;
    $('qr-placeholder').hidden = true;
    $('qr-progress').max = Math.max(1, Math.ceil((Date.parse(pair.expiresAt) - Date.now()) / 1000));
    $('qr-progress').hidden = false;
    $('expires').hidden = false;
    $('copy').hidden = false;
    updateCountdown();
  } catch (error) {
    clearPair('生成失败', error.message || '连接恢复后，可重新生成配对二维码。', { action: '重新生成二维码', tone: 'danger', symbol: 'alert' });
  } finally {
    creating = false;
    syncPairActions();
  }
}

function renderDevices() {
  const devices = bindingState?.devices;
  const key = JSON.stringify([devices, bindingReachable]);
  if (deviceListKey === key) return;
  deviceListKey = key;
  const title = $('device-title');
  const root = $('devices');
  const previous = document.activeElement?.dataset.device;
  const prefix = bindingReachable || !devices ? '已授权移动设备' : '上次同步的设备';
  title.textContent = devices ? `${prefix}（${devices.length}）` : prefix;
  if (!devices?.length) {
    root.replaceChildren(element('p', 'empty', devices && bindingReachable ? '还没有已绑定的设备。使用手机扫码即可添加。'
      : '等待绑定服务返回授权设备。'));
    if (previous) title.focus();
    return;
  }
  const rows = devices.map(device => {
    const row = element('div', 'device');
    const mark = element('span', 'icon-box');
    mark.append(icon('phone'));
    const meta = element('div', 'device-meta');
    const state = element('small', 'badge', !bindingReachable ? '待同步' : device.online ? '在线' : '离线');
    state.dataset.tone = bindingReachable && device.online ? 'success' : 'neutral';
    meta.append(element('strong', '', device.deviceName), state);
    if (!device.online || !bindingReachable) meta.append(element('small', '', `上次活跃 ${dateTime(device.lastSeenAt)}`));
    const button = element('button', 'link', '解绑');
    button.type = 'button';
    button.dataset.device = device.mobileId;
    button.setAttribute('aria-label', `解绑 ${device.deviceName}`);
    button.disabled = !bindingReachable;
    button.addEventListener('click', () => {
      removing = device;
      confirmOpener = device.mobileId;
      $('confirm-name').textContent = device.deviceName;
      $('confirm-host').textContent = bindingState.hostname;
      $('confirm-remove').textContent = '确认解绑';
      feedback($('confirm-feedback'), 'neutral');
      $('confirm').showModal();
    });
    row.append(mark, meta, button);
    return row;
  });
  root.replaceChildren(...rows);
  if (previous && !$('confirm').open) {
    const current = [...root.querySelectorAll('button')].find(button => button.dataset.device === previous && !button.disabled);
    (current ?? title).focus({ preventScroll: true });
  }
}

async function loadBinding() {
  try {
    const data = await api('status');
    const wasOnline = bindingReachable && bindingState?.connected;
    const routeChanged = bindingState && routeKey(data.transport) !== routeKey(bindingState.transport);
    const hasNewDevice = bindingState && data.devices.some(device => !bindingState.devices.some(prior => prior.mobileId === device.mobileId));
    bindingReachable = true;
    bindingState = data;
    $('hostname').hidden = false;
    $('hostname').textContent = data.hostname;
    $('relay-label').textContent = data.connected ? `已连接 · ${relayLabel(data)}` : `等待连接 · ${relayLabel(data)}`;
    $('relay').dataset.tone = data.connected ? 'success' : 'warning';
    feedback($('binding-status'), data.connected && !data.issue ? 'success' : 'warning',
      data.connected ? '已连接加密中继' : '暂时无法连接中继', data.issue || relayLabel(data));
    if (routeChanged) {
      pairGeneration++;
      clearPair('连接方式已更新', '请使用当前中继的二维码。');
    }
    if (!data.connected) {
      clearPair('暂时无法生成二维码', '中继恢复连接后即可继续配对。', { tone: 'warning', symbol: 'alert' });
    } else if (pair && hasNewDevice) {
      clearPair('手机已绑定', '可在已授权移动设备中查看状态。', { action: '生成新二维码', tone: 'success', symbol: 'check' });
    } else if (!wasOnline || routeChanged) {
      void createPair();
    }
  } catch (error) {
    if (error?.recovering) return;
    bindingReachable = false;
    if (error?.code === 'SESSION_EXPIRED') {
      $('relay-label').textContent = '会话已更新';
      $('relay').dataset.tone = 'warning';
      feedback($('binding-status'), 'warning', '绑定页会话已失效', '请重新打开 Magpie 的「移动端操控」页以刷新会话。');
      clearPair('暂时无法生成二维码', '刷新绑定页后即可重新生成。', { tone: 'warning', symbol: 'alert' });
    } else {
      $('relay-label').textContent = '本机服务未响应';
      $('relay').dataset.tone = 'warning';
      feedback($('binding-status'), 'warning', '绑定服务暂时没有响应', '请确认 Magpie 网关正在运行。页面会自动重试。');
      clearPair('暂时无法生成二维码', '等待绑定服务恢复。', { tone: 'warning', symbol: 'alert' });
    }
  }
  syncPairActions();
  renderDevices();
  renderTransport();
  $('confirm-remove').disabled = !bindingReachable || unbinding;
}

function refreshBinding() {
  bindingRequest ??= loadBinding().finally(() => { bindingRequest = undefined; });
  return bindingRequest;
}

$('refresh').addEventListener('click', createPair);
$('qr-action').addEventListener('click', createPair);
$('copy').addEventListener('click', async () => {
  const invitation = pair;
  if (!invitation) return;
  const link = $('pair-link');
  const selectLink = () => { link.focus(); link.select(); };
  if (!$('pair-link-field').hidden) return selectLink();
  try {
    await navigator.clipboard.writeText(invitation.uri);
    if (invitation === pair) feedback($('pair-feedback'), 'success', '已复制配对链接', '请在有效期内粘贴到手机 App。');
  } catch {
    if (invitation !== pair) return;
    link.value = invitation.uri;
    $('pair-link-field').hidden = false;
    $('copy').textContent = '选中配对链接';
    selectLink();
    feedback($('pair-feedback'), 'warning', '无法直接写入剪贴板', '配对链接已选中，按 ⌘C 手动复制。');
  }
});
const closeConfirm = () => { if (!unbinding) $('confirm').close(); };
$('confirm-cancel').addEventListener('click', closeConfirm);
$('confirm-close').addEventListener('click', closeConfirm);
$('confirm').addEventListener('click', event => { if (event.target === $('confirm')) closeConfirm(); });
$('confirm').addEventListener('cancel', event => { if (unbinding) event.preventDefault(); });
$('confirm').addEventListener('close', () => {
  const openerId = confirmOpener;
  removing = undefined;
  confirmOpener = undefined;
  if (openerId) {
    const opener = [...$('devices').querySelectorAll('button')].find(button => button.dataset.device === openerId && !button.disabled);
    opener?.focus({ preventScroll: true });
  }
});
$('confirm-remove').addEventListener('click', async () => {
  if (!removing || unbinding || !bindingReachable) return;
  const { mobileId, deviceName } = removing;
  unbinding = true;
  $('confirm-remove').disabled = true;
  $('confirm-remove').textContent = '正在解绑…';
  $('confirm-cancel').disabled = true;
  $('confirm-close').disabled = true;
  feedback($('confirm-feedback'), 'neutral', '正在解除授权…');
  try {
    await api('device/unbind', { mobileId });
    await bindingRequest;
    await refreshBinding();
    feedback($('device-feedback'), 'success', '已解绑', deviceName);
    confirmOpener = undefined;
    $('confirm').close();
    $('device-title').focus({ preventScroll: true });
  } catch (error) {
    feedback($('confirm-feedback'), 'danger', '解绑失败', error.message);
  } finally {
    unbinding = false;
    $('confirm-remove').textContent = '确认解绑';
    $('confirm-cancel').disabled = false;
    $('confirm-close').disabled = false;
    $('confirm-remove').disabled = !bindingReachable;
  }
});

const views = {
  binding: ['设备绑定', '使用手机 App 扫码，授权后通过加密连接管理这台 Mac。'],
  bot: ['Bot 管家', '配置回答使用的模型和账号，管理这台 Mac 的巡检提醒。'],
  chat: ['与管家聊', ''],
  fallback: ['备用模型配置', '为主模型不可用时准备独立的模型和账号。'],
  rules: ['提醒设置', '选择要跟踪的巡检事件，以及是否通过 Mac 系统通知。'],
  thresholds: ['自定义提醒阈值', '调整提醒条件后，统一保存本次更改。'],
  records: ['巡检记录', '按记录时间查看检测到的问题和处理状态。'],
};
const panels = [...document.querySelectorAll('[data-panel]')];
let view = 'binding';
let returnView = 'bot';
let chooser;

function showView(next, focus) {
  if (next === 'chooser') {
    $('view-title').textContent = chooser.kind === 'model' ? `选择${slotLabel[chooser.slot]}` : '选择固定账号';
    $('view-description').textContent = chooser.kind === 'model' ? '按名称或供应商查找，选择后返回配置。' : '使用供应商号池，或为当前模型指定账号。';
  } else {
    if (next === 'thresholds' && view !== next) returnView = view === 'rules' ? 'rules' : 'bot';
    [$('view-title').textContent, $('view-description').textContent] = views[next];
  }
  view = next;
  document.body.dataset.view = view;
  $('view-description').hidden = view === 'chat';
  try {
    const url = new URL(location.href);
    if (view === 'chat') url.searchParams.set('view', 'chat');
    else if (url.searchParams.get('view') === 'chat') {
      url.searchParams.delete('view');
      url.searchParams.delete('chat');
    }
    if (url.href !== location.href) history.replaceState(null, '', url);
  } catch { /* Embedded pages may restrict history. */ }
  for (const panel of panels) panel.hidden = panel.dataset.panel !== view;
  $('bot-service-status').hidden = view === 'binding' || view === 'chat';
  $('view-back').hidden = view === 'binding' || view === 'bot';
  $('view-back').querySelector('span').textContent = view === 'chooser' ? '返回模型配置' : view === 'thresholds' && returnView === 'rules' ? '返回提醒设置' : '返回管家';
  for (const button of document.querySelectorAll('.nav [data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else if (button.dataset.view === 'bot' && view !== 'binding') button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  (focus ?? $('view-title')).focus({ preventScroll: true });
  document.dispatchEvent(new CustomEvent('magpie-view-changed', { detail: view }));
  if (view !== 'binding' && view !== 'chat') void refreshBot();
}

for (const button of document.querySelectorAll('button[data-view]')) {
  button.addEventListener('click', () => showView(button.dataset.view));
}
$('view-back').addEventListener('click', () => {
  if (view === 'chooser') closeChooser();
  else showView(view === 'thresholds' ? returnView : 'bot');
});

const slotLabel = { primary: '主模型', fallback: '备用模型' };
const slots = Object.keys(slotLabel);
const slotControls = new Map();
const drafts = new Map();
const busySlots = new Map();
const poolLabel = '由供应商号池选择';

let botState;
let botPolling = false;
let modelsById = new Map();
let modelCatalogKey;

function savedTarget(slot) {
  return { model: botState?.config[`${slot}Model`] || '', accountPin: botState?.config[`${slot}AccountPin`] || '' };
}

function describeTarget({ model, accountPin }) {
  const entry = modelsById.get(model);
  const account = entry?.accounts.find(item => item.accountPin === accountPin);
  return {
    name: model ? model.slice(model.indexOf('/') + 1) : '未选择',
    provider: entry?.providerName ?? (model ? model.split('/')[0] : '未选择'),
    account: account?.displayLabel ?? (accountPin ? '原账号暂不可用' : poolLabel),
    modelMissing: Boolean(model && !entry),
    accountMissing: Boolean(accountPin && !account),
    entry,
  };
}

function renderSlot(slot) {
  const controls = slotControls.get(slot);
  const saved = savedTarget(slot);
  const draft = drafts.get(slot);
  const target = draft ?? saved;
  const { name, provider, account, modelMissing, accountMissing } = describeTarget(target);
  const activity = busySlots.get(slot);
  const busy = Boolean(activity);
  const label = slotLabel[slot];
  controls['model-name'].textContent = target.model ? `${name}${modelMissing ? '（暂不可用）' : ''}` : `选择${label}`;
  controls['model-detail'].textContent = target.model ? (modelMissing ? target.model : provider) : '从 Mac 已接入的供应商中选择';
  controls['account-name'].textContent = target.model ? account : '固定账号';
  controls['account-detail'].textContent = !target.model ? '先选择模型' : target.accountPin ? '固定账号' : '按供应商现有策略分配';
  controls.model.toggleAttribute('data-changed', Boolean(draft && target.model !== saved.model));
  controls.account.toggleAttribute('data-changed', Boolean(draft && target.accountPin !== saved.accountPin));
  controls.model.setAttribute('aria-label', target.model ? `选择${label}，${controls['model-name'].textContent}` : `选择${label}`);
  controls.account.setAttribute('aria-label', target.model ? `${label}固定账号，${account}` : `${label}固定账号`);
  controls.model.disabled = !botState || busy;
  controls.account.disabled = busy || !target.model || modelMissing;
  controls.test.disabled = busy || !target.model;
  controls.save.disabled = busy || !draft || modelMissing || accountMissing;
  controls.test.querySelector('span').textContent = activity === 'test' ? '正在测试…' : '测试连接';
  controls.save.textContent = activity === 'save' ? '正在保存…' : draft && !draft.model ? '保存清除' : `保存${label}`;
  controls.discard.hidden = !draft;
  controls.discard.disabled = busy;
  controls.hint.hidden = slot !== 'primary' || !botState || Boolean(target.model || draft);
  const savedInfo = describeTarget(saved);
  feedback(controls.draft, 'warning', draft ? (!target.model ? `正在清除${label}` : '有未保存的更改') : '',
    draft ? (!target.model
      ? `保存后会清除模型和固定账号。当前生效：${savedInfo.name}。`
      : `当前生效：${savedInfo.name}${saved.model ? ` · ${savedInfo.account}` : ''}。保存后应用本次选择。`) : '');
  feedback(controls.unavailable, 'warning', modelMissing || accountMissing ? (draft ? '候选配置暂不可用' : '已保存的配置暂不可用') : '',
    modelMissing ? '原模型仍保留。请检查 Mac 的供应商状态，或重新选择模型。'
      : accountMissing ? '原账号仍保留。请检查账号状态，或重新选择账号。' : '');
}

async function runSlot(slot, action) {
  const controls = slotControls.get(slot);
  if (controls[action].disabled) return;
  const testing = action === 'test';
  const target = drafts.get(slot) ?? savedTarget(slot);
  const { model, accountPin } = target;
  const { name, account } = describeTarget(target);
  busySlots.set(slot, action);
  renderSlot(slot);
  feedback(controls.feedback, 'neutral', testing ? '正在测试连接…' : '正在保存…');
  try {
    if (testing) {
      const result = await api('bot/self-test', { slot, target: { model, ...(accountPin && { accountPin }) } });
      feedback(controls.feedback, result.ok ? 'success' : 'danger', result.ok ? '连接正常' : '测试连接失败',
        result.ok ? `${name} · ${account} · ${result.latencyMs} ms · ${dateTime(Date.now())}` : result.errorText);
    } else {
      const state = await api('bot/config', { [`${slot}Model`]: model || null, [`${slot}AccountPin`]: accountPin || null });
      drafts.delete(slot);
      renderBot(state);
      feedback(controls.feedback, 'success', model ? `已保存${slotLabel[slot]}` : `已清除${slotLabel[slot]}和固定账号`);
    }
  } catch (error) {
    feedback(controls.feedback, 'danger', testing ? '测试连接失败' : '保存失败', error.message);
  } finally {
    busySlots.delete(slot);
    renderSlot(slot);
  }
}

for (const slot of slots) {
  const root = $(`bot-${slot}`);
  root.append($('slot-template').content.cloneNode(true));
  const controls = Object.fromEntries([...root.querySelectorAll('[data-slot]')].map(node => [node.dataset.slot, node]));
  slotControls.set(slot, controls);
  controls.title.textContent = `${slotLabel[slot]}配置`;
  controls.model.addEventListener('click', () => openChooser(slot, 'model'));
  controls.account.addEventListener('click', () => openChooser(slot, 'account'));
  for (const action of ['test', 'save']) controls[action].addEventListener('click', () => void runSlot(slot, action));
  controls.discard.addEventListener('click', () => {
    drafts.delete(slot);
    feedback(controls.feedback, 'neutral');
    renderSlot(slot);
    controls.model.focus();
  });
  renderSlot(slot);
}

const modelPage = 80;

function openChooser(slot, kind) {
  chooser = { slot, kind, limit: modelPage };
  $('model-search').value = '';
  renderChooser();
  showView('chooser', kind === 'model' ? $('model-search') : undefined);
}

function closeChooser() {
  const { slot, kind } = chooser;
  chooser = undefined;
  showView(slot === 'primary' ? 'bot' : 'fallback', slotControls.get(slot)[kind]);
}

function chooseTarget(target) {
  const { slot } = chooser;
  const saved = savedTarget(slot);
  if (target.model === saved.model && target.accountPin === saved.accountPin) drafts.delete(slot);
  else drafts.set(slot, target);
  feedback(slotControls.get(slot).feedback, 'neutral');
  renderSlot(slot);
  closeChooser();
}

function choice(mark, title, description, selected, choose) {
  const button = element('button', 'choice');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(selected));
  const leading = element('span', 'icon-box');
  leading.append(icon(mark));
  const label = element('span', 'choice-copy');
  label.append(element('strong', '', title), element('small', '', description));
  const indicator = element('span', 'selection-mark');
  indicator.append(icon('check'));
  button.append(leading, label, indicator);
  button.addEventListener('click', choose);
  return button;
}

function renderChooser() {
  const { slot, kind, limit } = chooser;
  const target = drafts.get(slot) ?? savedTarget(slot);
  const { name, provider, account, modelMissing, accountMissing, entry } = describeTarget(target);
  const modelPicker = kind === 'model';
  $('chooser-list-title').textContent = modelPicker ? '可选模型' : '可选账号';
  $('model-search-field').hidden = !modelPicker;
  $('chooser-clear').hidden = !modelPicker || !target.model;
  $('chooser-clear').textContent = `清除${slotLabel[slot]}`;
  $('chooser-model').textContent = modelMissing ? `${name}（暂不可用）` : name;
  $('chooser-provider').textContent = provider;
  $('chooser-account').textContent = target.model ? account : '未选择';
  const unavailable = modelMissing || accountMissing;
  feedback($('chooser-help'), unavailable ? 'warning' : 'primary',
    unavailable ? '原配置暂不可用' : modelPicker ? '切换模型时会重新选择账号' : '账号与模型关联',
    unavailable ? '可以重新选择。当前保存的配置会保留到下次保存。'
      : modelPicker ? '选中其他模型后，默认由该模型的供应商号池选择账号。' : '返回配置后，可先测试连接，再保存本次选择。');

  const list = $('chooser-list');
  $('chooser-more').hidden = true;
  if (!modelPicker) {
    list.replaceChildren(choice('stack', poolLabel, '按供应商现有策略分配账号', !target.accountPin,
      () => chooseTarget({ ...target, accountPin: '' })));
    if (entry) for (const item of entry.accounts) {
      list.append(choice('user', item.displayLabel, '固定使用此账号', target.accountPin === item.accountPin,
        () => chooseTarget({ ...target, accountPin: item.accountPin })));
    }
    return;
  }

  const terms = $('model-search').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = botState.models.filter(item => terms.every(term => `${item.id} ${item.providerName}`.toLowerCase().includes(term)));
  const groups = new Map();
  for (const item of matches.slice(0, limit)) {
    const providerId = item.id.split('/')[0];
    if (!groups.has(providerId)) {
      const group = element('section', 'choice-list choice-group');
      group.append(element('h3', '', item.providerName));
      groups.set(providerId, group);
    }
    const short = item.id.slice(item.id.indexOf('/') + 1);
    groups.get(providerId).append(choice('chip', short, item.id, item.id === target.model,
      () => chooseTarget(item.id === target.model ? target : { model: item.id, accountPin: '' })));
  }
  list.replaceChildren(...groups.values());
  if (!matches.length) list.append(element('p', 'empty', terms.length ? '没有匹配的模型，请尝试其他关键词。' : 'Mac 暂无可用模型。请检查已接入的供应商。'));
  $('chooser-more').hidden = matches.length <= limit;
  $('chooser-more').textContent = `显示更多模型（剩余 ${Math.max(0, matches.length - limit)}）`;
}

$('model-search').addEventListener('input', () => { chooser.limit = modelPage; renderChooser(); });
$('chooser-more').addEventListener('click', () => { chooser.limit += modelPage; renderChooser(); });
$('chooser-clear').addEventListener('click', () => chooseTarget({ model: '', accountPin: '' }));

const botRules = [
  ['cooldownAlert', '席位冷却', '账号因限流或服务异常进入冷却时提醒。'],
  ['quotaLowAlert', '额度预警', '额度用量达到预警阈值或耗尽时提醒。'],
  ['resetWasteAlert', '窗口临近重置', '额度窗口快重置且余量较多时提醒。'],
  ['expiryAlert', '登录及重置卡到期', '登录过期或重置卡临近到期时提醒。'],
  ['checkinAlert', '漏签与签到失败', '超过提醒时间仍未签到，或签到失败时提醒。'],
  ['macSystemNotify', 'Mac 系统通知', '将巡检提醒同时发送为 Mac 系统通知。'],
];
const botThresholds = [
  ['quotaLowThreshold', '额度预警，已用达到', '%', 0, 100, 'any', 'quota'],
  ['resetLeadMinutes', '窗口重置剩余不足', '分钟', 1, 1440, 1, 'quota'],
  ['resetUnderusedMax', '临期提示，已用低于', '%', 0, 100, 'any', 'quota'],
  ['resetCardLeadHours', '重置卡到期剩余不足', '小时', 1, 168, 1, 'schedule'],
  ['checkinRemindHour', '漏签提醒时间', '北京时间整点', 0, 23, 1, 'schedule'],
];
const switches = new Map([['enabled', $('bot-enabled')]]);
const pendingSwitches = new Set();
const thresholdInputs = new Map();
const thresholdEdits = new Set();
let thresholdsSaving = false;

function ruleValue(name) {
  return botState.config.rules[name] ?? botState.config[name];
}

async function saveSwitch(name, status, patch) {
  const input = switches.get(name);
  pendingSwitches.add(name);
  input.disabled = true;
  feedback(status, 'neutral', '正在保存…');
  try {
    renderBot(await api('bot/config', patch));
    feedback(status, 'success', '已保存');
  } catch (error) {
    if (!error?.recovering) feedback(status, 'danger', '保存失败，已恢复原值', error.message);
  } finally {
    pendingSwitches.delete(name);
    input.checked = ruleValue(name);
    input.disabled = false;
  }
}

for (const [name, label, description] of botRules) {
  const group = element('div', 'rule');
  const row = element('label', 'switch-row');
  const copy = element('span', 'choice-copy');
  copy.append(element('strong', '', label), element('small', '', description));
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = `bot-rule-${name}`;
  input.setAttribute('role', 'switch');
  const status = element('div', 'feedback');
  status.id = `${input.id}-status`;
  status.role = 'status';
  input.setAttribute('aria-describedby', status.id);
  input.disabled = true;
  row.append(copy, input);
  group.append(row, status);
  $('bot-rules').append(group);
  switches.set(name, input);
  input.addEventListener('change', () => void saveSwitch(name, status,
    name === 'macSystemNotify' ? { macSystemNotify: input.checked } : { rules: { [name]: input.checked } }));
}
$('bot-enabled').addEventListener('change', () => void saveSwitch('enabled', $('bot-enabled-status'), { enabled: $('bot-enabled').checked }));

for (const [name, caption, unit, min, max, step, group] of botThresholds) {
  const row = element('div', 'field');
  const heading = element('div', 'field-label');
  const label = element('label', '', caption);
  const input = document.createElement('input');
  input.id = `bot-rule-${name}`;
  label.htmlFor = input.id;
  input.type = 'number';
  input.min = min;
  input.max = max;
  input.step = step;
  input.required = true;
  input.disabled = true;
  const help = element('small', '', `${min}–${max}${step === 1 ? '，请输入整数' : ''}`);
  const error = element('small', 'field-error');
  help.id = `${input.id}-help`;
  error.id = `${input.id}-error`;
  error.hidden = true;
  input.setAttribute('aria-describedby', `${help.id} ${error.id}`);
  heading.append(label, element('small', '', unit));
  row.append(heading, input, help, error);
  $(`threshold-${group}`).append(row);
  thresholdInputs.set(name, { input, error, range: help.textContent });
  input.addEventListener('input', () => {
    if (input.validity.valid && input.valueAsNumber === ruleValue(name)) thresholdEdits.delete(name);
    else thresholdEdits.add(name);
    input.removeAttribute('aria-invalid');
    error.hidden = true;
    feedback($('bot-thresholds-status'), thresholdEdits.size ? 'warning' : 'neutral', thresholdEdits.size ? '有未保存的更改' : '');
    updateThresholds();
  });
}

function updateThresholds() {
  for (const [name, { input }] of thresholdInputs) {
    if (botState && !thresholdEdits.has(name) && input.valueAsNumber !== ruleValue(name)) input.value = String(ruleValue(name));
    input.disabled = !botState || thresholdsSaving;
  }
  $('threshold-save').disabled = $('threshold-discard').disabled = !thresholdEdits.size || thresholdsSaving;
  $('threshold-save').textContent = thresholdsSaving ? '正在保存…' : '保存阈值';
}

$('threshold-discard').addEventListener('click', () => {
  for (const { input, error } of thresholdInputs.values()) {
    input.removeAttribute('aria-invalid');
    error.hidden = true;
  }
  thresholdEdits.clear();
  feedback($('bot-thresholds-status'), 'neutral');
  updateThresholds();
});
$('threshold-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!thresholdEdits.size || thresholdsSaving) return;
  const errors = [];
  const rules = {};
  for (const name of thresholdEdits) {
    const { input, error, range } = thresholdInputs.get(name);
    if (input.validity.valid) rules[name] = input.valueAsNumber;
    else {
      input.setAttribute('aria-invalid', 'true');
      error.textContent = `请输入有效数值，范围 ${range}。`;
      error.hidden = false;
      errors.push(input);
    }
  }
  const status = $('bot-thresholds-status');
  if (errors.length) {
    feedback(status, 'danger', '请检查提醒阈值', '修改标出的字段后再保存。');
    errors[0].focus();
    return;
  }
  thresholdsSaving = true;
  updateThresholds();
  feedback(status, 'neutral', '正在保存…');
  try {
    const state = await api('bot/config', { rules });
    thresholdEdits.clear();
    renderBot(state);
    feedback(status, 'success', '已保存提醒阈值');
  } catch (error) {
    feedback(status, 'danger', '保存失败', error.message);
  } finally {
    thresholdsSaving = false;
    updateThresholds();
  }
});

const categories = {
  cooldown: '席位冷却', quota_low: '额度预警', reset_waste: '窗口临近重置',
  account_expired: '登录已过期', reset_card_expiring: '重置卡临期', checkin_missed: '签到提醒',
};
const alertStates = { active: '待处理', handled: '已处理', recovered: '已恢复' };

function renderRecords(root, messages, empty) {
  const rows = messages.map(({ card, createdAt, context }) => {
    const row = element('article', 'record');
    const category = element('span', 'badge', categories[card.category]);
    category.dataset.tone = card.status === 'active' ? card.severity === 'info' ? 'primary' : card.severity : 'neutral';
    const meta = element('div', 'record-meta');
    const status = element('span', 'badge', alertStates[card.status]);
    status.dataset.tone = card.status === 'recovered' ? 'success' : 'neutral';
    const timestamp = element('time', 'muted', dateTime(createdAt));
    timestamp.dateTime = createdAt;
    meta.append(status, timestamp);
    row.append(category, element('h3', '', card.title), element('p', '', card.summary));
    if (context?.displayLabel && !card.title.includes(context.displayLabel)) row.append(element('small', '', context.displayLabel));
    row.append(meta);
    return row;
  });
  root.replaceChildren(...(rows.length ? rows : [element('p', 'empty', empty)]));
}

function renderBot(state) {
  if (botState && state.revision < botState.revision) return;
  const prior = botState;
  botState = state;
  const key = JSON.stringify(state.models);
  if (key === modelCatalogKey && prior?.revision === state.revision) return;
  const catalogChanged = key !== modelCatalogKey;
  if (catalogChanged) {
    modelCatalogKey = key;
    modelsById = new Map(state.models.map(model => [model.id, model]));
    if (view === 'chooser') renderChooser();
  }
  for (const [name, input] of switches) if (!pendingSwitches.has(name)) {
    input.checked = ruleValue(name);
    input.disabled = false;
  }
  updateThresholds();
  for (const slot of slots) {
    const saved = savedTarget(slot);
    const { name, modelMissing } = describeTarget(saved);
    $(`saved-${slot}`).textContent = modelMissing ? `${name}（暂不可用）` : name;
    renderSlot(slot);
  }
  $('bot-inspection').textContent = state.config.enabled ? '巡检正在运行' : '巡检已关闭';
  $('bot-fallback-summary').textContent = state.config.fallbackModel ? $('saved-fallback').textContent : '未配置备用模型';
  const enabledRules = botRules.filter(([name]) => name !== 'macSystemNotify' && ruleValue(name)).length;
  $('bot-rules-summary').textContent = `已开启 ${enabledRules} 类巡检提醒`;
  if (prior?.revision === state.revision) return;
  const alerts = state.messages.filter(message => message.card?.cardType === 'alert').slice().reverse();
  renderRecords($('bot-latest'), alerts.filter(message => message.card.status === 'active').slice(0, 3), '当前没有需要处理的事项。');
  renderRecords($('bot-records'), alerts, '暂无巡检记录。');
}

async function refreshBot() {
  if (view === 'binding' || view === 'chat' || botPolling) return;
  botPolling = true;
  const status = $('bot-service-status');
  if (!botState && !status.hasChildNodes()) feedback(status, 'neutral', '正在读取管家设置…');
  try {
    renderBot(await api('bot/state'));
    feedback(status, 'neutral');
  } catch (error) {
    if (!error?.recovering) feedback(status, 'warning', '暂时无法读取管家状态', error.message);
  } finally {
    botPolling = false;
  }
}

const initialView = new URLSearchParams(location.search).get('view');
if (initialView && initialView !== 'binding' && Object.hasOwn(views, initialView)) showView(initialView);

setInterval(updateCountdown, 250);
setInterval(refreshBinding, 1500);
setInterval(refreshBot, 700);
void refreshBinding();
