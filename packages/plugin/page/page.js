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
    if (typeof view === 'string' && Object.hasOwn(views, view)) next.searchParams.set('view', view);
    else next.searchParams.delete('view');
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
    if (data && signal?.aborted) throw new Error('等待本机处理附件超时，可重试发送。');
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
  for (const input of [...modeButtons, ...transportInputs, $('relay-setup-open')]) input.disabled = disabled;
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

// Relay setup dialog
const setupDialog = $('relay-setup');
let setupMode = 'manual';
let relayCatalog = { providers: [], clis: [] };
let catalogVersion = 0;
let relayJob;
let relayJobTimer;
let relayRequestBusy = false;
let renderedJobLog = '';
const activeRelayJob = job => ['running', 'stopping'].includes(job?.state);

function relayInput() {
  return { host: $('relay-host').value.trim() };
}

function renderRelaySetup() {
  const terminal = Boolean(relayJob);
  const manual = !terminal && setupMode === 'manual';
  $('relay-setup-title').textContent = terminal ? '安装中继' : '如何配置自建中继';
  $('relay-setup-mode').hidden = terminal;
  $('relay-manual').hidden = $('relay-manual-actions').hidden = !manual;
  $('relay-agent-form').hidden = $('relay-agent-actions').hidden = manual || terminal;
  $('relay-terminal').hidden = $('relay-terminal-actions').hidden = !terminal;
  const provider = relayCatalog.providers.find(item => item.id === $('relay-provider').value);
  $('relay-provider').disabled = !relayCatalog.providers.length || relayRequestBusy;
  $('relay-model').disabled = !provider?.models.length || relayRequestBusy;
  $('relay-cli').disabled = !relayCatalog.clis.length || relayRequestBusy;
  $('relay-install').disabled = !relayInput().host || !$('relay-model').value || !$('relay-cli').value || relayRequestBusy;
  $('relay-host').disabled = relayRequestBusy;
  for (const button of $('relay-setup-mode').children) button.setAttribute('aria-pressed', String(button.dataset.setupMode === setupMode));
  if (!relayJob) return;
  const labels = {
    running: ['warning', '安装中'], stopping: ['warning', '正在终止'], stopped: ['neutral', '已终止'],
    failed: ['danger', '安装失败'], succeeded: ['success', '安装完成'],
  };
  const [tone, label] = labels[relayJob.state];
  $('relay-job-info').textContent = `${relayJob.cliName} · ${relayJob.providerName} · ${relayJob.modelName}`;
  $('relay-job-state').dataset.tone = tone;
  if ($('relay-job-state').textContent !== label) $('relay-job-state').textContent = label;
  $('relay-install-stop').hidden = !activeRelayJob(relayJob);
  $('relay-install-stop').disabled = relayRequestBusy || relayJob.state === 'stopping';
  $('relay-job-back').hidden = activeRelayJob(relayJob);
  $('relay-install-retry').hidden = !['failed', 'stopped'].includes(relayJob.state);
  $('relay-install-retry').disabled = relayRequestBusy;
  $('relay-use-address').hidden = relayJob.state !== 'succeeded';
  const signature = `${relayJob.id}:${relayJob.logs.length}`;
  if (renderedJobLog !== signature) {
    renderedJobLog = signature;
    const log = $('relay-job-log');
    const scroll = log.scrollTop;
    log.replaceChildren(...relayJob.logs.map(line => {
      const entry = element('div', '', `[${dateTime(line.at)}] ${line.text}`);
      entry.dataset.level = line.level;
      return entry;
    }));
    log.scrollTop = $('relay-autoscroll').checked ? log.scrollHeight : scroll;
  }
}

function relayOptions(id, entries, placeholder) {
  const select = $(id);
  const selected = select.value;
  select.replaceChildren(new Option(placeholder, ''), ...entries.map(entry => new Option(entry.name, entry.id)));
  if (entries.some(entry => entry.id === selected)) select.value = selected;
}

function updateRelayModels() {
  const provider = relayCatalog.providers.find(item => item.id === $('relay-provider').value);
  relayOptions('relay-model', provider?.models ?? [], '选择模型');
  renderRelaySetup();
}

async function loadRelayCatalog() {
  const version = ++catalogVersion;
  feedback($('relay-setup-feedback'), 'neutral', '正在读取供应商、模型和本地 CLI…');
  const isCurrent = () => version === catalogVersion && setupDialog.open && setupMode === 'agent' && !relayJob;
  try {
    const data = await api('relay-setup/catalog');
    if (!isCurrent()) return;
    relayCatalog = data;
    relayOptions('relay-provider', data.providers, '选择供应商');
    relayOptions('relay-cli', data.clis, '选择本地 CLI');
    if (!data.clis.length) feedback($('relay-setup-feedback'), 'warning', '未发现可用的本地 CLI');
    else if (!data.providers.length) feedback($('relay-setup-feedback'), 'warning', 'Magpie 中没有可选的工具调用模型');
    else feedback($('relay-setup-feedback'), 'neutral');
    updateRelayModels();
  } catch (error) {
    if (!isCurrent()) return;
    relayCatalog = { providers: [], clis: [] };
    relayOptions('relay-provider', [], '选择供应商');
    relayOptions('relay-cli', [], '选择本地 CLI');
    feedback($('relay-setup-feedback'), 'danger', '无法读取可用配置', error.message);
    updateRelayModels();
  }
}

function pollRelayJob() {
  clearTimeout(relayJobTimer);
  if (!setupDialog.open || !activeRelayJob(relayJob)) return;
  relayJobTimer = setTimeout(async () => {
    const current = relayJob?.id;
    try {
      const { job } = await api('relay-setup/job');
      if (!setupDialog.open || relayJob?.id !== current) return;
      if (!job || job.id !== current) {
        relayJob = undefined;
        feedback($('relay-setup-feedback'), 'warning', '安装会话已结束，请重新打开安装向导。');
      } else {
        relayJob = job;
        feedback($('relay-setup-feedback'), 'neutral');
      }
      renderRelaySetup();
    } catch (error) {
      if (!setupDialog.open || relayJob?.id !== current) return;
      feedback($('relay-setup-feedback'), 'danger', '暂时无法更新安装日志', error.message);
    }
    pollRelayJob();
  }, 700);
}

async function beginRelayInstall(input) {
  if (relayRequestBusy) return;
  relayRequestBusy = true;
  feedback($('relay-setup-feedback'), 'neutral');
  renderRelaySetup();
  try {
    const { job } = await api('relay-setup/install', input);
    relayJob = job;
    renderRelaySetup();
    $('relay-job-log').focus({ preventScroll: true });
  } catch (error) {
    feedback($('relay-setup-feedback'), 'danger', '无法启动安装', error.message);
    if (error.status === 409) await resumeRelayJob(true);
  } finally {
    relayRequestBusy = false;
    renderRelaySetup();
    pollRelayJob();
  }
}

async function resumeRelayJob(conflict = false) {
  try {
    const { job } = await api('relay-setup/job');
    if (setupDialog.open && (conflict || !relayRequestBusy && !relayJob) && activeRelayJob(job)) {
      relayJob = job;
      setupMode = 'agent';
      renderRelaySetup();
      pollRelayJob();
    }
  } catch (error) {
    if (setupDialog.open && relayJob) feedback($('relay-setup-feedback'), 'danger', '无法读取安装状态', error.message);
  }
}

$('relay-setup-open').addEventListener('click', () => {
  feedback($('relay-setup-feedback'), 'neutral');
  setupDialog.showModal();
  if (relayJob && !activeRelayJob(relayJob)) relayJob = undefined;
  renderRelaySetup();
  if (relayJob) pollRelayJob();
  else void resumeRelayJob();
  if (!relayJob && setupMode === 'agent') void loadRelayCatalog();
});
$('relay-setup-close').addEventListener('click', () => setupDialog.close());
setupDialog.addEventListener('close', () => {
  ++catalogVersion;
  clearTimeout(relayJobTimer);
});
$('relay-setup-mode').addEventListener('click', event => {
  const selected = event.target.closest('button[data-setup-mode]')?.dataset.setupMode;
  if (!selected || selected === setupMode) return;
  setupMode = selected;
  feedback($('relay-setup-feedback'), 'neutral');
  renderRelaySetup();
  if (setupMode === 'agent') void loadRelayCatalog();
});
$('relay-host').addEventListener('input', renderRelaySetup);
$('relay-provider').addEventListener('change', updateRelayModels);
$('relay-model').addEventListener('change', renderRelaySetup);
$('relay-cli').addEventListener('change', renderRelaySetup);
$('relay-install').addEventListener('click', () => {
  if ($('relay-install').disabled) return;
  void beginRelayInstall({ ...relayInput(), providerId: $('relay-provider').value, model: $('relay-model').value, cliId: $('relay-cli').value });
});
$('relay-install-stop').addEventListener('click', async () => {
  if (relayRequestBusy || relayJob?.state !== 'running') return;
  relayRequestBusy = true;
  renderRelaySetup();
  try {
    const { job } = await api('relay-setup/stop', { id: relayJob.id });
    relayJob = job;
  } catch (error) {
    feedback($('relay-setup-feedback'), 'danger', '无法终止安装', error.message);
  } finally {
    relayRequestBusy = false;
    renderRelaySetup();
    pollRelayJob();
  }
});
$('relay-job-back').addEventListener('click', () => {
  relayJob = undefined;
  feedback($('relay-setup-feedback'), 'neutral');
  renderRelaySetup();
  void loadRelayCatalog();
  $('relay-provider').focus({ preventScroll: true });
});
$('relay-install-retry').addEventListener('click', () => {
  if (!relayJob) return;
  const { host, providerId, model, cliId } = relayJob;
  void beginRelayInstall({ host, providerId, model, cliId });
});
function focusRelayAddress() {
  setupDialog.close();
  $('vps-url').focus({ preventScroll: true });
}
$('relay-use-address').addEventListener('click', () => {
  if (!relayJob?.relay) return;
  $('vps-url').value = relayJob.relay;
  editTransport();
  focusRelayAddress();
});
$('relay-manual-back').addEventListener('click', focusRelayAddress);
if (location.hostname === '127.0.0.1' && location.port) {
  const command = $('relay-upload-command');
  command.textContent = command.textContent.replace('127.0.0.1:45673', `127.0.0.1:${location.port}`);
}
$('relay-manual').addEventListener('click', async event => {
  const button = event.target.closest('button[data-copy-command]');
  if (!button) return;
  try {
    await navigator.clipboard.writeText($(button.dataset.copyCommand).textContent);
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = '复制'; }, 1500);
    feedback($('relay-setup-feedback'), 'success', '命令已复制');
  } catch {
    feedback($('relay-setup-feedback'), 'warning', '请选中命令后手动复制');
  }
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
    clearPair('二维码已过期', '刷新后可用手机扫码或复制链接', { action: '重新生成二维码', tone: 'warning', symbol: 'clock' });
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
      clearPair('手机已绑定', '用新配对码绑定下一台手机。', { action: '添加另一台设备', tone: 'success', symbol: 'check' });
    } else if (!wasOnline || routeChanged) {
      void createPair();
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

// ============================================================================
// Navigation & Deep-Link Compatibility (4 Primary Sidebar Views + Chat)
// ============================================================================
const views = {
  binding: ['设备绑定', '扫码绑定这台电脑，或获取 iOS / Android 手机端。'],
  'quota-analysis': ['额度分析', '查看本机订阅剩余额度和网关用量。'],
  bot: ['模型与号池', '原地搜索配置主模型、备用模型与固定账号，测连无误后统一保存。'],
  rules: ['巡检与提醒', '管理巡检开关、提醒规则与对应数值阈值。'],
  records: ['巡检记录', '按处理状态筛选检测到的告警事件与恢复记录。'],
  chat: ['Magpie 管家', ''],
};
const panels = [...document.querySelectorAll('[data-panel]')];
let view = 'binding';
let previousView = 'binding';
let fallbackExpanded = false;
let fallbackToggledByUser = false;
let pendingThresholdFocus = false;

function setFallbackExpanded(expanded, byUser = false) {
  fallbackExpanded = expanded;
  if (byUser) fallbackToggledByUser = true;
  $('fallback-toggle').setAttribute('aria-expanded', String(expanded));
  $('fallback-body').hidden = !expanded;
}

$('fallback-toggle').addEventListener('click', () => {
  closeAllComboboxes();
  setFallbackExpanded(!fallbackExpanded, true);
});

function showView(next, { focus, hashTarget } = {}) {
  let targetView = next;
  let scrollEl = null;
  if (next === 'fallback') {
    targetView = 'bot';
    setFallbackExpanded(true, true);
    scrollEl = $('bot-fallback-card');
  } else if (next === 'thresholds') {
    targetView = 'rules';
    pendingThresholdFocus = true;
    scrollEl = $('bot-rule-quotaLowThreshold');
  }
  if (!Object.hasOwn(views, targetView)) targetView = 'binding';
  closeAllComboboxes();
  if (targetView === 'chat' && view !== 'chat') previousView = view;
  [$('view-title').textContent, $('view-description').textContent] = views[targetView];
  view = targetView;
  document.body.dataset.view = view;
  $('view-description').hidden = view === 'chat';
  $('view-back').hidden = view !== 'chat';

  try {
    const url = new URL(location.href);
    if (view === 'binding') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    url.searchParams.delete('chat');
    if (url.href !== location.href) history.replaceState(null, '', url);
  } catch { /* Embedded pages may restrict history. */ }

  for (const panel of panels) panel.hidden = panel.dataset.panel !== view;
  $('bot-service-status').hidden = !['bot', 'rules', 'records'].includes(view);

  for (const button of document.querySelectorAll('[data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }

  updateStickyBar();
  window.scrollTo(0, 0);
  if (scrollEl) {
    requestAnimationFrame(() => {
      scrollEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (scrollEl.tagName === 'INPUT' && !scrollEl.disabled) scrollEl.focus({ preventScroll: true });
    });
  } else if (hashTarget) {
    requestAnimationFrame(() => hashTarget.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  } else {
    (focus ?? $('view-title')).focus({ preventScroll: true });
  }
  document.dispatchEvent(new CustomEvent('magpie-view-changed', { detail: view }));
  if (['bot', 'rules', 'records'].includes(view)) void refreshBot();
}

for (const button of document.querySelectorAll('button[data-view]')) {
  button.addEventListener('click', () => showView(button.dataset.view));
}
$('view-back').addEventListener('click', () => showView(previousView || 'binding'));

// ============================================================================
// Reusable Searchable Combobox Component (DESIGN §3.3 & §5.1)
// ============================================================================
const allComboboxes = [];
let openCombobox = null;

function closeAllComboboxes(restoreFocus = false) {
  if (openCombobox) openCombobox.close(restoreFocus);
}

function createCombobox({ mount, id, kind, labelId, placeholder, searchPlaceholder, clearable = false, getDisplay, getItems, onSelect }) {
  const root = element('div', 'combo');
  const listId = `${id}-listbox`;

  const trigger = element('button', 'combo-trigger');
  trigger.type = 'button';
  trigger.id = id;
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', listId);
  if (labelId) trigger.setAttribute('aria-labelledby', `${labelId} ${id}`);

  const textWrap = element('span', 'combo-trigger-text');
  const valueSpan = element('span', 'combo-value is-placeholder', placeholder);
  const tagSpan = element('span', 'combo-tag');
  tagSpan.hidden = true;
  textWrap.append(valueSpan, tagSpan);

  const chevron = icon('chevron', 'icon combo-chevron');
  trigger.append(textWrap, chevron);

  const clearBtn = element('button', 'combo-clear');
  clearBtn.type = 'button';
  clearBtn.setAttribute('aria-label', '清除选择');
  clearBtn.title = '清除选择';
  clearBtn.hidden = true;
  clearBtn.append(icon('close'));

  const popover = element('div', 'combo-popover');
  popover.dataset.kind = kind;
  popover.hidden = true;

  const searchWrap = element('div', 'combo-search-wrap');
  searchWrap.append(icon('search', 'icon combo-search-icon'));
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'combo-search';
  searchInput.placeholder = searchPlaceholder;
  searchInput.autocomplete = 'off';
  searchInput.spellcheck = false;
  searchInput.setAttribute('aria-label', searchPlaceholder);
  searchInput.setAttribute('aria-controls', listId);
  searchWrap.append(searchInput);

  const listbox = element('div', 'combo-list');
  listbox.id = listId;
  listbox.setAttribute('role', 'listbox');
  popover.append(searchWrap, listbox);

  root.append(trigger, clearBtn, popover);
  mount.replaceChildren(root);

  let isOpen = false;
  let renderedOptions = [];
  let activeIndex = -1;

  function positionPopover() {
    if (!isOpen) return;
    const rect = trigger.getBoundingClientRect();
    const maxH = kind === 'model' ? 316 : 276;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < Math.min(220, maxH) && spaceAbove > spaceBelow;
    popover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8))}px`;
    popover.style.width = `${rect.width}px`;
    if (openUp) {
      popover.style.top = 'auto';
      popover.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 4)}px`;
    } else {
      popover.style.bottom = 'auto';
      popover.style.top = `${Math.min(window.innerHeight - 60, rect.bottom + 4)}px`;
    }
  }

  function setActive(index, scrollIntoView = true) {
    if (!renderedOptions.length) {
      activeIndex = -1;
      searchInput.removeAttribute('aria-activedescendant');
      return;
    }
    const clamped = ((index % renderedOptions.length) + renderedOptions.length) % renderedOptions.length;
    if (activeIndex >= 0 && renderedOptions[activeIndex]) {
      renderedOptions[activeIndex].node.removeAttribute('data-active');
    }
    activeIndex = clamped;
    const current = renderedOptions[activeIndex];
    current.node.dataset.active = 'true';
    searchInput.setAttribute('aria-activedescendant', current.node.id);
    if (scrollIntoView) current.node.scrollIntoView({ block: 'nearest' });
  }

  function renderList(preserveScroll = false) {
    const prevScroll = preserveScroll ? listbox.scrollTop : 0;
    const query = searchInput.value.trim().toLowerCase();
    const terms = query ? query.split(/\s+/).filter(Boolean) : [];
    const { items, selectedValue, emptyText } = getItems();

    const matched = terms.length
      ? items.filter(item => terms.every(term => item.searchText.includes(term)))
      : items;

    const fragment = document.createDocumentFragment();
    renderedOptions = [];
    let currentGroup = null;
    let selectedIdx = -1;

    for (const item of matched) {
      if (item.group && item.group !== currentGroup) {
        currentGroup = item.group;
        fragment.append(element('div', 'combo-group-label', currentGroup));
      }
      const idx = renderedOptions.length;
      const opt = element('div', 'combo-option');
      opt.id = `${id}-opt-${idx}`;
      opt.setAttribute('role', 'option');
      const isSelected = item.value === selectedValue;
      opt.setAttribute('aria-selected', String(isSelected));
      if (isSelected) selectedIdx = idx;

      const main = element('span', 'combo-option-main');
      main.append(element('span', 'combo-option-label', item.label));
      if (item.badge) main.append(element('span', 'combo-option-badge', item.badge));
      opt.append(main);
      if (item.sub) opt.append(element('span', 'combo-option-sub tabular', item.sub));
      opt.append(icon('check', 'icon combo-option-check'));

      opt.addEventListener('mouseenter', () => setActive(idx, false));
      opt.addEventListener('mousedown', event => {
        event.preventDefault();
        selectOption(item.value);
      });

      fragment.append(opt);
      renderedOptions.push({ node: opt, value: item.value });
    }

    if (!renderedOptions.length) {
      fragment.append(element('div', 'combo-empty', terms.length ? '没有匹配项，请尝试其他关键词。' : emptyText));
    }

    listbox.replaceChildren(fragment);
    if (preserveScroll) listbox.scrollTop = prevScroll;
    if (renderedOptions.length) {
      const targetIdx = !terms.length && selectedIdx >= 0 ? selectedIdx : 0;
      setActive(targetIdx, !preserveScroll);
    } else {
      activeIndex = -1;
      searchInput.removeAttribute('aria-activedescendant');
    }
  }

  function selectOption(value) {
    close(true);
    onSelect(value);
  }

  function open() {
    if (trigger.disabled || isOpen) return;
    if (openCombobox && openCombobox !== instance) openCombobox.close(false);
    isOpen = true;
    openCombobox = instance;
    trigger.setAttribute('aria-expanded', 'true');
    popover.hidden = false;
    searchInput.value = '';
    renderList(false);
    positionPopover();
    searchInput.focus({ preventScroll: true });
  }

  function close(restoreFocus = false) {
    if (!isOpen) return;
    isOpen = false;
    if (openCombobox === instance) openCombobox = null;
    trigger.setAttribute('aria-expanded', 'false');
    popover.hidden = true;
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function sync() {
    const state = getDisplay();
    valueSpan.textContent = state.text || placeholder;
    valueSpan.classList.toggle('is-placeholder', !state.hasValue);
    if (state.tag) {
      tagSpan.textContent = state.tag;
      tagSpan.hidden = false;
      tagSpan.dataset.tone = state.tagTone || 'neutral';
    } else {
      tagSpan.hidden = true;
    }
    trigger.disabled = Boolean(state.disabled);
    trigger.toggleAttribute('data-changed', Boolean(state.changed));
    const showClear = Boolean(clearable && state.hasValue && !state.disabled);
    clearBtn.hidden = !showClear;
    trigger.classList.toggle('has-clear', showClear);
    if (state.disabled && isOpen) close(false);
  }

  function refreshOptions() {
    sync();
    // Preserve open state, search input, focus, and scroll position during polling
    if (isOpen) {
      renderList(true);
      positionPopover();
    }
  }

  trigger.addEventListener('click', () => {
    if (isOpen) close(true);
    else open();
  });

  clearBtn.addEventListener('click', event => {
    event.stopPropagation();
    if (trigger.disabled) return;
    close(false);
    onSelect('');
    trigger.focus({ preventScroll: true });
  });

  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  });

  searchInput.addEventListener('input', () => renderList(false));
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(activeIndex + 1, true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(activeIndex - 1, true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0 && renderedOptions[activeIndex]) {
        selectOption(renderedOptions[activeIndex].value);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') {
      close(false);
    }
  });

  const instance = { open, close, sync, refreshOptions, positionPopover, contains: target => root.contains(target) || popover.contains(target), isOpen: () => isOpen };
  allComboboxes.push(instance);
  return instance;
}

document.addEventListener('pointerdown', event => {
  if (openCombobox && !openCombobox.contains(event.target)) {
    openCombobox.close(false);
  }
});
window.addEventListener('resize', () => openCombobox?.positionPopover());
window.addEventListener('scroll', event => {
  if (openCombobox && !openCombobox.contains(event.target)) openCombobox.positionPopover();
}, true);

// ============================================================================
// P-M2: Model & Pool Configuration, Self-Test, Dirty Tracking & Sticky Bar
// ============================================================================
const slotLabel = { primary: '主模型', fallback: '备用模型' };
const slots = Object.keys(slotLabel);
const poolLabel = '由供应商号池自动分配';
const drafts = new Map();
const testingSlots = new Set();
let savingModels = false;
let botState;
let botPolling = false;
let modelsById = new Map();
let modelCatalogKey;

function savedTarget(slot) {
  return {
    model: botState?.config[`${slot}Model`] || '',
    accountPin: botState?.config[`${slot}AccountPin`] || '',
  };
}

function currentTarget(slot) {
  return drafts.get(slot) ?? savedTarget(slot);
}

function describeTarget({ model, accountPin }) {
  const entry = modelsById.get(model);
  const account = entry?.accounts.find(item => item.accountPin === accountPin);
  return {
    name: model ? model.slice(model.indexOf('/') + 1) : '未选择',
    provider: entry?.providerName ?? (model ? model.split('/')[0] : ''),
    account: account?.displayLabel ?? (accountPin ? '原账号暂不可用' : poolLabel),
    modelMissing: Boolean(model && !entry),
    accountMissing: Boolean(accountPin && !account),
    entry,
  };
}

function setSlotDraft(slot, nextTarget) {
  const saved = savedTarget(slot);
  if (nextTarget.model === saved.model && nextTarget.accountPin === saved.accountPin) {
    drafts.delete(slot);
  } else {
    drafts.set(slot, nextTarget);
  }
  feedback($('bot-save-feedback'), 'neutral');
  renderSlot(slot);
  updateStickyBar();
}

const modelCombos = new Map();
const accountCombos = new Map();

for (const slot of slots) {
  const modelCombo = createCombobox({
    mount: $(`combo-${slot}-model`),
    id: `bot-${slot}-model`,
    kind: 'model',
    labelId: `${slot}-model-label`,
    placeholder: `选择${slotLabel[slot]}…`,
    searchPlaceholder: '输入模型名称或供应商搜索…',
    clearable: true,
    getDisplay() {
      const target = currentTarget(slot);
      const saved = savedTarget(slot);
      const info = describeTarget(target);
      return {
        hasValue: Boolean(target.model),
        text: target.model ? (info.modelMissing ? `${info.name}（暂不可用）` : info.name) : '',
        tag: target.model ? (info.modelMissing ? '暂不可用' : info.provider) : '',
        tagTone: info.modelMissing ? 'warning' : 'neutral',
        changed: Boolean(drafts.has(slot) && target.model !== saved.model),
        disabled: !botState || savingModels || testingSlots.has(slot),
      };
    },
    getItems() {
      const target = currentTarget(slot);
      const models = botState?.models ?? [];
      const items = models.map(item => {
        const short = item.id.slice(item.id.indexOf('/') + 1);
        return {
          value: item.id,
          label: short,
          sub: item.id,
          group: item.providerName,
          searchText: `${item.id} ${short} ${item.providerName}`.toLowerCase(),
        };
      });
      return { items, selectedValue: target.model, emptyText: 'Mac 暂无可用模型，请检查已接入的供应商。' };
    },
    onSelect(modelId) {
      const cur = currentTarget(slot);
      if (!modelId) {
        setSlotDraft(slot, { model: '', accountPin: '' });
      } else if (modelId !== cur.model) {
        // AC M04.2: Changing model resets fixed account to automatic pool allocation
        setSlotDraft(slot, { model: modelId, accountPin: '' });
      }
    },
  });

  const accountCombo = createCombobox({
    mount: $(`combo-${slot}-account`),
    id: `bot-${slot}-account`,
    kind: 'account',
    labelId: `${slot}-account-label`,
    placeholder: '请先选择模型',
    searchPlaceholder: '搜索账号名称或号池…',
    clearable: false,
    getDisplay() {
      const target = currentTarget(slot);
      const saved = savedTarget(slot);
      const info = describeTarget(target);
      return {
        hasValue: Boolean(target.model),
        text: target.model ? info.account : '',
        tag: target.model ? (info.accountMissing ? '暂不可用' : target.accountPin ? '固定账号' : '推荐') : '',
        tagTone: info.accountMissing ? 'warning' : 'neutral',
        changed: Boolean(drafts.has(slot) && target.accountPin !== saved.accountPin),
        disabled: !botState || savingModels || testingSlots.has(slot) || !target.model || info.modelMissing,
      };
    },
    getItems() {
      const target = currentTarget(slot);
      const info = describeTarget(target);
      const items = [
        {
          value: '',
          label: poolLabel,
          badge: '推荐',
          sub: '自动分配',
          searchText: `${poolLabel} 推荐 自动 号池 auto pool`.toLowerCase(),
        },
      ];
      if (info.entry) {
        for (const acc of info.entry.accounts) {
          items.push({
            value: acc.accountPin,
            label: acc.displayLabel,
            sub: '固定账号',
            searchText: `${acc.displayLabel} ${acc.accountPin} 固定账号`.toLowerCase(),
          });
        }
      }
      return { items, selectedValue: target.accountPin, emptyText: '该模型下暂无可选账号。' };
    },
    onSelect(accountPin) {
      const cur = currentTarget(slot);
      setSlotDraft(slot, { model: cur.model, accountPin });
    },
  });

  modelCombos.set(slot, modelCombo);
  accountCombos.set(slot, accountCombo);

  $(`${slot}-test`).addEventListener('click', () => void testSlot(slot));
}

function renderSlot(slot, catalogChanged = false) {
  const saved = savedTarget(slot);
  const draft = drafts.get(slot);
  const target = draft ?? saved;
  const info = describeTarget(target);
  const savedInfo = describeTarget(saved);
  const testing = testingSlots.has(slot);

  if (catalogChanged) {
    modelCombos.get(slot).refreshOptions();
    accountCombos.get(slot).refreshOptions();
  } else {
    modelCombos.get(slot).sync();
    accountCombos.get(slot).sync();
  }

  const savedPill = $(`saved-${slot}`);
  if (!botState) {
    savedPill.textContent = '等待读取';
    savedPill.dataset.tone = 'neutral';
  } else if (saved.model) {
    savedPill.textContent = savedInfo.modelMissing ? `${savedInfo.name}（暂不可用）` : `${savedInfo.name} · ${saved.accountPin ? savedInfo.account : '自动号池'}`;
    savedPill.dataset.tone = savedInfo.modelMissing ? 'warning' : 'success';
  } else {
    savedPill.textContent = '未配置';
    savedPill.dataset.tone = 'neutral';
  }

  const testBtn = $(`${slot}-test`);
  testBtn.disabled = savingModels || testing || !target.model || info.modelMissing;
  testBtn.querySelector('span').textContent = testing ? '正在测试…' : '测试连接';

  if (slot === 'primary') {
    $('primary-hint').hidden = !botState || Boolean(target.model);
  }

  feedback($(`${slot}-unavailable`), 'warning',
    info.modelMissing || info.accountMissing ? (draft ? '候选配置暂不可用' : '已保存的配置暂不可用') : '',
    info.modelMissing ? '原模型仍保留，请检查 Mac 供应商状态或重新选择模型。'
      : info.accountMissing ? '原账号仍保留，请检查账号状态或重新选择账号。' : '');
}

async function testSlot(slot) {
  const btn = $(`${slot}-test`);
  if (btn.disabled) return;
  const target = currentTarget(slot);
  const { model, accountPin } = target;
  const pill = $(`${slot}-test-result`);
  testingSlots.add(slot);
  renderSlot(slot);
  pill.hidden = false;
  pill.dataset.tone = 'neutral';
  pill.textContent = '正在测试连接…';
  try {
    const result = await api('bot/self-test', { slot, target: { model, ...(accountPin && { accountPin }) } });
    if (result.ok) {
      pill.dataset.tone = 'success';
      pill.textContent = `连接正常 · ${result.latencyMs} ms`;
    } else {
      pill.dataset.tone = 'danger';
      pill.textContent = `测试失败：${result.errorText || '请检查模型或账号状态'}`;
    }
  } catch (error) {
    pill.dataset.tone = 'danger';
    pill.textContent = `测试失败：${error.message}`;
  } finally {
    testingSlots.delete(slot);
    renderSlot(slot);
  }
}

async function saveModelDrafts() {
  if (!drafts.size || savingModels) return;
  const patch = {};
  for (const [slot, target] of drafts) {
    const info = describeTarget(target);
    if (info.modelMissing || info.accountMissing) {
      feedback($('bot-save-feedback'), 'danger', '无法保存', `${slotLabel[slot]}当前所选模型或账号暂不可用，请重新选择。`);
      return;
    }
    patch[`${slot}Model`] = target.model || null;
    patch[`${slot}AccountPin`] = target.accountPin || null;
  }
  savingModels = true;
  updateStickyBar();
  for (const slot of slots) renderSlot(slot);
  try {
    const state = await api('bot/config', patch);
    drafts.clear();
    renderBot(state);
    feedback($('bot-save-feedback'), 'success', '模型与号池配置已保存');
  } catch (error) {
    feedback($('bot-save-feedback'), 'danger', '保存失败', error.message);
  } finally {
    savingModels = false;
    for (const slot of slots) renderSlot(slot);
    updateStickyBar();
  }
}

function discardModelDrafts() {
  drafts.clear();
  feedback($('bot-save-feedback'), 'neutral');
  for (const slot of slots) renderSlot(slot);
  updateStickyBar();
}

// ============================================================================
// P-M3: Rules & Inline Linked Thresholds
// ============================================================================
const botRules = [
  ['cooldownAlert', '请求异常与持续高并发', '业务请求最终返回 5xx，或单账号连续两次巡检超过 20 个在途请求时提醒。', []],
  ['quotaLowAlert', '额度预警', '额度用量达到预警阈值或耗尽时提醒。', ['quotaLowThreshold']],
  ['resetWasteAlert', '重置前余量记录', '额度窗口快重置且余量较多时，只保留巡检记录。', ['resetLeadMinutes', 'resetUnderusedMax']],
  ['expiryAlert', '登录及重置卡到期', '登录过期或重置卡临近到期时提醒。', ['resetCardLeadHours']],
  ['checkinAlert', '待签到与签到失败', '到点仍待签到时只保留记录，签到失败时提醒。', ['checkinRemindHour']],
  ['macSystemNotify', 'Mac 系统通知', '每轮新提醒汇总为一条通知。横幅是否显示取决于 macOS 的通知设置。', []],
];
const botThresholdsMeta = {
  quotaLowThreshold: ['额度预警，已用达到', '%', 0, 100, 1],
  resetLeadMinutes: ['窗口重置剩余不足', '分钟', 1, 1440, 1],
  resetUnderusedMax: ['临期提示，已用低于', '%', 0, 100, 1],
  resetCardLeadHours: ['重置卡到期剩余不足', '小时', 1, 168, 1],
  checkinRemindHour: ['漏签提醒时间', '时', 0, 23, 1],
};
const switches = new Map([['enabled', $('bot-enabled')]]);
const pendingSwitches = new Set();
const ruleThresholdBoxes = new Map();
const thresholdInputs = new Map();
const thresholdEdits = new Set();
let thresholdsSaving = false;

function ruleValue(name) {
  return botState.config.rules[name] ?? botState.config[name];
}

function setInlineStatus(node, tone, text) {
  node.dataset.tone = tone;
  node.textContent = text;
}

async function saveSwitch(name, status, patch) {
  const input = switches.get(name);
  pendingSwitches.add(name);
  input.disabled = true;
  setInlineStatus(status, 'neutral', '保存中…');
  try {
    renderBot(await api('bot/config', patch));
    setInlineStatus(status, 'success', '已保存');
  } catch (error) {
    if (!error?.recovering) setInlineStatus(status, 'danger', `失败：${error.message}`);
  } finally {
    pendingSwitches.delete(name);
    if (botState) {
      input.checked = Boolean(ruleValue(name));
      const box = ruleThresholdBoxes.get(name);
      if (box) box.dataset.muted = String(!input.checked);
    }
    input.disabled = false;
  }
}

for (const [name, label, description, linkedThresholds] of botRules) {
  const item = element('div', 'rule-item');
  const row = element('label', 'switch-row');
  const copy = element('div', 'switch-copy');
  copy.append(element('strong', '', label), element('small', '', description));

  const trailing = element('div', 'switch-trailing');
  const status = element('span', 'inline-status');
  status.id = `bot-rule-${name}-status`;
  status.role = 'status';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = `bot-rule-${name}`;
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-describedby', status.id);
  input.disabled = true;
  trailing.append(status, input);
  row.append(copy, trailing);
  item.append(row);

  if (linkedThresholds.length) {
    const box = element('div', 'rule-thresholds');
    ruleThresholdBoxes.set(name, box);
    for (const tName of linkedThresholds) {
      const [caption, unit, min, max, step] = botThresholdsMeta[tName];
      const tRow = element('div', 'threshold-row');
      const tLabel = element('div', 'threshold-label');
      const labelEl = element('label', '', caption);
      const tInput = document.createElement('input');
      tInput.id = `bot-rule-${tName}`;
      labelEl.htmlFor = tInput.id;
      tInput.type = 'number';
      tInput.min = String(min);
      tInput.max = String(max);
      tInput.step = String(step);
      tInput.required = true;
      tInput.disabled = true;
      const rangeText = `${min}–${max}${step === 1 ? '，需填整数' : ''}`;
      const helpEl = element('small', '', `范围 ${rangeText}${tName === 'checkinRemindHour' ? '（北京时间整点）' : ''}`);
      helpEl.id = `${tInput.id}-help`;
      tLabel.append(labelEl, helpEl);

      const wrap = element('div', 'threshold-input-wrap');
      wrap.append(tInput, element('span', 'threshold-unit', unit));

      const errorEl = element('small', 'field-error');
      errorEl.id = `${tInput.id}-error`;
      errorEl.hidden = true;
      tInput.setAttribute('aria-describedby', `${helpEl.id} ${errorEl.id}`);

      tRow.append(tLabel, wrap, errorEl);
      box.append(tRow);
      thresholdInputs.set(tName, { input: tInput, error: errorEl, min, max, step, range: rangeText });

      tInput.addEventListener('input', () => {
        const raw = tInput.value.trim();
        const num = Number(raw);
        if (botState && raw !== '' && Number.isFinite(num) && num === ruleValue(tName)) {
          thresholdEdits.delete(tName);
        } else {
          thresholdEdits.add(tName);
        }
        tInput.toggleAttribute('data-changed', thresholdEdits.has(tName));
        tInput.removeAttribute('aria-invalid');
        errorEl.hidden = true;
        feedback($('bot-thresholds-status'), 'neutral');
        updateStickyBar();
      });
    }
    item.append(box);
  }

  $('bot-rules-list').append(item);
  switches.set(name, input);
  input.addEventListener('change', () => {
    const box = ruleThresholdBoxes.get(name);
    if (box) box.dataset.muted = String(!input.checked);
    void saveSwitch(name, status, name === 'macSystemNotify' ? { macSystemNotify: input.checked } : { rules: { [name]: input.checked } });
  });
}
$('bot-enabled').addEventListener('change', () => void saveSwitch('enabled', $('bot-enabled-status'), { enabled: $('bot-enabled').checked }));

function updateThresholds() {
  for (const [name, { input }] of thresholdInputs) {
    if (botState && !thresholdEdits.has(name)) {
      const saved = String(ruleValue(name));
      if (input.value !== saved) input.value = saved;
    }
    input.toggleAttribute('data-changed', thresholdEdits.has(name));
    input.disabled = !botState || thresholdsSaving;
  }
  updateStickyBar();
}

function validateThreshold(meta) {
  const raw = meta.input.value.trim();
  if (raw === '') return false;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < meta.min || num > meta.max) return false;
  if (meta.step === 1 && !Number.isInteger(num)) return false;
  return true;
}

async function saveThresholdEdits() {
  if (!thresholdEdits.size || thresholdsSaving) return;
  const errors = [];
  const rules = {};
  for (const name of thresholdEdits) {
    const meta = thresholdInputs.get(name);
    if (validateThreshold(meta)) {
      rules[name] = Number(meta.input.value.trim());
    } else {
      meta.input.setAttribute('aria-invalid', 'true');
      meta.error.textContent = `请输入有效数值，范围 ${meta.range}。`;
      meta.error.hidden = false;
      errors.push(meta.input);
    }
  }
  const status = $('bot-thresholds-status');
  if (errors.length) {
    feedback(status, 'danger', '请检查提醒阈值', '修改标红的字段后再保存。');
    errors[0].focus();
    return;
  }
  thresholdsSaving = true;
  updateThresholds();
  try {
    const state = await api('bot/config', { rules });
    thresholdEdits.clear();
    renderBot(state);
    feedback(status, 'success', '提醒阈值已保存');
  } catch (error) {
    feedback(status, 'danger', '保存失败', error.message);
  } finally {
    thresholdsSaving = false;
    updateThresholds();
  }
}

function discardThresholdEdits() {
  for (const { input, error } of thresholdInputs.values()) {
    input.removeAttribute('aria-invalid');
    error.hidden = true;
  }
  thresholdEdits.clear();
  feedback($('bot-thresholds-status'), 'neutral');
  updateThresholds();
}

$('rules-form').addEventListener('submit', event => {
  event.preventDefault();
  void saveThresholdEdits();
});

// ============================================================================
// Unified Sticky Save Bar (Model/Pool & Thresholds)
// ============================================================================
function updateStickyBar() {
  const bar = $('sticky-save-bar');
  const saveBtn = $('sticky-save');
  const discardBtn = $('sticky-discard');
  if (view === 'bot' && drafts.size > 0) {
    let blocked = false;
    for (const target of drafts.values()) {
      const info = describeTarget(target);
      if (info.modelMissing || info.accountMissing) blocked = true;
    }
    const labels = [...drafts.keys()].map(slot => slotLabel[slot]).join('、');
    $('sticky-save-text').textContent = `有未保存更改（${labels}）`;
    $('sticky-save-detail').textContent = blocked ? '存在暂不可用的候选模型或账号，请调整后再保存' : '可先点击「测试连接」验证，确认后统一保存';
    saveBtn.textContent = savingModels ? '正在保存…' : '保存配置';
    saveBtn.disabled = savingModels || blocked;
    discardBtn.disabled = savingModels;
    bar.hidden = false;
    return;
  }
  if (view === 'rules' && thresholdEdits.size > 0) {
    $('sticky-save-text').textContent = `有 ${thresholdEdits.size} 项未保存阈值更改`;
    $('sticky-save-detail').textContent = '点击保存配置将校验并统一生效';
    saveBtn.textContent = thresholdsSaving ? '正在保存…' : '保存配置';
    saveBtn.disabled = thresholdsSaving;
    discardBtn.disabled = thresholdsSaving;
    bar.hidden = false;
    return;
  }
  bar.hidden = true;
}

$('sticky-save').addEventListener('click', () => {
  if (view === 'bot') void saveModelDrafts();
  else if (view === 'rules') void saveThresholdEdits();
});
$('sticky-discard').addEventListener('click', () => {
  if (view === 'bot') discardModelDrafts();
  else if (view === 'rules') discardThresholdEdits();
});

// ============================================================================
// P-M4: Inspection Records with Filter Pills
// ============================================================================
const categories = {
  cooldown: '席位冷却', quota_low: '额度预警', reset_waste: '窗口临近重置',
  account_expired: '登录已过期', reset_card_expiring: '重置卡临期', checkin_missed: '签到提醒',
};
const alertStates = { active: '待处理', handled: '已处理', recovered: '已恢复' };
let cachedAlerts = [];
let recordFilter = 'all';
const reportRunId = messageId => /^inspection-report-[a-f0-9-]{36}$/i.test(messageId) ? messageId.slice('inspection-report-'.length) : undefined;
const filterButtons = [...$('record-filters').querySelectorAll('[data-filter]')];

function renderFilteredRecords() {
  const counts = { all: cachedAlerts.length, active: 0, handled: 0, recovered: 0 };
  for (const item of cachedAlerts) {
    if (!(item.card.status === 'active' && item.card.severity === 'info') && Object.hasOwn(counts, item.card.status)) counts[item.card.status]++;
  }
  for (const btn of filterButtons) {
    const key = btn.dataset.filter;
    btn.setAttribute('aria-selected', String(key === recordFilter));
    const badge = btn.querySelector('[data-count]');
    if (badge) badge.textContent = String(counts[key] ?? 0);
  }

  const filtered = recordFilter === 'all'
    ? cachedAlerts
    : cachedAlerts.filter(item => item.card.status === recordFilter && !(recordFilter === 'active' && item.card.severity === 'info'));

  const root = $('bot-records');
  if (!filtered.length) {
    const emptyText = recordFilter === 'all' ? '暂无巡检记录。' : `当前没有「${alertStates[recordFilter]}」状态的记录。`;
    root.replaceChildren(element('p', 'empty', emptyText));
    return;
  }

  const rows = filtered.map(({ id, card, createdAt, context }) => {
    const row = element('article', 'record-row');
    const runId = reportRunId(id);
    if (card.cardType === 'insight' && runId) {
      const dot = element('span', 'record-dot');
      dot.dataset.tone = 'primary';
      const main = element('div', 'record-main');
      const head = element('div', 'record-head');
      head.append(element('h3', '', card.title));
      const section = card.sections[0];
      const status = element('p', 'record-summary', section?.heading ?? '');
      main.append(head, status, element('p', 'record-summary', section?.rows.map(item => item.label + ' ' + item.value).join(' · ') ?? ''));
      const action = element('button', 'secondary', '查看本轮报告');
      action.type = 'button';
      action.onclick = async () => {
        action.disabled = true;
        try {
          const { url } = await api('bot/inspection-report-link?' + new URLSearchParams({ runId }), undefined, { recover: false });
          location.assign(url);
        } catch (error) {
          status.textContent = error.message;
          action.disabled = false;
        }
      };
      row.append(dot, main, action);
      return row;
    }
    const severityTone = card.status === 'active'
      ? (card.severity === 'info' ? 'primary' : card.severity)
      : card.status === 'recovered' ? 'success' : 'neutral';

    const dot = element('span', 'record-dot');
    dot.dataset.tone = severityTone;

    const main = element('div', 'record-main');
    const head = element('div', 'record-head');
    const cat = element('span', 'pill', card.category === 'cooldown' && !card.title.endsWith('正在冷却') ? '运行异常' : categories[card.category] || card.category);
    cat.dataset.tone = severityTone;
    head.append(cat, element('h3', '', card.title));
    if (context?.displayLabel && !card.title.includes(context.displayLabel)) {
      const acc = element('span', 'pill', context.displayLabel);
      acc.dataset.tone = 'neutral';
      head.append(acc);
    }
    main.append(head, element('p', 'record-summary', card.summary));

    const right = element('div', 'record-right');
    const st = element('span', 'pill', card.status === 'active' && card.severity === 'info' ? '仅记录' : alertStates[card.status] || card.status);
    st.dataset.tone = card.status === 'recovered' ? 'success' : card.status === 'active' && card.severity !== 'info' ? 'warning' : 'neutral';
    const ts = element('time', 'record-time tabular', dateTime(createdAt));
    ts.dateTime = createdAt;
    right.append(st, ts);

    row.append(dot, main, right);
    return row;
  });
  root.replaceChildren(...rows);
}

for (const btn of filterButtons) {
  btn.addEventListener('click', () => {
    recordFilter = btn.dataset.filter;
    renderFilteredRecords();
  });
}

// ============================================================================
// Bot State Rendering & Polling (Zero Interference with Open Combobox/Drafts)
// ============================================================================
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
  }
  if (!fallbackToggledByUser && state.config.fallbackModel) {
    setFallbackExpanded(true, false);
  }
  for (const [name, input] of switches) {
    if (!pendingSwitches.has(name)) {
      input.checked = Boolean(ruleValue(name));
      input.disabled = false;
      const box = ruleThresholdBoxes.get(name);
      if (box) box.dataset.muted = String(!input.checked);
    }
  }
  $('bot-inspection').textContent = state.config.enabled ? '开启巡检 · 运行中' : '开启巡检 · 已关闭';
  updateThresholds();
  if (pendingThresholdFocus && view === 'rules') {
    pendingThresholdFocus = false;
    const firstThreshold = $('bot-rule-quotaLowThreshold');
    if (firstThreshold && !firstThreshold.disabled) {
      firstThreshold.scrollIntoView({ behavior: 'smooth', block: 'center' });
      firstThreshold.focus({ preventScroll: true });
    }
  }
  for (const slot of slots) renderSlot(slot, catalogChanged);
  updateStickyBar();

  if (prior?.revision === state.revision) return;
  cachedAlerts = state.messages.filter(message => message.card?.cardType === 'alert' ||
    message.card?.cardType === 'insight' && message.role === 'system_alert' && reportRunId(message.id)).slice().reverse();
  renderFilteredRecords();
}

async function refreshBot() {
  if (botPolling || !['bot', 'rules', 'records'].includes(view)) return;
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

// ============================================================================
// Startup & Intervals
// ============================================================================
const initialView = new URLSearchParams(location.search).get('view');
if (initialView && initialView !== 'binding') {
  showView(initialView);
}

setInterval(updateCountdown, 250);
setInterval(refreshBinding, 1500);
setInterval(refreshBot, 700);
void refreshBinding();
void loadAppDownload();
