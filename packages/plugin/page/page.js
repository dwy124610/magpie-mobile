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
    next.searchParams.delete('view');
    location.replace(next.href);
  } catch {
    location.reload();
  }
  return true;
}

async function api(path, data, { recover = true, timeoutMs = data ? undefined : 5000 } = {}) {
  let response;
  const signal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
  try {
    response = await fetch(`api/${path}`, {
      method: data ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { 'X-Magpie-Bridge': token, ...(data && { 'Content-Type': 'application/json' }) },
      signal,
      ...(data ? { body: JSON.stringify(data) } : {}),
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
  if (text !== undefined && text !== '') node.textContent = text;
  return node;
}

function icon(name, className = 'icon') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function feedback(node, tone, title = '', detail = '') {
  if (!node) return;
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

function formatCountdown(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  if (!minutes) return `${secs} 秒`;
  return secs ? `${minutes} 分 ${secs} 秒` : `${minutes} 分钟`;
}

// ============================================================================
// Dual-Theme Switcher (Light / Dark / Host Auto)
// ============================================================================
const hostTheme = document.documentElement.dataset.theme || 'auto';
const themeMedia = window.matchMedia?.('(prefers-color-scheme: dark)');

function effectiveTheme() {
  const current = document.documentElement.dataset.theme || 'auto';
  if (current === 'dark' || current === 'light') return current;
  return themeMedia?.matches ? 'dark' : 'light';
}

function syncThemeToggle() {
  const dark = effectiveTheme() === 'dark';
  const btn = $('theme-toggle');
  const label = dark ? '切换到浅色模式' : '切换到深色模式';
  $('theme-toggle-icon').setAttribute('href', dark ? '#icon-sun' : '#icon-moon');
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

try {
  const saved = JSON.parse(sessionStorage.getItem('magpie-page-theme') || 'null');
  if (saved && saved.host === hostTheme && (saved.theme === 'dark' || saved.theme === 'light')) {
    document.documentElement.dataset.theme = saved.theme;
  }
} catch { /* ignore */ }
syncThemeToggle();

themeMedia?.addEventListener?.('change', syncThemeToggle);
$('theme-toggle').addEventListener('click', () => {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { sessionStorage.setItem('magpie-page-theme', JSON.stringify({ host: hostTheme, theme: next })); } catch { /* ignore */ }
  syncThemeToggle();
});

// ============================================================================
// P-M1: Binding, Transport, Pairing QR, Mobile App Download & Devices
// ============================================================================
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
let vpsNotice;
const transportEditors = { official: $('official-key'), vps: $('vps-url'), lan: $('lan-port') };
const editActions = [...document.querySelectorAll('[data-edit-for]')];
const modeButtons = [...$('transport-mode').querySelectorAll('button')];
const transportFields = [...document.querySelectorAll('[data-transport]')];
const transportInputs = ['official-key', 'vps-url', 'lan-host', 'lan-port'].map($);
const gib = bytes => (bytes / 1024 ** 3).toFixed(1);

function relayLabel(data) {
  const { selected, mode: transportMode, host, quota } = data.transport;
  if (selected === false) return '未选择连接方式';
  const label = transportMode === 'official' ? '官方中继' : transportMode === 'lan' ? `局域网 · ${host}` : `自建 · ${host}`;
  return data.connected && quota ? `${label} · ${quota.quotaBytes === Number.MAX_SAFE_INTEGER ? '不限量' : `余 ${gib(Math.max(0, quota.quotaBytes - quota.usedBytes))} GiB`}` : label;
}

function routeKey({ mode: transportMode, host, vpsUrl, lanPort }) {
  return transportMode === 'vps' ? vpsUrl : transportMode === 'lan' ? `lan:${host}:${lanPort}` : 'official';
}

function renderTransport() {
  const config = bindingState?.transport;
  const unselected = config?.selected === false;
  $('transport-opt-in').hidden = !unselected;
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
      $('official-usage').textContent = quota.quotaBytes === Number.MAX_SAFE_INTEGER ? `已用 ${gib(quota.usedBytes)} GiB · 不限量` : `已用 ${gib(quota.usedBytes)} / ${gib(quota.quotaBytes)} GiB`;
      $('official-progress').hidden = quota.quotaBytes === Number.MAX_SAFE_INTEGER;
      $('official-progress').max = quota.quotaBytes;
      $('official-progress').value = quota.usedBytes;
    }
  }
  for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  for (const field of transportFields) field.hidden = field.dataset.transport !== mode;
  const disabled = transportBusy || !bindingReachable;
  for (const input of [...modeButtons, ...transportInputs]) input.disabled = disabled;
  for (const actions of editActions) {
    actions.parentElement.toggleAttribute('data-draft', (draftEdited || unselected) && actions.dataset.editFor === mode);
    for (const button of actions.children) button.disabled = disabled;
  }
  const notice = vpsNotice ?? (!draftEdited && config?.mode === 'vps'
    ? { tone: bindingState.connected ? 'success' : 'neutral', text: [
      bindingState.connected ? '中继在线' : bindingState.issue || '正在连接中继',
      ...(config.vpsLatencyMs === undefined ? [] : [`${config.vpsLatencyMs} ms`]), '已保存',
    ].join(' · ') }
    : { tone: 'neutral', text: '保存时自动检测中继。' });
  const status = $('vps-feedback');
  status.dataset.tone = notice.tone;
  if (status.textContent !== notice.text) status.textContent = notice.text;
  $('vps-url').setAttribute('aria-invalid', String(notice.tone === 'danger'));
}

function transportMessage(tone, title, detail) {
  feedback($('message'), tone, title, detail);
  $('transport-message-row').hidden = !title;
}

function editTransport() {
  draftEdited = true;
  vpsNotice = undefined;
  transportMessage('neutral');
  renderTransport();
}

function cancelTransport() {
  draftEdited = false;
  $('official-key').value = '';
  vpsNotice = undefined;
  transportMessage('neutral');
  renderTransport();
  transportEditors[mode].focus({ preventScroll: true });
}

function transportDraft() {
  if (mode === 'official') return { mode, officialKey: $('official-key').value.trim() };
  if (mode === 'vps') return { mode, vpsUrl: $('vps-url').value.trim() };
  return { mode, lanHost: $('lan-host').value || undefined, lanPort: $('lan-port').valueAsNumber };
}

async function saveTransport(draft) {
  if (!bindingReachable || transportBusy) return;
  transportBusy = true;
  const vps = draft.mode === 'vps';
  if (vps) vpsNotice = { tone: 'neutral', text: '正在检测中继…' };
  else transportMessage('neutral', draft.mode === 'official' ? '正在验证 KEY…' : '正在保存…');
  renderTransport();
  try {
    const result = await api('transport', draft);
    if (result.confirm) {
      confirmDraft = draft;
      vpsNotice = undefined;
      transportMessage('neutral');
      $('transport-confirm').showModal();
      return;
    }
    await bindingRequest;
    bindingState = result.status;
    draftEdited = false;
    vpsNotice = undefined;
    $('official-key').value = '';
    if (result.reconnected) {
      pairGeneration++;
      clearPair('正在等待中继连接', '连接后可生成新的二维码。');
    }
    transportMessage('success', !vps ? '连接方式已保存' : result.switched ? '连接方式已切换' : '',
      result.switched ? '请在手机上重新扫码绑定。' : '');
    await refreshBinding();
  } catch (error) {
    if (vps) vpsNotice = { tone: 'danger', text: `保存失败 · ${error.message}` };
    else transportMessage('danger', '保存失败', error.message);
  } finally {
    transportBusy = false;
    renderTransport();
  }
}

for (const button of modeButtons) button.addEventListener('click', () => {
  mode = button.dataset.mode;
  editTransport();
  transportEditors[mode].focus({ preventScroll: true });
});
for (const input of transportInputs) {
  input.addEventListener('input', editTransport);
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.key !== 'Enter' && event.key !== 'Escape') return;
    if (input.tagName === 'SELECT' && event.key === 'Enter') return;
    event.preventDefault();
    if (event.key === 'Enter') void saveTransport(transportDraft());
    else cancelTransport();
  });
}
$('transport-card').addEventListener('click', event => {
  const action = event.target.closest('button[data-transport-edit]')?.dataset.transportEdit;
  if (action === 'save') void saveTransport(transportDraft());
  if (action === 'cancel') cancelTransport();
});
$('transport-cancel').addEventListener('click', () => $('transport-confirm').close());
$('transport-confirm-close').addEventListener('click', () => $('transport-confirm').close());
$('transport-confirm').addEventListener('click', event => { if (event.target === $('transport-confirm')) $('transport-confirm').close(); });
$('transport-confirm').addEventListener('close', () => { confirmDraft = undefined; transportEditors[mode].focus({ preventScroll: true }); });
$('transport-disconnect').addEventListener('click', () => {
  const draft = confirmDraft;
  $('transport-confirm').close();
  if (draft) void saveTransport({ ...draft, confirmed: true });
});

// Pairing QR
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
  $('copy').querySelector('span').textContent = '复制配对链接';
  $('pair-link-field').hidden = true;
  $('pair-link').value = '';
  feedback($('pair-feedback'), 'neutral');
  syncPairActions();
  if (restoreFocus) (!$('qr-action').hidden ? $('qr-action') : $('view-title')).focus();
}

function updateCountdown() {
  if (!pair) return;
  const remaining = (Date.parse(pair.expiresAt) - Date.now()) / 1000;
  if (remaining <= 0) {
    clearPair('二维码已过期', '刷新后可用手机扫码或复制链接', { action: '授权并生成二维码', tone: 'warning', symbol: 'clock' });
    return;
  }
  $('expires').textContent = `剩余 ${formatCountdown(remaining)} · 一次性有效`;
  $('qr-progress').value = remaining;
}

async function createPair() {
  if (creating || !bindingReachable || !bindingState.connected) return;
  creating = true;
  const generation = pairGeneration;
  clearPair('正在生成二维码', '请稍候…', { tone: 'primary', symbol: 'refresh', spinning: true });
  try {
    const invitation = await api('pair/create', { shareUsage: true });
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
    clearPair('生成失败', error.message || '连接恢复后，可重新生成配对二维码。', { action: '授权并生成二维码', tone: 'danger', symbol: 'alert' });
  } finally {
    creating = false;
    syncPairActions();
  }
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
    $('copy').querySelector('span').textContent = '选中配对链接';
    selectLink();
    feedback($('pair-feedback'), 'warning', '无法直接写入剪贴板', '配对链接已选中，请手动复制。');
  }
});

// ============================================================================
// Mobile App Download Card (GET /api/app-download, fetched once)
// ============================================================================
let appDownloadData = null;
let downloadPlatform = 'android';
const dlTabs = [$('dl-tab-android'), $('dl-tab-ios')];

function selectDownloadPlatform(platform, focusTab = false) {
  downloadPlatform = platform;
  for (const tab of dlTabs) {
    const active = tab.dataset.platform === platform;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active && focusTab) tab.focus();
  }
  if (!appDownloadData) return;
  $('dl-panel-android').hidden = platform !== 'android';
  $('dl-panel-ios').hidden = platform !== 'ios';
}

for (const tab of dlTabs) {
  tab.addEventListener('click', () => selectDownloadPlatform(tab.dataset.platform));
  tab.addEventListener('keydown', event => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = tab.dataset.platform === 'android' ? 'ios' : 'android';
      selectDownloadPlatform(next, true);
    }
  });
}

function renderAppDownload(data) {
  appDownloadData = data;
  $('dl-loading').hidden = true;
  $('dl-error').hidden = true;

  // Android view
  if (data.android.available && data.android.qr && data.android.url) {
    $('dl-android-ready').hidden = false;
    $('dl-android-empty').hidden = true;
    $('dl-android-qr').src = data.android.qr;
    $('dl-android-caption').textContent = data.android.latest ? 'Android 签名 APK' : `Android 签名 APK · v${data.version}`;
    $('dl-android-version').textContent = data.android.latest ? '最新版' : `v${data.version}`;
    try {
      $('dl-android-host').textContent = new URL(data.android.url).host;
    } catch {
      $('dl-android-host').textContent = '';
    }
    const filename = data.android.filename || 'magpie-mobile-release.apk';
    $('dl-android-file').textContent = filename;
    $('dl-android-file').hidden = !filename;
  } else {
    $('dl-android-ready').hidden = true;
    $('dl-android-empty').hidden = false;
    $('dl-android-qr').removeAttribute('src');
  }

  // iOS view
  $('dl-ios-qr').src = data.ios.qr;
  const isPublic = data.ios.mode === 'public_link' && Boolean(data.ios.publicUrl);
  const banner = $('dl-ios-banner');
  const pill = $('dl-ios-mode-pill');
  if (isPublic) {
    banner.dataset.tone = 'success';
    pill.dataset.tone = 'success';
    pill.textContent = '扫码直接安装';
    $('dl-ios-notice-text').textContent = `Magpie Mobile v${data.version} · 使用 iPhone 扫码直接安装`;
    $('dl-ios-caption').textContent = '扫码直接安装 Magpie Mobile';
    $('dl-ios-invite-steps').hidden = true;
    $('dl-ios-public-steps').hidden = false;
    $('dl-ios-copy-template').hidden = true;
    $('dl-ios-copy-public').hidden = false;
  } else {
    banner.dataset.tone = 'warning';
    pill.dataset.tone = 'warning';
    pill.textContent = 'TestFlight 邀请安装';
    $('dl-ios-notice-text').textContent = '当前仅通过 TestFlight 邀请安装（暂未上架 App Store）— 需由发布者将你的 Apple ID 加入测试组';
    $('dl-ios-caption').textContent = '扫码安装苹果官方 TestFlight';
    $('dl-ios-contact').textContent = data.ios.contactHint;
    $('dl-ios-invite-steps').hidden = false;
    $('dl-ios-public-steps').hidden = true;
    $('dl-ios-copy-template').hidden = false;
    $('dl-ios-copy-public').hidden = true;
  }

  selectDownloadPlatform(downloadPlatform);
}

async function loadAppDownload() {
  try {
    const data = await api('app-download');
    renderAppDownload(data);
  } catch (error) {
    if (error?.recovering) return;
    $('dl-loading').hidden = true;
    $('dl-error').hidden = false;
    feedback($('dl-error'), 'warning', '暂时无法加载移动端下载信息', error.message);
  }
}

async function copyWithFallback(text, { field, input, button, feedbackNode, successTitle, successDetail, buttonFallbackLabel }) {
  const selectInput = () => { input.focus(); input.select(); };
  if (!field.hidden && input.value === text) return selectInput();
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(text);
    feedback(feedbackNode, 'success', successTitle, successDetail);
  } catch {
    input.value = text;
    field.hidden = false;
    if (buttonFallbackLabel) button.querySelector('span').textContent = buttonFallbackLabel;
    selectInput();
    feedback(feedbackNode, 'warning', '无法直接写入剪贴板', '内容已选中，请手动复制。');
  }
}

$('dl-android-copy').addEventListener('click', () => {
  if (!appDownloadData?.android?.url) return;
  void copyWithFallback(appDownloadData.android.url, {
    field: $('dl-android-link-field'),
    input: $('dl-android-link'),
    button: $('dl-android-copy'),
    feedbackNode: $('dl-android-feedback'),
    successTitle: '已复制 APK 下载链接',
    successDetail: '在 Android 手机浏览器打开即可下载安装包。',
    buttonFallbackLabel: '选中下载链接',
  });
});

$('dl-ios-copy-template').addEventListener('click', () => {
  if (!appDownloadData?.ios?.requestTemplate) return;
  void copyWithFallback(appDownloadData.ios.requestTemplate, {
    field: $('dl-ios-template-field'),
    input: $('dl-ios-template-input'),
    button: $('dl-ios-copy-template'),
    feedbackNode: $('dl-ios-feedback'),
    successTitle: '已复制 TestFlight 邀请申请文案',
    successDetail: '粘贴发送给发布者并补充你的 Apple ID 邮箱即可。',
    buttonFallbackLabel: '选中申请文案',
  });
});

$('dl-ios-copy-public').addEventListener('click', () => {
  if (!appDownloadData?.ios?.publicUrl) return;
  void copyWithFallback(appDownloadData.ios.publicUrl, {
    field: $('dl-ios-template-field'),
    input: $('dl-ios-template-input'),
    button: $('dl-ios-copy-public'),
    feedbackNode: $('dl-ios-feedback'),
    successTitle: '已复制 iOS 安装链接',
    successDetail: '在 iPhone Safari 打开即可安装。',
    buttonFallbackLabel: '选中安装链接',
  });
});

// Devices List & Unbind Dialog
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
    root.replaceChildren(element('p', 'empty', devices && bindingReachable
      ? '还没有已绑定的设备，使用手机扫描上方配对码即可添加。'
      : '等待绑定服务返回授权设备…'));
    if (previous) title.focus();
    return;
  }
  const rows = devices.map(device => {
    const row = element('div', 'device');
    const mark = element('span', 'device-icon');
    mark.append(icon('phone'));
    const main = element('div', 'device-main');
    const state = element('span', 'pill');
    state.dataset.tone = bindingReachable && device.online ? 'success' : 'neutral';
    state.append(element('span', 'dot'), element('span', '', !bindingReachable ? '待同步' : device.online ? '在线' : '离线'));
    main.append(element('strong', '', device.deviceName), state);
    const seen = element('span', 'device-time tabular', `上次活跃 ${dateTime(device.lastSeenAt)}`);
    const button = element('button', 'btn-danger-ghost', '解绑');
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
    if (device.subscriptionAccess) {
      const access = device.subscriptionAccess;
      const options = element('div', 'action-row');
      const setting = (label, selected, shared, notifications) => {
        const control = element('button', 'btn-secondary', label);
        control.type = 'button';
        control.disabled = !bindingReachable;
        control.setAttribute('aria-pressed', String(selected));
        control.setAttribute('aria-label', `${label} · ${device.deviceName}`);
        control.addEventListener('click', async () => {
          control.disabled = true;
          try {
            await api('device/subscriptions', { mobileId: device.mobileId, shared, notifications });
            feedback($('device-feedback'), 'success', '设备授权已更新');
            await loadBinding();
          } catch (error) {
            feedback($('device-feedback'), 'danger', '授权未保存', error.message);
            control.disabled = !bindingReachable;
          }
        });
        return control;
      };
      options.append(setting('共享订阅额度', access.shared, !access.shared, false));
      if (access.shared && access.notificationsAvailable) {
        options.append(setting('允许后台通知', access.notificationsAllowed, true, !access.notificationsAllowed));
      }
      main.append(options);
    }
    row.append(mark, main, seen, button);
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
    $('hostname').textContent = data.hostname;
    $('hostname').title = data.hostname;
    const detail = relayLabel(data);
    const unselected = data.transport.selected === false;
    $('relay-label').textContent = unselected ? '未选择连接方式' : data.connected ? '中继已连接' : '等待中继';
    $('relay').dataset.tone = data.connected ? 'success' : 'warning';
    $('relay').title = `${data.connected ? '已连接' : '等待连接'} · ${detail}${data.transport?.host ? ` (${data.transport.host})` : ''}`;
    feedback($('binding-status'), data.connected && !data.issue ? 'success' : 'warning',
      unselected ? '请选择连接方式' : data.connected ? '已连接加密中继' : '暂时无法连接中继', data.issue || detail);
    if (routeChanged) {
      pairGeneration++;
      clearPair('连接方式已更新', '请使用当前中继的二维码。');
    }
    if (unselected) {
      clearPair('请先保存连接方式', '连接中继后可以生成配对码。');
    } else if (!data.connected) {
      clearPair('暂时无法生成二维码', '中继恢复连接后即可继续配对。', { tone: 'warning', symbol: 'alert' });
    } else if (pair && hasNewDevice) {
      clearPair('手机已绑定', '用新配对码绑定下一台手机。', { action: '授权另一台设备', tone: 'success', symbol: 'check' });
    } else if (!wasOnline || routeChanged) {
      clearPair('中继已连接', '确认后生成一次性配对码。', { action: '授权并生成二维码' });
    }
  } catch (error) {
    if (error?.recovering) return;
    bindingReachable = false;
    if (error?.code === 'SESSION_EXPIRED') {
      $('relay-label').textContent = '会话已更新';
      $('relay').dataset.tone = 'warning';
      $('relay').title = '绑定页会话已失效';
      feedback($('binding-status'), 'warning', '绑定页会话已失效', '请重新打开 Magpie 的「移动端操控」页以刷新会话。');
      clearPair('暂时无法生成二维码', '刷新绑定页后即可重新生成。', { tone: 'warning', symbol: 'alert' });
    } else {
      $('relay-label').textContent = '服务未响应';
      $('relay').dataset.tone = 'warning';
      $('relay').title = '本机服务未响应';
      feedback($('binding-status'), 'warning', '绑定服务暂时没有响应', '请确认 Magpie 网关正在运行，页面会自动重试。');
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
  binding: ['设备绑定', '扫码绑定这台电脑，或获取 iOS / Android 手机端。'],
  'quota-analysis': ['额度分析', '查看本机订阅剩余额度和网关用量。'],
};

function showView(next, focus = true) {
  const view = Object.hasOwn(views, next) ? next : 'binding';
  [$('view-title').textContent, $('view-description').textContent] = views[view];
  document.body.dataset.view = view;
  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== view;
  for (const item of document.querySelectorAll('button[data-view]')) {
    if (item.dataset.view === view) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  try {
    const url = new URL(location.href);
    if (view === 'binding') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    if (url.href !== location.href) history.replaceState(null, '', url);
  } catch { /* Embedded pages may restrict history. */ }
  window.scrollTo(0, 0);
  if (focus) $('view-title').focus({ preventScroll: true });
  document.dispatchEvent(new CustomEvent('magpie-view-changed', { detail: view }));
}

for (const item of document.querySelectorAll('button[data-view]')) {
  item.addEventListener('click', () => showView(item.dataset.view));
}
showView(new URLSearchParams(location.search).get('view'), false);

setInterval(updateCountdown, 250);
setInterval(refreshBinding, 1500);
void refreshBinding();
void loadAppDownload();
