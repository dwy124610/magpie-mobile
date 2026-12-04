(async () => {
  const status = document.getElementById('boot-status');
  const retry = document.getElementById('retry');
  retry.addEventListener('click', () => location.reload());
  const unavailable = () => {
    status.textContent = '绑定服务暂时不可用。请确认 Magpie 网关正在运行，然后重试连接。';
    status.dataset.tone = 'warning';
    retry.hidden = false;
  };
  const timer = setTimeout(unavailable, 5000);
  try {
    const state = await window.magpie?.ready;
    const saved = await window.magpie?.options?.get?.();
    const customPort = Number(saved?.port);
    const port = Number.isInteger(customPort) && customPort >= 1024 && customPort <= 65535 ? customPort : 45673;
    const service = window.magpie?.service;
    const target = typeof service === 'string' && /^https?:\/\//.test(service) ? service : `http://127.0.0.1:${port}/`;
    const url = new URL(target);
    if (typeof state?.dark === 'boolean') url.searchParams.set('theme', state.dark ? 'dark' : 'light');
    location.replace(url.href);
  } catch {
    clearTimeout(timer);
    unavailable();
  }
})();
