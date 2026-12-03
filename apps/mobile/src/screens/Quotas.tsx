import type { MagpieStateSnapshot, UsageDay } from '@magpie-mobile/protocol';
import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, View, useWindowDimensions } from 'react-native';
import type { ScreenProps } from '../screenProps';
import { Button, Card, Chip, Label, Segmented, Sheet, usePalette } from '../ui';
import { ChoiceRow } from './ScreenModelPicker';
import { completeCost, costLabel } from './cost';
import { compactCount, dateTimeLabel, useScreenAction } from './screenHelpers';
import { nearestResetExpiry, quotaTone, resetChoices, resetCountdown, toggleUsageDate, usageDetails } from './quotaUsage';
import type { QuotaAccount, ResetChoice, UsagePeriod } from './quotaUsage';

const quotaTabs = ['订阅配额', '用量账单'] as const;
const periods: Record<UsagePeriod, string> = { today: '今日', '7d': '近 7 天', '30d': '近 30 天' };
const severityLabel = { success: '正常', warning: '接近上限', danger: '额度告急' } as const;
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const chartHeight = 92;
const chartSlotWidth = Platform.OS === 'android' ? 48 : 44;

function quotaLabel(quota: QuotaAccount) {
  return quota.displayLabel || (quota.kind === 'key' ? 'API Key 账号' : '订阅账号');
}

function QuotaWindow({ window, now }: { window: QuotaAccount['windows'][number]; now: number }) {
  const p = usePalette();
  const used = window.usedPercent;
  const tone = used === undefined ? undefined : quotaTone(used);
  return <View style={styles.window}>
    <View style={styles.row}>
      <Label weight="medium" size={13}>{window.name || '额度窗口'}</Label>
      {window.resetsAt && <Label tone="muted" size={12}>{resetCountdown(window.resetsAt, now)}</Label>}
    </View>
    {used !== undefined && tone && <>
      <View accessible accessibilityRole="progressbar" accessibilityLabel={`${window.name || '额度窗口'}用量，${severityLabel[tone]}`}
        accessibilityValue={{ min: 0, max: 100, now: used }}
        style={[styles.progress, { backgroundColor: tone === 'success' ? p.track : p[`${tone}Soft`] }]}>
        <View style={[styles.progressFill, { width: `${used}%`, backgroundColor: p[tone] }]} />
      </View>
      <Label tone={tone} size={12} weight="medium">{percent.format(used)}% 已用 · {severityLabel[tone]}</Label>
    </>}
    {window.displayText ? <Label tone="muted" size={12}>{window.displayText}</Label>
      : used === undefined && <Label tone="muted" size={12}>暂无用量数据</Label>}
  </View>;
}

function ResetControls({ quota, index, now, disabled, onAutoSpend, onOpen }: {
  quota: QuotaAccount; index: number; now: number; disabled: boolean;
  onAutoSpend: (enabled: boolean) => void; onOpen: () => void;
}) {
  const p = usePalette();
  const resets = quota.resets;
  if (!resets) return null;
  const choices = resetChoices(quota);
  const breakdown = resets.byWindow ? choices.flatMap(choice => choice.count === undefined ? [] : [`${choice.shortLabel} ×${choice.count}`]) : [];
  const expiry = nearestResetExpiry(resets);
  const canSpend = choices.some(choice => choice.available);
  return <View style={[styles.resetPanel, { backgroundColor: p.primarySoft, borderColor: p.border }]}>
    <Label weight="bold" size={14}>{!resets.byWindow && resets.team !== undefined ? '团队重置卡' : '重置卡'} ×{resets.count}</Label>
    {breakdown.length > 0 && <Label size={12}>{breakdown.join(' · ')}</Label>}
    {expiry ? <Label tone="muted" size={12}>
      {Date.parse(expiry) <= now ? '最近到期时间已过' : '最近到期'} · {dateTimeLabel(expiry)}
    </Label> : resets.count > 0 && <Label tone="muted" size={12}>未提供到期时间</Label>}
    {!canSpend && resets.count > 0 && <Label tone="muted" size={12}>暂无可用窗口，请刷新配额。</Label>}
    <View style={styles.row}>
      <View style={styles.switchRow}>
        <Label size={13} weight="medium">临期自动用</Label>
        <Switch testID={`quota-auto-reset-${index}`} accessibilityLabel={`${quotaLabel(quota)}，临期自动用重置卡`}
          value={resets.autoSpendExpiring} onValueChange={onAutoSpend} disabled={disabled}
          trackColor={{ false: p.track, true: p.success }} ios_backgroundColor={p.track}
          thumbColor={resets.autoSpendExpiring ? p.surface : p.muted} hitSlop={8} />
      </View>
      <Button label="使用重置卡" disabled={disabled || !canSpend} onPress={onOpen} testID={`quota-reset-open-${index}`} />
    </View>
  </View>;
}

function QuotaList({ quotas, pending, allowedProvider, onAutoSpend, onOpenReset }: {
  quotas: QuotaAccount[]; pending: boolean; allowedProvider?: string;
  onAutoSpend: (accountPin: string, enabled: boolean) => void; onOpenReset: (accountPin: string) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const needsClock = quotas.some(quota => quota.windows.some(window => window.resetsAt) ||
    (quota.resets && nearestResetExpiry(quota.resets)));
  useEffect(() => {
    if (!needsClock) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [needsClock]);
  if (!quotas.length) return <Card><Label tone="muted">暂无订阅配额。可点按「刷新」从 Mac 获取最新信息。</Label></Card>;
  return <>{quotas.map((quota, index) => {
    const checkin = quota.checkin;
    return <Card key={quota.accountPin}>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Label weight="bold" size={16}>{quota.providerName || '供应商'}{quota.planName && quota.planName !== quota.providerName ? ` · ${quota.planName}` : ''}</Label>
          <Label tone="muted" size={12}>{quotaLabel(quota)}</Label>
        </View>
        {checkin?.enabled && <Chip tone={checkin.checkedInToday ? 'success' : 'neutral'}
          label={checkin.checkedInToday ? `今日已签${checkin.streakDays ? ` · 连续 ${checkin.streakDays} 天` : ''}` : '今日待签到'} />}
      </View>
      {quota.signInStatus === 'expired' && <Label tone="warning" size={12}>登录已失效，请在 Mac 上重新登录。</Label>}
      {!quota.enabled && <Label tone="muted" size={12}>该账号已停用。</Label>}
      {quota.windows.map((window, windowIndex) => <QuotaWindow key={`${window.name}-${windowIndex}`} window={window} now={now} />)}
      {!quota.windows.length && <Label tone="muted" size={12}>暂无配额窗口</Label>}
      <ResetControls quota={quota} index={index} now={now} disabled={pending || !!allowedProvider}
        onAutoSpend={enabled => onAutoSpend(quota.accountPin, enabled)} onOpen={() => onOpenReset(quota.accountPin)} />
    </Card>;
  })}</>;
}

function ResetSheet({ quota, pending, onClose, onConfirm }: {
  quota: QuotaAccount; pending: boolean; onClose: () => void; onConfirm: (window: ResetChoice['key']) => void;
}) {
  const choices = resetChoices(quota);
  const [selection, setSelection] = useState<ResetChoice['key'] | undefined>(() =>
    choices.length === 1 && choices[0]?.available ? choices[0].key : undefined,
  );
  const [confirm, setConfirm] = useState(false);
  const selected = choices.find(choice => choice.key === selection && choice.available);
  return <Sheet title={confirm ? '确认使用重置卡' : '使用重置卡'} onClose={onClose}>
    <Label weight="medium">{quota.providerName} · {quotaLabel(quota)}</Label>
    {confirm ? <>
      {selected ? <Label tone="muted">将消耗 1 张重置卡，用于「{selected.label}」。此操作无法撤销。</Label>
        : <Label tone="warning">此窗口已无可用重置卡，请返回重新选择。</Label>}
      <Button label={pending ? '正在重置…' : '确认使用'} variant="danger" testID="quota-reset-confirm"
        disabled={pending || !selected} onPress={() => { if (selected) onConfirm(selected.key); }} />
      <Button label="返回选择" variant="secondary" disabled={pending} testID="quota-reset-back" onPress={() => setConfirm(false)} />
    </> : <>
      <Label tone="muted">请选择需要重置的额度窗口。选定后还需确认，不会立即消耗重置卡。</Label>
      {choices.map(choice => <ChoiceRow key={choice.key} label={choice.label} selected={choice.key === selection}
        caption={choice.count === undefined ? '余量未按窗口列出' : `剩余 ${choice.count} 张`}
        disabled={pending || !choice.available} testID={`quota-reset-window-${choice.key}`} onPress={() => setSelection(choice.key)} />)}
      <Button label="下一步" disabled={pending || !selected} testID="quota-reset-next" onPress={() => setConfirm(true)} />
    </>}
  </Sheet>;
}

function UsageTrend({ days, selectedDate, onSelect }: { days: UsageDay[]; selectedDate?: string; onSelect: (date: string) => void }) {
  const p = usePalette();
  const { fontScale } = useWindowDimensions();
  const [showData, setShowData] = useState(false);
  const [width, setWidth] = useState(0);
  const peak = days.reduce((max, day) => Math.max(max, completeCost(day) ?? 0), 0);
  const hasUnpriced = days.some(day => completeCost(day) === undefined);
  const selected = days.find(day => day.date === selectedDate);
  const minSlotWidth = Math.max(chartSlotWidth, 30 * fontScale);
  const slotWidth = Math.max(minSlotWidth, width / Math.max(days.length, 1));
  const scrolls = width > 0 && minSlotWidth * days.length > width;
  return <Card>
    <View style={styles.row}>
      <Label size={16} weight="bold">每日消耗趋势</Label>
      {days.length > 0 && <Chip label="查看数据" testID="usage-chart-data" onPress={() => setShowData(true)} />}
    </View>
    {!days.length ? <Label tone="muted">该周期暂无每日消耗数据。</Label> : <>
      <View accessibilityLiveRegion="polite">
        <Label size={12} tone={selected ? 'text' : 'muted'}>
          {selected ? `已选 ${selected.date} · ${costLabel(completeCost(selected))} · 再点恢复汇总` : '每日花费（USD） · 点按日期查看当天用量'}
        </Label>
      </View>
      <View onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        <ScrollView horizontal showsHorizontalScrollIndicator={scrolls}>
          {days.map(day => {
            const active = day.date === selectedDate;
            const amount = completeCost(day);
            const height = amount !== undefined && peak > 0 ? amount / peak * chartHeight : 0;
            return <Pressable key={day.date} testID={`usage-day-${day.date}`} accessibilityRole="button"
              accessibilityLabel={`${day.date}，${amount === undefined ? costLabel(amount) : `花费 ${costLabel(amount)}`}`}
              accessibilityHint={active ? '恢复周期汇总' : '查看当天用量'} accessibilityState={{ selected: active }}
              onPress={() => onSelect(day.date)} style={({ pressed }) => [styles.chartSlot, { width: slotWidth, opacity: pressed ? 0.75 : 1 }]}>
              <View style={[styles.chartBaseline, { borderBottomColor: p.border }]}>
                {amount === undefined ? <Label size={12} tone={active ? 'primary' : 'muted'}>—</Label>
                  : height > 0 ? <View style={[styles.bar, { height: Math.max(1, height), backgroundColor: active ? p.primary : p.muted, opacity: active ? 1 : 0.72 }]} />
                    : <View style={[styles.zeroMark, { borderColor: active ? p.primary : p.muted }]} />}
              </View>
              <Label size={11} tone={active ? 'text' : 'muted'} weight={active ? 'bold' : 'normal'}>{day.date.slice(5).replace('-', '/')}</Label>
            </Pressable>;
          })}
        </ScrollView>
      </View>
      {hasUnpriced && <Label size={12} tone="muted">— 表示该日金额未计价。</Label>}
      {scrolls && <Label size={12} tone="muted">横向滑动可查看全部日期。</Label>}
    </>}
    {showData && <Sheet title="每日消耗明细" onClose={() => setShowData(false)}>
      {days.map(day => <ChoiceRow key={day.date} label={day.date} caption={costLabel(completeCost(day))}
        selected={day.date === selectedDate} testID={`usage-table-day-${day.date}`}
        onPress={() => { onSelect(day.date); setShowData(false); }} />)}
    </Sheet>}
  </Card>;
}

function Rankings({ title, rows }: { title: string; rows: Array<{ id: string; name: string; tokens: number; costUsd: number; costComplete?: boolean }> }) {
  const p = usePalette();
  return <Card>
    <Label weight="bold" size={15}>{title}</Label>
    {rows.length ? rows.map((row, index) => <View key={row.id} style={[styles.rank, { borderColor: p.border }]}>
      <View style={styles.copy}>
        <Label weight="medium">{index + 1}. {row.name}</Label>
        <Label size={12} tone="muted">{compactCount(row.tokens)} Token</Label>
      </View>
      <Label weight="medium" tone={row.costComplete ? 'text' : 'muted'}>{costLabel(completeCost(row))}</Label>
    </View>) : <Label tone="muted">暂无消耗记录</Label>}
  </Card>;
}

function UsageLedger({ usage }: { usage: MagpieStateSnapshot['usage'] }) {
  const [period, setPeriod] = useState<UsagePeriod>('7d');
  const [selectedDate, setSelectedDate] = useState<string>();
  const details = usageDetails(usage, period, selectedDate);
  const days = useMemo(() => period === 'today' ? [] : [...usage[period].dailyBars].sort((a, b) => a.date.localeCompare(b.date)), [usage, period]);
  const prefix = details.date || period === 'today' ? '当日' : '周期';
  return <>
    <Segmented values={Object.values(periods)} selected={periods[period]} onChange={label => {
      const next = (Object.keys(periods) as UsagePeriod[]).find(key => periods[key] === label);
      if (next && next !== period) { setPeriod(next); setSelectedDate(undefined); }
    }} />
    {period !== 'today' && <UsageTrend key={period} days={days} selectedDate={details.date}
      onSelect={date => setSelectedDate(current => toggleUsageDate(current, date))} />}
    <View style={styles.metricRow}>
      <Card style={styles.metric}>
        <Label size={12} tone="muted">{prefix}请求</Label>
        <Label size={20} weight="bold">{compactCount(details.calls)}</Label>
      </Card>
      <Card style={styles.metric}>
        <Label size={12} tone="muted">{prefix} Token</Label>
        <Label size={20} weight="bold">{compactCount(details.totalTokens)}</Label>
      </Card>
    </View>
    <View style={styles.metricRow}>
      <Card style={styles.metric}>
        <Label size={12} tone="muted">缓存命中</Label>
        <Label size={20} weight="bold" tone={details.cacheHitPercent === undefined ? 'muted' : 'success'}>
          {details.cacheHitPercent === undefined ? '—' : `${percent.format(details.cacheHitPercent)}%`}
        </Label>
      </Card>
      <Card style={styles.metric}>
        <Label size={12} tone="muted">{prefix}花费</Label>
        <Label size={20} weight="bold" tone={details.costUsd === undefined ? 'muted' : 'text'}>{costLabel(details.costUsd)}</Label>
      </Card>
    </View>
    <Rankings title={details.costUsd === undefined ? '模型 Token 排行' : '模型消耗排行'} rows={details.models.map(row => ({ ...row, id: row.model, name: row.model || '未命名模型' }))} />
    <Rankings title={details.costUsd === undefined ? 'Agent Token 排行' : 'Agent 消耗排行'} rows={details.agents.map(row => ({ ...row, id: row.agent, name: row.name || '未命名 Agent' }))} />
  </>;
}

function QuotasScreen({ snapshot, run }: Pick<ScreenProps, 'snapshot' | 'run'>) {
  const [tab, setTab] = useState<string>(quotaTabs[0]);
  const [toolbarAction, setToolbarAction] = useState<'checkin' | 'refresh'>();
  const [chooseRefresh, setChooseRefresh] = useState(false);
  const [resetPin, setResetPin] = useState<string>();
  const { pending, execute } = useScreenAction(run);
  const { allowedProvider } = snapshot;
  const quotas = snapshot.quotas.filter(quota => quota.kind === 'account' || quota.planName || quota.windows.length || quota.checkin || quota.resets);
  const canCheckIn = !allowedProvider && quotas.some(quota => quota.enabled && quota.signInStatus === 'ok' && quota.checkin?.enabled && !quota.checkin.checkedInToday);
  const refreshTargets = [...new Map([...snapshot.providers, ...quotas]
    .filter(({ providerId }) => !allowedProvider || providerId === allowedProvider)
    .map(({ providerId, providerName }) => [providerId, providerName])).entries()];
  const resetQuota = !allowedProvider ? quotas.find(quota => quota.accountPin === resetPin && quota.resets) : undefined;
  const showingQuota = tab === quotaTabs[0];

  async function checkin() {
    setToolbarAction('checkin');
    await execute('签到失败', 'account.checkin', {});
    setToolbarAction(undefined);
  }

  async function refresh(providerId: string) {
    setChooseRefresh(false);
    setToolbarAction('refresh');
    await execute('刷新配额失败', 'quota.refresh', { providerId });
    setToolbarAction(undefined);
  }

  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
    <View style={styles.row}>
      <Label size={22} weight="bold">{showingQuota ? '额度用量' : '用量账单'}</Label>
      {showingQuota && <View style={styles.row}>
        <Button label={toolbarAction === 'checkin' ? '签到中…' : '一键签到'} disabled={pending || !canCheckIn}
          testID="quotas-checkin" onPress={() => void checkin()} />
        <Button label={toolbarAction === 'refresh' ? '刷新中…' : '刷新'} variant="secondary" disabled={pending || refreshTargets.length === 0}
          testID="quotas-refresh" onPress={() => {
            if (refreshTargets.length === 1 && refreshTargets[0]) void refresh(refreshTargets[0][0]);
            else if (refreshTargets.length > 1) setChooseRefresh(true);
          }} />
      </View>}
    </View>
    <Segmented values={quotaTabs} selected={tab} onChange={setTab} />
    {showingQuota && allowedProvider && <Label tone="muted" size={12}>供应商白名单模式：不执行全局签到，其他供应商的配额仅供查看。</Label>}
    {showingQuota ? <QuotaList quotas={quotas} pending={pending} allowedProvider={allowedProvider} onOpenReset={setResetPin}
      onAutoSpend={(accountPin, enabled) => void execute('更改临期自动用失败', 'quota.setAutoReset', { accountPin, enabled })} />
      : <UsageLedger usage={snapshot.usage} />}
    {showingQuota && chooseRefresh && <Sheet title="刷新供应商配额" onClose={() => setChooseRefresh(false)}>
      {refreshTargets.map(([providerId, name], index) => <ChoiceRow key={providerId} label={name || providerId}
        onPress={() => void refresh(providerId)} disabled={pending} testID={`quotas-refresh-provider-${index}`} />)}
    </Sheet>}
    {resetQuota && <ResetSheet key={resetQuota.accountPin} quota={resetQuota} pending={pending}
      onClose={() => { if (!pending) setResetPin(undefined); }}
      onConfirm={window => {
        const accountPin = resetQuota.accountPin;
        void execute('未确认重置结果，请先刷新配额', 'quota.spendReset', window === 'generic' ? { accountPin } : { accountPin, window })
          .then(() => setResetPin(current => current === accountPin ? undefined : current));
      }} />}
  </ScrollView>;
}

export function Quotas({ snapshot, run }: ScreenProps) {
  return <QuotasScreen key={snapshot.macInfo.macId} snapshot={snapshot} run={run} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  copy: { flexGrow: 1, flexShrink: 1, minWidth: 112, gap: 3 },
  window: { gap: 5, paddingVertical: 3 },
  progress: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  resetPanel: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 5 },
  switchRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 48, gap: 6 },
  chartSlot: { gap: 4, paddingBottom: 2, alignItems: 'center' },
  chartBaseline: { width: '100%', height: chartHeight + 2, alignItems: 'center', justifyContent: 'flex-end', borderBottomWidth: StyleSheet.hairlineWidth },
  bar: { width: 20, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  zeroMark: { width: 5, height: 5, borderRadius: 3, borderWidth: 1 },
  metricRow: { flexDirection: 'row', gap: 10 },
  metric: { flex: 1, minWidth: 0, gap: 5 },
  rank: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
});
