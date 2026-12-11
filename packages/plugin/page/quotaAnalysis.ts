import {
  completeCost, costLabel, familyEstimates, familySubscriptions, forecastFamilyQuota, hasQuotaAccountData, nearestResetExpiry,
  quotaAccountActive, quotaAccountSummary, quotaFamilies, quotaNeedsAttention, quotaPointIndex, quotaTone, quotaUnit, resetChoices, resetCountdown,
  toggleUsageDate, usageDetails, windowLabel,
} from '../../protocol/src/quotaAnalysis';
import type { QuotaAccount, QuotaEstimate, UsagePeriod } from '../../protocol/src/quotaAnalysis';
import { forecastSubscription, projectSubscriptionGroup, subscriptionReadingStale } from '../../protocol/src/subscriptionForecast';
import type { SubscriptionKind, SubscriptionWindow } from '../../protocol/src/subscriptionForecast';
import type { Subscriptions } from '../../protocol/src/subscriptions';
import type { MagpieStateSnapshot, QuotaWindow, UsageDay } from '../../protocol/src/state';
import type { QuotaUsage } from '../../protocol/src/quota';

declare function api(path: string, data?: undefined, options?: { timeoutMs: number }): Promise<unknown>;

type Mode = 'subscriptions' | 'usage';
type AccountFilter = 'enabled' | 'all' | 'attention';
type Metric = 'cost' | 'tokens' | 'calls';
type Point = { at: number; value: number };
type WindowSelection = { accountPin: string; windowIndex: number; windowName: string };
type State<T> = { value?: T; error?: string; request?: Promise<void> };

const periods = { today: '今日', '7d': '近 7 天', '30d': '近 30 天' } as const;
const kinds = { '5h': '5 小时', week: '周额度' } as const;
const metrics = { cost: '花费 USD', tokens: 'Token', calls: '请求数' } as const;
const accountFilters = { enabled: '已启用', all: '全部', attention: '需关注' } as const;
const chartSelections = new Map<string, number>();
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const percent = (value: number) => number.format(value) + '%';
const amount = (value: number, unit: string) => number.format(value) + ' ' + quotaUnit(unit);
const pad = (value: number) => String(value).padStart(2, '0');
function timestamp(value: string | number) {
  const date = new Date(value);
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') + ' ' +
    [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join(':');
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, style = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (style) node.className = style;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, key: string, action: () => void, style = 'btn-secondary btn-sm') {
  const node = el('button', style, label);
  node.type = 'button';
  node.dataset.quotaFocus = key;
  node.addEventListener('click', action);
  return node;
}

function choices<T extends string>(label: string, labels: Record<T, string>, selected: T, change: (key: T) => void) {
  const group = el('div', 'quota-choices');
  group.setAttribute('aria-label', label);
  group.setAttribute('role', 'group');
  for (const key of Object.keys(labels) as T[]) {
    const choice = button(labels[key], label + key, () => change(key), 'btn-ghost btn-sm');
    choice.setAttribute('aria-pressed', String(key === selected));
    group.append(choice);
  }
  return group;
}

function row(...children: Node[]) {
  const node = el('div', 'quota-row');
  node.append(...children);
  return node;
}

function hint(text: string, issue = false) {
  return el('p', issue ? 'quota-issue' : 'quota-hint', text);
}

function card(title: string, ...children: Node[]) {
  const node = el('section', 'card quota-card');
  node.append(el('h2', '', title), ...children);
  return node;
}

function stats(items: [string, string][]) {
  const node = el('dl', 'quota-stats');
  for (const [label, value] of items) {
    const item = el('div');
    item.append(el('dt', '', label), el('dd', 'tabular', value));
    node.append(item);
  }
  return node;
}

function table(label: string, columns: string[], entries: (string | Node)[][]) {
  const wrap = el('div', 'quota-table-wrap');
  const list = el('table', 'quota-table');
  list.setAttribute('aria-label', label);
  const head = list.createTHead().insertRow();
  for (const column of columns) {
    const cell = el('th', '', column);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = list.createTBody();
  for (const entry of entries) {
    const line = body.insertRow();
    for (const cell of entry) line.insertCell().append(cell);
  }
  wrap.append(list);
  return wrap;
}

type PlotOptions = {
  key: string;
  max: number;
  unit: string;
  resets?: number[];
  forecast?: boolean;
  timeRange?: (index: number) => string;
};

function plot(label: string, points: readonly Point[], { key, max, unit, resets = [], forecast, timeRange }: PlotOptions) {
  const first = points[0], last = points.at(-1);
  if (!first || !last) return hint('暂无曲线数据');
  const figure = el('figure', 'quota-plot');
  const { at: startAt, value: startValue } = first;
  const endAt = last.at;
  const canvas = el('canvas');
  canvas.width = 900;
  canvas.height = 168;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label + '，范围 0 至 ' + max + ' ' + unit);
  const position = el('span', 'quota-point tabular');
  position.setAttribute('aria-live', 'polite');
  const previous = button(timeRange ? '上一时段' : '上一点', key + '-previous', () => choose(index - 1), 'btn-ghost btn-sm');
  const next = button(timeRange ? '下一时段' : '下一点', key + '-next', () => choose(index + 1), 'btn-ghost btn-sm');
  const ctx = canvas.getContext('2d');
  const theme = getComputedStyle(document.documentElement);
  const accent = theme.getPropertyValue('--accent').trim();
  const forecastColor = theme.getPropertyValue('--warn').trim();
  const border = theme.getPropertyValue('--border-strong').trim();
  const w = canvas.width, h = canvas.height;
  const x = (at: number) => startAt === endAt ? w / 2 : 2 + (w - 4) * (at - startAt) / (endAt - startAt);
  const y = (value: number) => h - 6 - (h - 12) * value / Math.max(max, 1);
  let index = Math.min(chartSelections.get(key) ?? (timeRange ? points.length - 1 : 0), points.length - 1);

  function choose(candidate: number) {
    index = Math.max(0, Math.min(candidate, points.length - 1));
    chartSelections.set(key, index);
    draw();
  }

  function draw() {
    const point = points[index]!;
    const value = unit === '%' ? percent(point.value) : number.format(point.value) + ' ' + unit;
    position.textContent = (timeRange ? timeRange(index) : timestamp(point.at)) + ' · ' + (forecast ? '预计 ' : '实测 ') + value;
    previous.disabled = index === 0;
    next.disabled = index === points.length - 1;
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    for (const mark of [0, max / 2, max]) {
      ctx.beginPath();
      ctx.moveTo(0, y(mark));
      ctx.lineTo(w, y(mark));
      ctx.stroke();
    }
    ctx.setLineDash([2, 5]);
    for (const reset of new Set(resets)) {
      if (reset < startAt || reset > endAt) continue;
      ctx.beginPath();
      ctx.moveTo(x(reset), 0);
      ctx.lineTo(x(reset), h);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x(point.at), 0);
    ctx.lineTo(x(point.at), h);
    ctx.stroke();

    ctx.setLineDash(forecast ? [10, 6] : []);
    ctx.strokeStyle = ctx.fillStyle = forecast ? forecastColor : accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x(startAt), y(startValue));
    for (const reading of points.slice(1)) ctx.lineTo(x(reading.at), y(reading.value));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x(point.at), y(point.value), 4, 0, 2 * Math.PI);
    ctx.fill();
  }

  canvas.addEventListener('click', event => {
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width) return;
    const offset = Math.max(0, Math.min(1, ((event.clientX - bounds.left) * w / bounds.width - 2) / (w - 4)));
    choose(quotaPointIndex(points, startAt + offset * (endAt - startAt)));
  });
  figure.append(hint(label + ' · ' + (forecast ? '虚线为预测' : '实线为实测') + (resets.length ? ' · 点线为重置' : '')),
    canvas, row(el('small', 'tabular', timestamp(first.at)), el('small', 'tabular', timestamp(last.at))),
    row(previous, position, next));
  draw();
  return figure;
}

function proportion(label: string, value: number, total: number) {
  if (!total) return el('span', 'tabular', '—');
  const meter = el('meter', 'quota-meter-track');
  meter.max = total;
  meter.value = value;
  meter.setAttribute('aria-label', label);
  const cell = el('span', 'quota-proportion tabular');
  cell.append(meter, el('span', '', percent(100 * value / total)));
  return cell;
}

function estimateReading(estimate: QuotaEstimate) {
  const period = windowLabel(estimate.minutes);
  const value = estimate.relative ? '平均剩余'
    : '剩余 ' + amount(estimate.remaining, estimate.unit) + ' / ' + amount(estimate.limit, estimate.unit);
  const label = [period, estimate.lane, estimate.accounts + ' 个启用账号有读数'].filter(Boolean).join(' · ');
  return row(hint(label + ' · ' + value), proportion(label + ' 剩余占比', estimate.remaining, estimate.limit));
}

function quotaAccountStatus(account: QuotaAccount, now: number) {
  const checkin = account.checkin;
  const resets = account.resets;
  const items = [account.enabled ? '已启用' : '已停用', account.signInStatus === 'expired' ? '登录失效' : undefined,
    checkin?.enabled ? (checkin.checkedInToday ? '今日已签到' : '今日待签到') : undefined,
    checkin?.enabled && checkin.streakDays ? '连续签到 ' + checkin.streakDays + ' 天' : undefined];
  if (resets) {
    const label = !resets.byWindow && resets.team !== undefined ? '团队重置卡' : '重置卡';
    const expiry = nearestResetExpiry(resets);
    items.push(label + ' ' + resets.count + ' 张');
    if (resets.byWindow) for (const choice of resetChoices(account)) {
      if (choice.count !== undefined) items.push(choice.shortLabel + ' ×' + choice.count);
    }
    if (expiry) items.push((Date.parse(expiry) <= now ? '最近到期时间已过 ' : '最近到期 ') + timestamp(expiry));
    else if (resets.count > 0) items.push('未提供到期时间');
    if (account.providerId === 'codex' || resets.autoSpendExpiring) {
      items.push('临期自动用' + (resets.autoSpendExpiring ? '已开启' : '已关闭'));
    }
  }
  return hint(items.filter(Boolean).join(' · '));
}

function windowLine(window: QuotaWindow, now: number) {
  const used = window.usedPercent;
  const title = [window.name, window.lane].filter(Boolean).join(' · ');
  const reading = window.capacity ? '剩余 ' + amount(window.capacity.remaining, window.capacity.unit)
    : used === undefined ? window.displayText || '供应商未提供' : '剩余 ' + percent(100 - used);
  const clock = window.resetsAt ? resetCountdown(window.resetsAt, now) : '重置时间未提供';
  return title + ' · ' + reading + ' · ' + clock;
}

function windowSummary(window: QuotaWindow, now: number) {
  const capacity = window.capacity;
  const used = window.usedPercent;
  const values: [string, string][] = [
    ['已用额度', capacity ? amount(capacity.limit - capacity.remaining, capacity.unit) : used === undefined ? '—' : percent(used)],
    ['剩余额度', capacity ? amount(capacity.remaining, capacity.unit) : used === undefined ? '—' : percent(100 - used)],
  ];
  if (capacity) values.push(['总额度', amount(capacity.limit, capacity.unit)]);
  return [stats(values), hint([window.resetsAt && timestamp(window.resetsAt),
    window.resetsAt ? resetCountdown(window.resetsAt, now) : '重置时间未提供', window.displayText].filter(Boolean).join(' · '))];
}

function mount(panel: HTMLElement) {
  const content = panel.querySelector<HTMLElement>('#quota-analysis-content')!;
  const tabs = panel.querySelector<HTMLElement>('#quota-analysis-tabs')!;
  const refreshButton = panel.querySelector<HTMLButtonElement>('#quota-refresh')!;
  const hasAccounts = panel.dataset.quotaAccounts === 'true';
  const subscriptions: State<{ capturedAt: string; subscriptions: Subscriptions }> = {};
  const accounts: State<{ capturedAt: string; quotas: QuotaAccount[]; quotaHistorySupported: boolean }> = {};
  const usage: State<{ capturedAt: string; usage: MagpieStateSnapshot['usage'] }> = {};
  const expanded = new Set<string>();

  let mode: Mode = 'subscriptions';
  let kind: SubscriptionKind = '5h';
  let period: UsagePeriod = '7d';
  let metric: Metric = 'cost';
  let date: string | undefined;
  let windowSelection: WindowSelection | undefined;
  let windowData: State<{ capturedAt: string; quotaUsage: QuotaUsage }> = {};
  let accountFilter: AccountFilter = 'enabled';
  let providerFilter = '';
  let autoRefresh: ReturnType<typeof setInterval> | undefined;

  const drawTabs = () => tabs.replaceChildren(choices('额度分析视图', { subscriptions: '订阅额度', usage: '用量账单' },
    mode, next => {
      if (mode === next) return;
      mode = next;
      syncRefreshTimer();
      render('额度分析视图' + next);
      refresh();
    }));

  function stateLine<T extends { capturedAt?: string }>(state: State<T>, name: string) {
    const text = state.value?.capturedAt ? ' · 上次读取 ' + timestamp(state.value.capturedAt) : '';
    const message = state.error ? name + ' · ' + state.error + text
      : state.request ? '正在读取' + name + '…' + text : name + text;
    const node = hint(message, Boolean(state.error));
    node.setAttribute('role', 'status');
    return node;
  }

  function load<T extends object>(state: State<T>, path: string, timeoutMs: number) {
    if (state.request) return state.request;
    state.error = undefined;
    state.request = api('quota-analysis/' + path, undefined, { timeoutMs }).then(body => {
      state.value = body as T;
    }, (error: unknown) => {
      state.error = error instanceof Error ? error.message : '暂时无法读取，稍后重试';
    }).finally(() => {
      state.request = undefined;
      render();
    });
    render();
    return state.request;
  }

  function readWindow() {
    if (!windowSelection || !accounts.value?.quotaHistorySupported) return;
    const { accountPin, windowIndex, windowName } = windowSelection;
    const window = accounts.value.quotas.find(item => item.accountPin === accountPin)?.windows[windowIndex];
    if (window?.name !== windowName) return;
    const query = new URLSearchParams({ ...windowSelection, windowIndex: String(windowSelection.windowIndex) });
    load(windowData, 'window-usage?' + query, 8000);
  }

  function refresh() {
    if (panel.hidden) return;
    if (mode === 'usage') load(usage, 'usage', 20000);
    else {
      load(subscriptions, 'subscriptions', 8000);
      if (hasAccounts) {
        const before = windowSelection;
        void load(accounts, 'accounts', 8000).then(() => {
          if (!panel.hidden && mode === 'subscriptions' && !accounts.error && before === windowSelection) readWindow();
        });
      }
    }
  }

  function syncRefreshTimer() {
    const active = !panel.hidden && mode === 'subscriptions' && !windowSelection && !document.hidden;
    if (active && autoRefresh === undefined) autoRefresh = setInterval(refresh, 60_000);
    if (!active && autoRefresh !== undefined) {
      clearInterval(autoRefresh);
      autoRefresh = undefined;
    }
  }

  function disclosure(key: string, title: Node, fill: () => Node[]) {
    const detail = el('details', 'quota-detail');
    const summary = el('summary');
    summary.dataset.quotaFocus = key;
    summary.append(title);
    detail.append(summary);
    detail.open = expanded.has(key);
    const body = el('div', 'quota-detail-body');
    detail.append(body);
    function update() {
      if (detail.open) {
        expanded.add(key);
        if (!body.hasChildNodes()) body.append(...fill());
      } else expanded.delete(key);
    }
    update();
    detail.addEventListener('toggle', () => { if (detail.isConnected) update(); });
    return detail;
  }

  function actualHistory(window: SubscriptionWindow) {
    const { left, readAt, history } = window;
    const points = history.filter(point => readAt === undefined || point.at < readAt).map(point => ({ at: point.at, value: point.left }));
    if (left !== undefined && readAt !== undefined) points.push({ at: readAt, value: left });
    return points;
  }

  function renderSubscriptions(parent: HTMLElement, now: number) {
    const { value } = subscriptions;
    parent.append(choices('订阅组窗口', kinds, kind, next => { kind = next; render(); }));
    const scope = hasAccounts ? '已启用账号的订阅读数' : '订阅读数 · 官方接口未提供启用状态';
    parent.append(stateLine(subscriptions, scope));
    if (!value) return;
    if (!value.subscriptions.historyAvailable) parent.append(hint('历史暂不可用，当前额度仍可查看', true));
    if (!value.subscriptions.groups.length) parent.append(hint(hasAccounts ? '已启用账号暂无可核对的订阅读数' : '本机暂无订阅额度'));
    for (const group of value.subscriptions.groups) {
      const readings = group.accounts.map(account => ({ account, window: account.windows.find(item => item.kind === kind) }));
      const forecasts = readings.map(({ window }) => group.comparable && window ? forecastSubscription(window, now) : undefined);
      const projection = projectSubscriptionGroup(forecasts, readings.length, now);
      const covered = projection.points[0]?.known ?? 0;
      const points = projection.points.flatMap(({ at, available }, i) => i > 0
        ? [{ at, value: projection.points[i - 1]!.available }, { at, value: available }] : [{ at, value: available }]);
      const title = group.provider + (value.subscriptions.groups.some(other => other.id !== group.id && other.provider === group.provider)
        ? ' · 组 ' + group.id.slice(-4) : '');
      const block = card(title, hint(covered + ' / ' + readings.length + ' 个订阅账号可预测'));
      if (group.comparable && covered > 0 && covered === readings.length) {
        block.append(plot('预计可用账号数', points, { key: group.id + '-' + kind, max: readings.length, unit: '个账号',
          resets: forecasts.flatMap(item => item?.resetAt ?? []), forecast: true }));
        if (projection.outage) block.append(hint('预计整组额度断档 ' + timestamp(projection.outage.startsAt) +
          ' 至 ' + timestamp(projection.outage.endsAt), true));
      } else block.append(hint(group.comparable ? '有效读数或历史不足，整组趋势待更新'
        : '该订阅组的额度口径暂不可比较'));
      for (const { account, window } of readings) {
        const name = '账号 ' + account.id.slice(-6);
        const left = window?.left;
        const stale = left !== undefined && subscriptionReadingStale(kind, window?.readAt, now);
        const remaining = left === undefined ? '供应商未提供' : '剩余 ' + percent(left);
        const reset = window?.resetsAt === undefined ? '重置时间未提供' : resetCountdown(new Date(window.resetsAt).toISOString(), now);
        block.append(disclosure('history-' + group.id + '-' + account.id, row(el('strong', '', name),
          el('span', 'tabular', remaining + ' · ' + reset + (stale ? ' · 读数过旧' : ''))), () => {
          if (!window) return [hint('这个账号暂无该窗口的读数')];
          const points = actualHistory(window);
          const read = window.readAt === undefined ? '上次读取时间未知' : '上次读取 ' + timestamp(window.readAt);
          return [hint(read + (window.resetsAt === undefined ? '' : ' · 重置 ' + timestamp(window.resetsAt))),
            plot('历史剩余额度', points, { key: 'history-' + group.id + '-' + account.id + '-' + kind, max: 100, unit: '%' }),
            ...(points.length ? [table('账号历史读数', ['时间', '剩余额度'],
              points.slice().reverse().map(point => [timestamp(point.at), percent(point.value)]))] : [])];
        }));
      }
      parent.append(block);
    }
  }

  function renderWindow(parent: HTMLElement, now: number) {
    if (!windowSelection) return;
    const { accountPin, windowIndex, windowName } = windowSelection;
    const account = accounts.value?.quotas.find(item => item.accountPin === accountPin);
    const window = account?.windows[windowIndex];
    const back = button('返回账号', 'quota-back', () => {
      windowSelection = undefined;
      syncRefreshTimer();
      render('window-' + accountPin + '-' + windowIndex);
    });
    parent.append(row(back));
    if (!account || !window || window.name !== windowName) {
      parent.append(hint('额度窗口已更新，请返回账号重新选择', true));
      return;
    }
    parent.append(card(account.displayLabel + ' · ' + [window.name, window.lane].filter(Boolean).join(' · '),
      ...windowSummary(window, now), quotaAccountStatus(account, now)));
    if (!accounts.value?.quotaHistorySupported) {
      parent.append(hint('当前配置只提供额度读数'));
      return;
    }
    const { value } = windowData;
    if (!value || windowData.request || windowData.error) parent.append(stateLine(windowData, '请求明细'));
    if (!value) return;
    const data = value.quotaUsage;
    const points = data.buckets.map(entry => ({ at: Date.parse(entry.startsAt), value: entry.calls }));
    parent.append(card('请求趋势',
      hint((data.scope === 'window' ? '当前额度窗口' : '近 24 小时') + ' · ' + timestamp(data.startsAt) +
        ' 至 ' + timestamp(data.endsAt) + ' · 请求 ' + number.format(data.calls) + ' 次'),
      ...(data.partial ? [hint('图表覆盖已读到的近期记录', true)] : []),
      plot('每 ' + windowLabel(data.bucketMinutes) + ' 请求数', points, {
        key: 'request-' + accountPin + '-' + windowIndex, max: Math.max(1, ...points.map(point => point.value)), unit: '次',
        timeRange: index => timestamp(data.buckets[index]!.startsAt) + '–' + timestamp(data.buckets[index]!.endsAt),
      })),
      card('按项目分布', data.projects.length ? table('项目分布', ['项目', '请求数', '占比'], data.projects.map(project =>
        [project.name, number.format(project.calls), proportion(project.name + ' 请求占比', project.calls, data.calls)])) : hint('这个时段暂无请求记录')),
      card('最近使用', data.recent.length ? table('最近请求', ['时间', '项目', 'Agent', '模型'], data.recent.map(entry =>
        [timestamp(entry.occurredAt), entry.project || '未归因项目', entry.agent, entry.model])) : hint('这个时段暂无使用记录')));
  }

  function renderAccounts(parent: HTMLElement, now: number) {
    if (!hasAccounts) return;
    parent.append(stateLine(accounts, '模型家族与账号'));
    if (!accounts.value) return;
    if (windowSelection) return renderWindow(parent, now);
    const all = accounts.value.quotas.filter(hasQuotaAccountData);
    const summary = quotaAccountSummary(all);
    const activeSummary = quotaAccountSummary(all.filter(account => account.enabled));
    const pool = accounts.value.quotas;
    const provider = el('select', 'quota-provider');
    provider.setAttribute('aria-label', '供应商');
    provider.dataset.quotaFocus = 'quota-provider';
    provider.append(new Option('全部供应商', ''));
    for (const [id, name] of summary.providers) provider.append(new Option(name, id));
    if (providerFilter && !summary.providers.some(([id]) => id === providerFilter)) providerFilter = '';
    provider.value = providerFilter;
    provider.addEventListener('change', () => { providerFilter = provider.value; render(); });

    parent.append(card('账号概览', stats([
      ['号池已启用', pool.filter(account => account.enabled).length + ' / ' + pool.length],
      ['需关注', String(summary.alerts)], ['启用账号重置卡', String(activeSummary.totalResets)],
      ['启用账号今日签到', activeSummary.checkinEnabled ? activeSummary.checkedIn + ' / ' + activeSummary.checkinEnabled : '—'],
    ]), row(choices('账号范围', accountFilters, accountFilter, next => { accountFilter = next; render(); }), provider)));

    const families = quotaFamilies(all);
    const activeFamilies = quotaFamilies(all.filter(quotaAccountActive));
    const subscriptionData = subscriptions.value?.subscriptions;
    let shownFamilies = 0;
    for (const family of families) {
      const displayed = family.accounts.filter(account => (!providerFilter || account.providerId === providerFilter) &&
        (accountFilter === 'all' || (accountFilter === 'enabled' ? account.enabled : quotaNeedsAttention(account))));
      if (!displayed.length) continue;
      shownFamilies++;
      const enabled = family.accounts.filter(account => account.enabled).length;
      const estimates = familyEstimates(family.accounts, now);
      const title = el('div', 'quota-family-summary');
      title.append(row(el('strong', '', family.name), el('span', 'tabular', '已启用 ' + enabled + ' / ' + family.accounts.length + ' 个账号')));
      if (estimates.length) title.append(...estimates.map(estimateReading));
      else title.append(hint('暂无启用账号可比较的当前窗口读数'));
      parent.append(disclosure('family-' + family.key, title, () => {
        const info = el('div', 'quota-detail-body');
        const activeFamily = activeFamilies.find(candidate => candidate.key === family.key);
        const groups = activeFamily && subscriptionData?.historyAvailable
          ? familySubscriptions(activeFamily, activeFamilies, subscriptionData) : [];
        const forecasts = el('div', 'quota-family-forecasts');
        for (const period of Object.keys(kinds) as SubscriptionKind[]) {
          const name = period === '5h' ? '5 小时额度预测' : '周额度预测';
          const { points, resets, covered, total } = forecastFamilyQuota(groups, period, now);
          const area = el('section', 'quota-family-forecast');
          area.append(el('h3', '', name));
          if (total) area.append(hint(covered + ' / ' + total + ' 个已启用订阅账号可预测'));
          const first = points[0];
          if (first) {
            area.append(plot('预计平均剩余 ' + percent(first.value), points, {
              key: family.key + '-' + period, max: 100, unit: '%', resets, forecast: true,
            }));
            if (resets[0] !== undefined) area.append(hint('最早重置 ' + timestamp(resets[0])));
          } else area.append(hint('此窗口有效读数或历史不足'));
          forecasts.append(area);
        }
        info.append(forecasts);
        for (const account of displayed) {
          const identity = account.displayLabel || '身份未提供';
          const accountSection = el('section', 'quota-account');
          accountSection.append(el('strong', '', identity), hint([account.providerName, account.planName].filter(Boolean).join(' · ')),
            quotaAccountStatus(account, now));
          if (!account.windows.length) accountSection.append(hint('暂无额度窗口'));
          account.windows.forEach((window, index) => {
            const picker = button(windowLine(window, now), 'window-' + account.accountPin + '-' + index, () => {
              windowSelection = { accountPin: account.accountPin, windowIndex: index, windowName: window.name };
              windowData = {};
              syncRefreshTimer();
              render('quota-back');
              content.scrollIntoView({ block: 'start' });
              readWindow();
            }, 'btn-ghost quota-window-choice');
            if (window.usedPercent !== undefined) picker.dataset.tone = quotaTone(window.usedPercent);
            accountSection.append(picker);
          });
          info.append(accountSection);
        }
        return [info];
      }));
    }
    if (!shownFamilies) parent.append(hint('当前筛选下暂无额度账号'));
  }

  function dayValue(day: UsageDay) {
    return metric === 'cost' ? completeCost(day) : metric === 'tokens' ? day.inputTokens + day.outputTokens : day.calls;
  }

  function valueLabel(value: number | undefined) {
    if (metric === 'cost') return costLabel(value);
    return value === undefined ? '—' : number.format(value) + (metric === 'tokens' ? ' Token' : ' 次');
  }

  function trends(days: UsageDay[], selected?: string) {
    const block = card('每日消耗趋势', choices('消耗指标', metrics, metric, next => { metric = next; render(); }));
    if (!days.length) { block.append(hint('该周期暂无每日消耗数据')); return block; }
    const values = days.map(dayValue).filter((value): value is number => value !== undefined);
    const peak = Math.max(0, ...values);
    const bars = el('div', 'quota-bars');
    bars.style.setProperty('--quota-days', String(days.length));
    const select = (value: string) => { date = toggleUsageDate(date, value); render(); };
    for (const day of days) {
      const value = dayValue(day);
      const pick = button('', 'day-' + day.date, () => select(day.date), 'quota-bar');
      pick.setAttribute('aria-pressed', String(day.date === selected));
      pick.setAttribute('aria-label', day.date + ' · ' + valueLabel(value));
      pick.title = day.date + ' · ' + valueLabel(value);
      const bar = el('span', 'quota-bar-fill', value === undefined ? '—' : '');
      bar.style.setProperty('--quota-bar', (peak > 0 && value !== undefined ? 100 * value / peak : 0) + '%');
      bar.dataset.value = value === undefined ? 'missing' : value === 0 ? 'zero' : 'known';
      pick.append(bar, el('small', '', day.date.slice(8)));
      bars.append(pick);
    }
    const chosen = days.find(day => day.date === selected);
    if (chosen) {
      const selectedReading = hint('已选 ' + chosen.date + ' · ' + valueLabel(dayValue(chosen)));
      selectedReading.setAttribute('aria-live', 'polite');
      block.append(selectedReading);
    }
    block.append(bars, hint(values.length ? '日峰值 ' + valueLabel(peak) +
      ' · 日均 ' + valueLabel(values.reduce((total, value) => total + value, 0) / values.length) : '该指标暂无有效读数'),
    disclosure('usage-days-table', el('span', '', '每日明细'), () => [
      table('每日消耗明细', ['日期', '请求数', 'Token', '费用'], days.map(day => [
        button(day.date, 'table-day-' + day.date, () => select(day.date), 'btn-ghost btn-sm'),
        number.format(day.calls), number.format(day.inputTokens + day.outputTokens), costLabel(completeCost(day)),
      ])),
    ]));
    return block;
  }

  function ranking(title: string, useCost: boolean, rows: { name: string; calls: number; tokens: number; costUsd: number; costComplete?: boolean }[]) {
    const metricValue = (row: typeof rows[number]) => useCost ? row.costUsd : row.tokens;
    const total = rows.reduce((sum, item) => sum + metricValue(item), 0);
    return card(title + (useCost ? '消耗排行' : ' Token 排行'), rows.length ? table(title + '消耗排行',
      [title, '请求数', 'Token', '费用', '占比'], rows.map((item, i) =>
        [String(i + 1) + '. ' + item.name, number.format(item.calls), number.format(item.tokens), costLabel(completeCost(item)),
          proportion(item.name + ' 消耗占比', metricValue(item), total)])) : hint('暂无消耗记录'));
  }

  function renderUsage(parent: HTMLElement) {
    parent.append(choices('账单周期', periods, period, next => {
      if (period === next) return;
      period = next;
      date = undefined;
      render();
    }),
      stateLine(usage, '用量账单'));
    if (!usage.value) return;
    const totals = usage.value.usage;
    const details = usageDetails(totals, period, date);
    if (period !== 'today') parent.append(trends([...totals[period].dailyBars].sort((a, b) => a.date.localeCompare(b.date)), details.date));
    parent.append(card(details.date ? details.date + ' 用量' : periods[period] + '用量', stats([
      ['请求数', number.format(details.calls)], ['Token', number.format(details.totalTokens)],
      ['缓存命中率', details.cacheHitPercent === undefined ? '—' : percent(details.cacheHitPercent)], ['费用 USD', costLabel(details.costUsd)],
    ])));
    if (hasAccounts) {
      const models = details.models.map(item => ({ ...item, name: item.model || '未命名模型' }));
      const agents = details.agents.map(item => ({ ...item, name: item.name || '未命名 Agent' }));
      parent.append(ranking('模型', details.costUsd !== undefined, models), ranking('Agent', details.costUsd !== undefined, agents));
    }
  }

  function render(focus?: string) {
    if (panel.hidden) return;
    const key = focus ?? (panel.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.quotaFocus : undefined);
    const body = el('div', 'form-stack');
    drawTabs();
    if (mode === 'usage') renderUsage(body);
    else {
      const now = Date.now();
      renderAccounts(body, now);
      if (!windowSelection) renderSubscriptions(body, now);
    }
    content.replaceChildren(body);
    if (key) [...panel.querySelectorAll<HTMLElement>('[data-quota-focus]')]
      .find(node => node.dataset.quotaFocus === key)?.focus({ preventScroll: true });
    const busy = mode === 'usage' ? usage.request : subscriptions.request || accounts.request || windowData.request;
    refreshButton.disabled = Boolean(busy);
    refreshButton.textContent = busy ? '读取中…' : '刷新';
  }

  refreshButton.addEventListener('click', refresh);
  document.addEventListener('magpie-view-changed', event => {
    if ((event as CustomEvent<string>).detail === 'quota-analysis') { render(); refresh(); }
    syncRefreshTimer();
  });
  document.addEventListener('visibilitychange', syncRefreshTimer);
  new MutationObserver(() => render()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (!panel.hidden) { render(); refresh(); }
  syncRefreshTimer();
}

const panel = document.querySelector<HTMLElement>('[data-panel="quota-analysis"]');
if (panel) mount(panel);
