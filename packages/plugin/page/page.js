const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name=bridge-session]').content;
let pair;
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
function clearPair(label = '用手机绑定这台 Mac') {
  pair = undefined;
  $('qr').removeAttribute('src');
  $('qr').hidden = true;
  $('qr-placeholder').hidden = false;
  $('qr-placeholder').textContent = label;
  $('copy').hidden = true;
  $('pair-link').hidden = true;
  $('pair-link').value = '';
  $('expires').textContent = '一次性配对，链接 60 秒内有效';
}
function updateCountdown() {
  if (!pair) return;
  const seconds = Math.ceil((Date.parse(pair.expiresAt) - Date.now()) / 1000);
  if (seconds <= 0) return clearPair('二维码已过期');
  $('expires').textContent = `${seconds} 秒后失效 · 仅可绑定一次`;
}
async function create() {
  if (creating || !online) return;
  creating = true;
  $('refresh').disabled = true;
  try {
    pair = await api('api/pair/create', 'POST');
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
function updateDevices(devices) {
  $('device-title').textContent = `已授权移动设备 (${devices.length})`;
  const root = $('devices');
  root.replaceChildren();
  if (!devices.length) { root.textContent = '还没有已绑定的设备'; return; }
  for (const device of devices) {
    const row = document.createElement('div'); row.className = 'device';
    const meta = document.createElement('div'); meta.className = 'device-meta';
    const name = document.createElement('strong'); name.textContent = device.deviceName;
    const time = document.createElement('small'); time.className = device.online ? 'online' : 'muted';
    time.textContent = device.online ? '● 实时在线' : `上次活跃 ${dateTime(device.lastSeenAt)}`;
    const button = document.createElement('button'); button.type = 'button'; button.className = 'danger'; button.textContent = '解绑';
    button.addEventListener('click', () => { removeId = device.mobileId; $('confirm-name').textContent = device.deviceName; $('confirm').returnValue = 'cancel'; $('confirm').showModal(); });
    meta.append(name, time); row.append(meta, button); root.append(row);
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
