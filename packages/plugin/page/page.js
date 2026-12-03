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
