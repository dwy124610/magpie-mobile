const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name=bridge-session]').content;
let pair;
let pairDurationSec = 60;
let count;
let removeId;
let creating = false;
let online = false;

async function api(path, method = 'GET', data) {
  const response = await fetch(path, { method, cache: 'no-store', headers: { 'X-Magpie-Bridge': token,
    ...(data ? { 'Content-Type': 'application/json' } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || '操作未完成');
  return body;
}

function setPlaceholderText(label) {
  const textNode = $('qr-placeholder-text');
  if (textNode) textNode.textContent = label;
  else $('qr-placeholder').textContent = label;
}

function clearPair(label = '用手机绑定这台 Mac') {
  pair = undefined;
  $('qr').removeAttribute('src');
  $('qr').hidden = true;
  $('qr-placeholder').hidden = false;
  setPlaceholderText(label);
  $('qr-progress').hidden = true;
  $('qr-progress').value = 0;
  $('copy').hidden = true;
  $('pair-link').hidden = true;
  $('pair-link').value = '';
  $('expires').textContent = '一次性配对，链接 60 秒内有效';
}

function updateCountdown() {
  if (!pair) return;
  const remainingMs = Date.parse(pair.expiresAt) - Date.now();
  const seconds = Math.ceil(remainingMs / 1000);
  if (seconds <= 0) return clearPair('二维码已过期');
  $('expires').textContent = `${seconds} 秒后失效 · 仅可绑定一次`;
  const progress = $('qr-progress');
  progress.hidden = false;
  progress.max = pairDurationSec;
  progress.value = Math.max(0, Math.min(pairDurationSec, remainingMs / 1000));
}

async function create() {
  if (creating || !online) return;
  creating = true;
  $('refresh').disabled = true;
  try {
    pair = await api('api/pair/create', 'POST');
    pairDurationSec = Math.max(10, Math.ceil((Date.parse(pair.expiresAt) - Date.now()) / 1000));
    $('message').textContent = '';
    $('qr').src = pair.qr;
    $('qr').hidden = false;
    $('qr-placeholder').hidden = true;
    $('copy').hidden = false;
    $('pair-link').hidden = true;
    updateCountdown();
  } catch (error) { $('message').textContent = error.message; }
  finally { creating = false; $('refresh').disabled = !online; }
}

function dateTime(value) {
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function createPhoneSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '17');
  svg.setAttribute('height', '17');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '6'); rect.setAttribute('y', '2'); rect.setAttribute('width', '12'); rect.setAttribute('height', '20'); rect.setAttribute('rx', '2.4');
  const dot = document.createElementNS(ns, 'path');
  dot.setAttribute('d', 'M12 18h.01');
  svg.append(rect, dot);
  return svg;
}

function updateDevices(devices) {
  $('device-title').textContent = `已授权移动设备 (${devices.length})`;
  const root = $('devices');
  root.replaceChildren();
  if (!devices.length) {
    const empty = document.createElement('div');
    empty.className = 'device-empty';
    empty.append(createPhoneSvg());
    const text = document.createElement('span');
    text.textContent = '还没有已绑定的设备，扫描上方二维码即可添加';
    empty.append(text);
    root.append(empty);
    return;
  }
  for (const device of devices) {
    const row = document.createElement('div'); row.className = 'device';
    const left = document.createElement('div'); left.className = 'device-left';
    const badge = document.createElement('span'); badge.className = device.online ? 'device-badge online' : 'device-badge';
    badge.append(createPhoneSvg());
    const meta = document.createElement('div'); meta.className = 'device-meta';
    const name = document.createElement('strong'); name.textContent = device.deviceName;
    const time = document.createElement('small'); time.className = device.online ? 'online' : 'muted';
    time.textContent = device.online ? '● 实时在线 · E2EE' : `上次活跃 ${dateTime(device.lastSeenAt)}`;
    const button = document.createElement('button'); button.type = 'button'; button.className = 'danger'; button.textContent = '解绑';
    button.addEventListener('click', () => { removeId = device.mobileId; $('confirm-name').textContent = device.deviceName; $('confirm').returnValue = 'cancel'; $('confirm').showModal(); });
    meta.append(name, time); left.append(badge, meta); row.append(left, button); root.append(row);
  }
}

async function status() {
  try {
    const data = await api('api/status');
    if (pair && count !== undefined && data.devices.length > count) clearPair('手机已绑定');
    count = data.devices.length;
    $('relay').textContent = `${data.connected ? '已连接加密中继' : '正在连接加密中继'} · ${data.relay}`;
    $('relay').classList.toggle('online', data.connected);
    $('hostname').textContent = data.hostname;
    $('refresh').disabled = !data.connected || creating;
    updateDevices(data.devices);
    if (data.issue) $('message').textContent = data.issue;
    const firstOnline = !online && data.connected;
    online = data.connected;
    if (firstOnline) void create();
  } catch { $('message').textContent = '绑定服务暂时没有响应'; }
}

$('refresh').addEventListener('click', create);
$('copy').addEventListener('click', async () => {
  if (!pair) return;
  try { await navigator.clipboard.writeText(pair.uri); $('message').textContent = '已复制配对链接'; }
  catch { $('pair-link').value = pair.uri; $('pair-link').hidden = false; $('pair-link').select(); }
});
$('confirm-cancel').addEventListener('click', () => $('confirm').close('cancel'));
$('confirm-remove').addEventListener('click', () => $('confirm').close('remove'));
$('confirm').addEventListener('close', async () => {
  if ($('confirm').returnValue !== 'remove' || !removeId) return;
  const mobileId = removeId; removeId = undefined;
  try { await api('api/device/unbind', 'POST', { mobileId }); await status(); }
  catch (error) { $('message').textContent = error.message; }
});
setInterval(updateCountdown, 250);
setInterval(status, 1500);
void status();

const botRules = [
  ['cooldownAlert', '席位冷却'], ['quotaLowAlert', '额度见底'], ['resetWasteAlert', '窗口临近重置'],
  ['expiryAlert', '登录及重置卡到期'], ['checkinAlert', '漏签与签到失败'],
];
const botThresholds = [
  ['quotaLowThreshold', '额度预警（已用 %）', 0, 100], ['resetLeadMinutes', '临近重置（分钟）', 1, 1440],
  ['resetUnderusedMax', '临期提示（已用低于 %）', 0, 100], ['resetCardLeadHours', '重置卡临期（小时）', 1, 168],
  ['checkinRemindHour', '漏签提醒（北京时间整点）', 0, 23],
];

let botState;
let botPolling = false;
const draftSlots = new Set();
const busySlots = new Set();
const pendingFields = new Set();

function option(value, label) {
  const el = document.createElement('option');
  el.value = value;
  el.textContent = label;
  return el;
}

function modelDraft(slot) {
  return { model: $(`bot-${slot}-model`).value, accountPin: $(`bot-${slot}-seat`).value };
}

function renderSlot(slot, selection, resetOptions = true) {
  if (!botState) return;
  const model = $(`bot-${slot}-model`);
  const seat = $(`bot-${slot}-seat`);
  const accounts = botState.models.find(item => item.id === selection.model)?.accounts ?? [];
  if (resetOptions) {
    model.replaceChildren(option('', '未选择'), ...botState.models.map(item => option(item.id, item.id)));
    if (selection.model && !botState.models.some(item => item.id === selection.model)) model.append(option(selection.model, selection.model + '（暂不可用）'));
    model.value = selection.model || '';
  }
  const pin = selection.accountPin || '';
  const next = [option('', '由供应商号池选择'), ...accounts.map(account => option(account.accountPin, account.displayLabel))];
  if (pin && !accounts.some(account => account.accountPin === pin)) next.push(option(pin, '原账号暂不可用'));
  seat.replaceChildren(...next);
  seat.value = pin;
  const busy = busySlots.has(slot);
  model.disabled = busy;
  seat.disabled = busy || !model.value;
  $(`bot-${slot}-test`).disabled = busy || !model.value;
  $(`bot-${slot}-save`).disabled = busy || !draftSlots.has(slot);
}

function field(name, label, input, mount, patch) {
  const row = document.createElement('div');
  row.className = 'bot-setting';
  const caption = document.createElement('label');
  caption.textContent = label;
  caption.htmlFor = input.id;
  row.append(caption, input);
  const status = document.createElement('p');
  status.role = 'status';
  status.className = 'bot-status';
  mount.append(row, status);
  input.addEventListener('change', () => {
    if (!input.reportValidity()) return;
    const value = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
    void saveField(name, input, status, patch(value));
  });
}

function ruleInputs() {
  for (const [name, label] of [...botRules, ['macSystemNotify', 'Mac 系统通知']]) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = `bot-rule-${name}`;
    field(name, label, input, $('bot-rules'), value => name === 'macSystemNotify' ? { macSystemNotify: value } : { rules: { [name]: value } });
  }
  for (const [name, label, min, max] of botThresholds) {
    const input = document.createElement('input');
    input.type = 'number';
    input.required = true;
    input.min = min;
    input.max = max;
    input.id = `bot-rule-${name}`;
    field(name, label, input, $('bot-thresholds'), value => ({ rules: { [name]: value } }));
  }
}

function showBotMessages(root, messages, emptyText) {
  const rows = messages.map(message => {
    const row = document.createElement('div');
    row.className = 'bot-record';
    const name = document.createElement('strong');
    name.textContent = message.card.title;
    const detail = document.createElement('small');
    detail.className = 'muted';
    const state = { active: '待处理', handled: '已处理', recovered: '已恢复' }[message.card.status];
    detail.textContent = `${state} · ${dateTime(message.createdAt)}`;
    const summary = document.createElement('span');
    summary.textContent = message.card.summary;
    row.append(name, detail, summary);
    return row;
  });
  if (!rows.length) {
    const paragraph = document.createElement('p');
    paragraph.className = 'muted';
    paragraph.textContent = emptyText;
    rows.push(paragraph);
  }
  root.replaceChildren(...rows);
}

function renderBot(state) {
  if (botState && state.revision < botState.revision) return;
  const previous = botState;
  botState = state;
  const config = state.config;
  if (!pendingFields.has('enabled')) {
    $('bot-enabled').checked = config.enabled;
    $('bot-enabled').disabled = false;
  }
  for (const [name] of [...botRules, ...botThresholds, ['macSystemNotify']]) {
    const field = $(`bot-rule-${name}`);
    if (pendingFields.has(name) || field === document.activeElement && field.type === 'number') continue;
    if (field.type === 'checkbox') field.checked = Boolean(config.rules[name] ?? config[name]);
    else field.value = String(config.rules[name]);
  }
  const modelsChanged = !previous || JSON.stringify(previous.models) !== JSON.stringify(state.models);
  for (const slot of ['primary', 'fallback']) {
    if (busySlots.has(slot)) continue;
    if (draftSlots.has(slot)) {
      if (modelsChanged) renderSlot(slot, modelDraft(slot));
    } else if (modelsChanged || config[`${slot}Model`] !== previous?.config[`${slot}Model`] ||
      config[`${slot}AccountPin`] !== previous?.config[`${slot}AccountPin`]) {
      renderSlot(slot, { model: config[`${slot}Model`], accountPin: config[`${slot}AccountPin`] });
    }
  }
  if (previous?.revision === state.revision) return;
  const alerts = state.messages.filter(message => message.card?.cardType === 'alert').slice().reverse();
  showBotMessages($('bot-latest'), alerts.filter(message => message.card.status === 'active').slice(0, 3), '当前没有需要处理的事项。');
  showBotMessages($('bot-records'), alerts, '暂无巡检记录。');
}

async function refreshBot() {
  if ($('bot-panel').hidden || botPolling) return;
  botPolling = true;
  try { renderBot(await api('api/bot/state')); if (!pendingFields.has('enabled')) $('bot-state-error').textContent = ''; }
  catch (error) { $('bot-state-error').textContent = error.message; }
  finally { botPolling = false; }
}

async function saveField(name, input, status, patch) {
  pendingFields.add(name);
  input.disabled = true;
  status.textContent = '';
  try { renderBot(await api('api/bot/config', 'POST', patch)); }
  catch (error) {
    status.textContent = error.message;
    const prior = botState?.config.rules[name] ?? botState?.config[name];
    if (input.type === 'checkbox') input.checked = Boolean(prior);
    else if (prior !== undefined) input.value = String(prior);
  } finally { pendingFields.delete(name); input.disabled = false; }
}

ruleInputs();
$('bot-enabled').addEventListener('change', event => {
  void saveField('enabled', event.target, $('bot-state-error'), { enabled: event.target.checked });
});
for (const slot of ['primary', 'fallback']) {
  const feedback = $(`bot-${slot}-status`);
  for (const control of ['model', 'seat']) $(`bot-${slot}-${control}`).addEventListener('change', () => {
    draftSlots.add(slot);
    feedback.textContent = '';
    const draft = modelDraft(slot);
    renderSlot(slot, control === 'model' ? { ...draft, accountPin: '' } : draft, false);
  });
  for (const action of ['test', 'save']) $(`bot-${slot}-${action}`).addEventListener('click', async () => {
    if (busySlots.has(slot)) return;
    const draft = modelDraft(slot);
    busySlots.add(slot);
    renderSlot(slot, draft, false);
    feedback.textContent = action === 'test' ? '正在测试…' : '正在保存…';
    try {
      if (action === 'test') {
        const result = await api('api/bot/self-test', 'POST', { slot, target: { model: draft.model, accountPin: draft.accountPin || undefined } });
        feedback.textContent = result.ok ? `${result.target.model} 已连通 · ${result.latencyMs} ms` : result.errorText;
      } else {
        const result = await api('api/bot/config', 'POST', { [`${slot}Model`]: draft.model || null, [`${slot}AccountPin`]: draft.accountPin || null });
        draftSlots.delete(slot);
        renderBot(result);
        feedback.textContent = '已保存';
      }
    } catch (error) { feedback.textContent = error.message; }
    finally {
      busySlots.delete(slot);
      const config = botState?.config;
      renderSlot(slot, draftSlots.has(slot) ? draft : { model: config?.[`${slot}Model`], accountPin: config?.[`${slot}AccountPin`] });
    }
  });
}

function choosePanel(bot) {
  $('binding-panel').hidden = bot;
  $('bot-panel').hidden = !bot;
  $('binding-tab').setAttribute('aria-pressed', String(!bot));
  $('bot-tab').setAttribute('aria-pressed', String(bot));
  if (bot) void refreshBot();
}
$('binding-tab').addEventListener('click', () => choosePanel(false));
$('bot-tab').addEventListener('click', () => choosePanel(true));
setInterval(refreshBot, 700);
