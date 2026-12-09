import {
  completeCost, costLabel, familyEstimates, familySubscriptions, forecastFamilyQuota, nearestResetExpiry,
  quotaFamilies, quotaTone, quotaUnit, resetCountdown, toggleUsageDate, usageDetails, windowLabel,
} from '../../protocol/src/quotaAnalysis';
import type { QuotaAccount, UsagePeriod } from '../../protocol/src/quotaAnalysis';
import { forecastSubscription, projectSubscriptionGroup, subscriptionReadingStale } from '../../protocol/src/subscriptionForecast';
import type { SubscriptionKind, SubscriptionWindow } from '../../protocol/src/subscriptionForecast';
import type { Subscriptions } from '../../protocol/src/subscriptions';
import type { MagpieStateSnapshot, QuotaWindow, UsageDay } from '../../protocol/src/state';
import type { QuotaUsage } from '../../protocol/src/quota';

declare function api(path: string, data?: undefined, options?: { timeoutMs: number }): Promise<unknown>;

type Mode = 'subscriptions' | 'usage';
type Metric = 'cost' | 'tokens' | 'calls';
type Point = { at: number; value: number };
type WindowSelection = { accountPin: string; windowIndex: number; windowName: string };
type State<T> = { value?: T; error?: string; request?: Promise<void> };

const periods = { today: '今日', '7d': '近 7 天', '30d': '近 30 天' } as const;
const kinds = { '5h': '5 小时', week: '周额度' } as const;
const metrics = { cost: '花费 USD', tokens: 'Token', calls: '请求数' } as const;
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

function plot(label: string, points: readonly Point[], max: number, unit: string, resets: number[] = [], forecast = false) {
  const figure = el('figure', 'quota-plot');
  const first = points[0], last = points.at(-1);
  if (!first || !last) return hint('暂无曲线数据');
  const canvas = el('canvas');
  canvas.width = 900;
  canvas.height = 168;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label + '，范围 0 至 ' + max + ' ' + unit);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const theme = getComputedStyle(document.documentElement);
    const w = canvas.width, h = canvas.height;
    const x = (at: number) => first.at === last.at ? w / 2 : 2 + (w - 4) * (at - first.at) / (last.at - first.at);
    const y = (value: number) => h - 6 - (h - 12) * value / Math.max(max, 1);
    ctx.strokeStyle = theme.getPropertyValue('--border-strong').trim();
    ctx.lineWidth = 1.5;
    for (const mark of [0, max / 2, max]) {
      ctx.beginPath();
      ctx.moveTo(0, y(mark));
      ctx.lineTo(w, y(mark));
      ctx.stroke();
    }
    ctx.setLineDash([5, 6]);
    for (const reset of resets) {
      ctx.beginPath();
      ctx.moveTo(x(reset), 0);
      ctx.lineTo(x(reset), h);
      ctx.stroke();
    }
    ctx.setLineDash(forecast ? [10, 6] : []);
    ctx.strokeStyle = ctx.fillStyle = theme.getPropertyValue('--accent').trim();
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x(first.at), y(first.value));
    for (const point of points.slice(1)) ctx.lineTo(x(point.at), y(point.value));
    ctx.stroke();
    if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(x(first.at), y(first.value), 4, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  figure.append(hint(label + ' · 0–' + max + ' ' + unit), canvas,
    row(el('small', 'tabular', timestamp(first.at)), el('small', 'tabular', timestamp(last.at))));
  return figure;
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
  let bucketIndex: number | undefined;

  const drawTabs = () => tabs.replaceChildren(choices('额度分析视图', { subscriptions: '订阅额度', usage: '用量账单' },
    mode, next => {
      if (mode === next) return;
      mode = next;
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
    if (subscriptions.request || subscriptions.error || value) parent.append(stateLine(subscriptions, '订阅读数'));
    if (!value) return;
    if (!value.subscriptions.historyAvailable) parent.append(hint('历史暂不可用，当前额度仍可查看', true));
    if (!value.subscriptions.groups.length) parent.append(hint('本机暂无订阅额度'));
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
        block.append(plot('预计可用账号数', points, readings.length, '个', forecasts.flatMap(item => item?.resetAt ?? []), true));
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
            plot('历史剩余额度', points, 100, '%'),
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
    const back = button('返回账号', 'quota-back', () => { windowSelection = undefined; render('window-' + accountPin + '-' + windowIndex); });
    parent.append(row(back));
    if (!account || !window || window.name !== windowName) {
      parent.append(hint('额度窗口已更新，请返回账号重新选择', true));
      return;
    }
    parent.append(card(account.displayLabel + ' · ' + [window.name, window.lane].filter(Boolean).join(' · '), ...windowSummary(window, now)));
    if (!accounts.value?.quotaHistorySupported) {
      parent.append(hint('当前配置只提供额度读数'));
      return;
    }
    const { value } = windowData;
    if (!value || windowData.request || windowData.error) parent.append(stateLine(windowData, '请求明细'));
    if (!value) return;
    const data = value.quotaUsage;
    const index = Math.min(bucketIndex ?? data.buckets.length - 1, data.buckets.length - 1);
    const bucket = data.buckets[index];
    const move = (offset: number) => { bucketIndex = index + offset; render(); };
    const prev = button('上一时段', 'quota-window-prev', () => move(-1));
    const next = button('下一时段', 'quota-window-next', () => move(1));
    prev.disabled = index <= 0;
    next.disabled = index >= data.buckets.length - 1;
    parent.append(card('请求趋势',
      hint((data.scope === 'window' ? '当前额度窗口' : '近 24 小时') + ' · ' + timestamp(data.startsAt) +
        ' 至 ' + timestamp(data.endsAt) + ' · 请求 ' + number.format(data.calls) + ' 次'),
      ...(data.partial ? [hint('图表覆盖已读到的近期记录', true)] : []),
      plot('每 ' + windowLabel(data.bucketMinutes) + ' 请求数', data.buckets.map(entry => ({ at: Date.parse(entry.startsAt), value: entry.calls })),
        Math.max(1, ...data.buckets.map(entry => entry.calls)), '次'),
      ...(bucket ? [row(prev, el('span', 'tabular', timestamp(bucket.startsAt) + ' · ' + number.format(bucket.calls) + ' 次'), next)] : [])),
      card('按项目分布', data.projects.length ? table('项目分布', ['项目', '请求数', '占比'], data.projects.map(project =>
        [project.name, number.format(project.calls), data.calls ? percent(100 * project.calls / data.calls) : '—'])) : hint('这个时段暂无请求记录')),
      card('最近使用', data.recent.length ? table('最近请求', ['时间', '项目', 'Agent', '模型'], data.recent.map(entry =>
        [timestamp(entry.occurredAt), entry.project || '未归因项目', entry.agent, entry.model])) : hint('这个时段暂无使用记录')));
  }

  function renderAccounts(parent: HTMLElement, now: number) {
    if (!hasAccounts) return;
    parent.append(stateLine(accounts, '模型家族与账号'));
    if (!accounts.value) return;
    if (windowSelection) return renderWindow(parent, now);
    const families = quotaFamilies(accounts.value.quotas);
    const subscriptionData = subscriptions.value?.subscriptions;
    if (!families.length) parent.append(hint('本机暂无账号额度'));
    for (const family of families) {
      const estimates = familyEstimates(family.accounts, now);
      parent.append(disclosure('family-' + family.key, row(el('strong', '', family.name),
        el('span', 'tabular', family.accounts.length + ' 个账号' + (estimates[0] ? ' · ' +
          windowLabel(estimates[0].minutes) + ' · 剩余 ' + (estimates[0].relative
            ? percent(100 * estimates[0].remaining / estimates[0].limit)
            : amount(estimates[0].remaining, estimates[0].unit)) : ''))), () => {
        const info = el('div', 'quota-detail-body');
        for (const estimate of estimates) {
          const scope = [windowLabel(estimate.minutes), estimate.lane, estimate.accounts + ' 个账号'].filter(Boolean).join(' · ');
          info.append(hint(scope + ' · ' + (estimate.relative ? '平均剩余 ' + percent(100 * estimate.remaining / estimate.limit)
            : '剩余 ' + amount(estimate.remaining, estimate.unit) + ' / ' + amount(estimate.limit, estimate.unit))));
        }
        const forecast = subscriptionData?.historyAvailable
          ? forecastFamilyQuota(familySubscriptions(family, families, subscriptionData), kind, now) : undefined;
        const first = forecast?.points[0];
        if (forecast?.total) info.append(hint(kinds[kind] + ' · ' + forecast.covered + ' / ' + forecast.total + ' 个订阅账号可预测'));
        if (forecast && first) {
          info.append(plot('预计平均剩余 ' + percent(first.value), forecast.points, 100, '%', forecast.resets, true));
          if (forecast.resets[0] !== undefined) info.append(hint('最早重置 ' + timestamp(forecast.resets[0])));
        } else info.append(hint('暂无可归入家族的有效历史用于预测'));
        for (const account of family.accounts) {
          const identity = account.displayLabel || '身份未提供';
          const resets = account.resets;
          const expiry = resets && nearestResetExpiry(resets);
          const state = [account.providerName, account.planName, account.enabled ? undefined : '已停用',
            account.signInStatus === 'expired' ? '登录失效' : undefined,
            account.checkin?.enabled ? (account.checkin.checkedInToday ? '今日已签到' : '今日待签到') : undefined,
            resets ? '重置卡 ' + resets.count + ' 张' : undefined,
            expiry ? '最近到期 ' + timestamp(expiry) : undefined].filter(Boolean).join(' · ');
          const accountSection = el('section', 'quota-account');
          accountSection.append(el('strong', '', identity), hint(state));
          if (!account.windows.length) accountSection.append(hint('暂无额度窗口'));
          account.windows.forEach((window, index) => {
            const picker = button(windowLine(window, now), 'window-' + account.accountPin + '-' + index, () => {
              windowSelection = { accountPin: account.accountPin, windowIndex: index, windowName: window.name };
              bucketIndex = undefined;
              windowData = {};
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
          total ? percent(100 * metricValue(item) / total) : '—'])) : hint('暂无消耗记录'));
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
      body.append(choices('订阅窗口', kinds, kind, next => { kind = next; render(); }));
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
  });
  new MutationObserver(() => render()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (!panel.hidden) { render(); refresh(); }
}

const panel = document.querySelector<HTMLElement>('[data-panel="quota-analysis"]');
if (panel) mount(panel);
