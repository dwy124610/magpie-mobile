import type { MagpieStateSnapshot, UsageDay, QuotaAccount, UsagePeriod } from '@magpie-mobile/protocol';
import { memo, useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { FlatList, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useClockValue } from '../clock';
import type { Companion } from '../companion';
import { DonutChart, EmptyIllustration, ProportionBar, RingGauge, TrendBarChart } from '../charts';
import { BrandBadge, Icon, brandColor } from '../icons';
import type { ScreenProps } from '../screenProps';
import { BadgePill, Button, Card, Chip, Label, Section, Segmented, Sheet, StatTile, usePalette } from '../ui';
import { formatAccountIdentity, shortModelName } from './accountDisplay';
import { ChoiceRow } from './ScreenModelPicker';
import { completeCost, costLabel, nearestResetExpiry, quotaTone, resetCountdown, toggleUsageDate, usageDetails } from '@magpie-mobile/protocol';
import { compactCount, dateTimeLabel, useScreenAction } from './screenHelpers';
import { QuotaDrilldown } from './QuotaDrilldown';
import { resetChoices } from './quotaUsage';
import type { ResetChoice } from './quotaUsage';

const quotaTabs = ['订阅配额', '用量账单'] as const;
const periods: Record<UsagePeriod, string> = { today: '今日', '7d': '近 7 天', '30d': '近 30 天' };
const severityLabel = { success: '正常', warning: '接近上限', danger: '额度告急' } as const;
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
type TrendMetric = 'cost' | 'tokens' | 'calls';
const TREND_METRICS: ReadonlyArray<{ key: TrendMetric; label: string }> = [
  { key: 'cost', label: '花费 USD' },
  { key: 'tokens', label: 'Token' },
  { key: 'calls', label: '请求数' },
];

function quotaDisplayName(quota: QuotaAccount) {
  const id = formatAccountIdentity(quota);
  return id.secondary ? `${id.primary} (${id.secondary})` : id.primary;
}

function primaryWindowUsage(quota: QuotaAccount): { used: number; name: string } | undefined {
  const candidates = quota.windows.filter(w => w.usedPercent !== undefined && !w.aside);
  const pool = candidates.length ? candidates : quota.windows.filter(w => w.usedPercent !== undefined);
  if (!pool.length) return undefined;
  const peak = pool.reduce((best, cur) => (cur.usedPercent! > best.usedPercent! ? cur : best), pool[0]!);
  return { used: peak.usedPercent!, name: peak.name || '额度' };
}

function Countdown({ until }: { until: string }) {
  const label = useClockValue(now => resetCountdown(until, now));
  return <Label tone="muted" size={12}>{label}</Label>;
}

function ResetExpiry({ expiry }: { expiry: string }) {
  const expired = useClockValue(now => Date.parse(expiry) <= now);
  return <Label tone="muted" size={12}>{expired ? '最近到期时间已过' : '最近到期'} · {dateTimeLabel(expiry)}</Label>;
}

const QuotaWindow = memo(function QuotaWindow({ window }: { window: QuotaAccount['windows'][number] }) {
  const p = usePalette();
  const used = window.usedPercent;
  const tone = used === undefined ? undefined : quotaTone(used);
  return <View style={styles.window}>
    <View style={styles.row}>
      <View style={styles.inlineRow}>
        <Label weight="medium" size={13.5}>{window.name || '额度窗口'}</Label>
        {used !== undefined && tone && tone !== 'success' && <BadgePill label={severityLabel[tone]} tone={tone} />}
      </View>
      {window.resetsAt && (
        <View style={styles.inlineRow}>
          <Icon name="clock" size={12} color={p.muted} />
          <Countdown until={window.resetsAt} />
        </View>
      )}
    </View>
    {used !== undefined && tone && <>
      <View accessible accessibilityRole="progressbar" accessibilityLabel={`${window.name || '额度窗口'}用量，${severityLabel[tone]}`}
        accessibilityValue={{ min: 0, max: 100, now: used }}
        style={[styles.progress, { backgroundColor: tone === 'success' ? p.track : p[`${tone}Soft`] }]}>
        <View style={[styles.progressFill, { width: `${used}%`, backgroundColor: p[tone] }]} />
      </View>
      <View style={styles.row}>
        <Label tone={tone} size={12} weight="medium">{percent.format(used)}% 已用</Label>
        {!!window.displayText && <Label tone="muted" size={12}>{window.displayText}</Label>}
      </View>
    </>}
    {used === undefined && (
      <Label tone="muted" size={12}>{window.displayText || '暂无用量数据'}</Label>
    )}
  </View>;
});

function ResetControls({ quota, index, disabled, onAutoSpend, onOpen }: {
  quota: QuotaAccount; index: number; disabled: boolean;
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
    <View style={styles.row}>
      <View style={styles.inlineRow}>
        <Icon name="ticket" size={15} color={p.primary} />
        <Label weight="bold" size={14} tone="primary">{!resets.byWindow && resets.team !== undefined ? '团队重置卡' : '重置卡'} ×{resets.count}</Label>
      </View>
      {breakdown.length > 0 && <Label size={12} tone="primary">{breakdown.join(' · ')}</Label>}
    </View>
    {expiry ? (
      <View style={styles.inlineRow}>
        <Icon name="clock" size={12} color={p.muted} />
        <ResetExpiry expiry={expiry} />
      </View>
    ) : resets.count > 0 && <Label tone="muted" size={12}>未提供到期时间</Label>}
    {!canSpend && resets.count > 0 && <Label tone="muted" size={12}>暂无可用窗口，请刷新配额。</Label>}
    <View style={styles.row}>
      <View style={styles.switchRow}>
        <Label size={13} weight="medium">临期自动用</Label>
        <Switch testID={`quota-auto-reset-${index}`} accessibilityLabel={`${quotaDisplayName(quota)}，临期自动用重置卡`}
          value={resets.autoSpendExpiring} onValueChange={onAutoSpend} disabled={disabled}
          trackColor={{ false: p.track, true: p.success }} ios_backgroundColor={p.track}
          thumbColor={resets.autoSpendExpiring ? p.surface : p.muted} hitSlop={8} />
      </View>
      <Button icon="ticket" label="使用重置卡" disabled={disabled || !canSpend} onPress={onOpen} testID={`quota-reset-open-${index}`} />
    </View>
  </View>;
}

type QuotaActions = { onAutoSpend: (accountPin: string, enabled: boolean) => void; onOpenReset: (accountPin: string) => void };

function QuotaList({ quotas, pending, allowedProvider, onAutoSpend, onOpenReset, header }: QuotaActions & {
  quotas: QuotaAccount[]; pending: boolean; allowedProvider?: string; header: ReactNode;
}) {
  const [filter, setFilter] = useState<'all' | 'alert' | string>('all');

  const stats = useMemo(() => {
    let alerts = 0;
    let totalResets = 0;
    let checkinEnabled = 0;
    let checkedIn = 0;
    const providers = new Map<string, string>();
    for (const q of quotas) {
      providers.set(q.providerId, q.providerName || q.providerId);
      const peak = primaryWindowUsage(q);
      if (q.signInStatus === 'expired' || (peak && peak.used >= 80)) alerts++;
      totalResets += q.resets?.count ?? 0;
      if (q.checkin?.enabled) {
        checkinEnabled++;
        if (q.checkin.checkedInToday) checkedIn++;
      }
    }
    return { alerts, totalResets, checkinEnabled, checkedIn, providers: [...providers] };
  }, [quotas]);

  const filtered = useMemo(() => {
    if (filter === 'all') return quotas;
    if (filter === 'alert') {
      return quotas.filter(q => {
        const peak = primaryWindowUsage(q);
        return q.signInStatus === 'expired' || !q.enabled || (peak !== undefined && peak.used >= 80);
      });
    }
    return quotas.filter(q => q.providerId === filter);
  }, [quotas, filter]);

  if (!quotas.length) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {header}
      <Card style={styles.emptyCard}>
        <EmptyIllustration kind="quotas" size={76} />
        <Label weight="bold" size={15}>暂无订阅配额</Label>
        <Label tone="muted" size={12} style={{ textAlign: 'center' }}>可点按右上角「刷新」从 Mac 获取最新订阅配额信息。</Label>
      </Card>
      </ScrollView>
    );
  }

  const listHeader = <View style={styles.listHeader}>
    {header}
    <View style={styles.kpiRow}>
      <StatTile icon="gauge" label="监控账号" value={String(quotas.length)}
        sub={stats.alerts > 0 ? `${stats.alerts} 需关注` : undefined} tone={stats.alerts > 0 ? 'warning' : 'success'} />
      <StatTile icon="ticket" label="重置卡" value={`${stats.totalResets}`} tone="primary" />
      <StatTile icon="calendar" label="每日签到"
        value={stats.checkinEnabled > 0 ? `${stats.checkedIn}/${stats.checkinEnabled}` : '—'}
        sub={stats.checkinEnabled > 0 && stats.checkedIn < stats.checkinEnabled ? '有待签到' : undefined}
        tone={stats.checkinEnabled > 0 && stats.checkedIn === stats.checkinEnabled ? 'success' : 'neutral'} />
    </View>

    {(stats.providers.length > 1 || stats.alerts > 0) && (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterBar}>
        <Chip icon="layers" label={`全部 (${quotas.length})`} selected={filter === 'all'} onPress={() => setFilter('all')} />
        {stats.alerts > 0 && (
          <Chip icon="alert" label={`需关注 (${stats.alerts})`} selected={filter === 'alert'} onPress={() => setFilter(f => f === 'alert' ? 'all' : 'alert')} />
        )}
        {stats.providers.length > 1 && stats.providers.map(([pid, pname]) => (
          <Chip key={pid} label={pname} selected={filter === pid} onPress={() => setFilter(f => f === pid ? 'all' : pid)} />
        ))}
      </ScrollView>
    )}

    {!filtered.length && <Card><Label tone="muted">当前筛选下暂无配额记录。</Label></Card>}
  </View>;

  return <FlatList style={styles.screen} contentContainerStyle={styles.content} testID="quotas-list"
    data={filtered} keyExtractor={quota => quota.accountPin} ListHeaderComponent={listHeader}
    initialNumToRender={4} maxToRenderPerBatch={3} windowSize={5}
    renderItem={({ item, index }) => <QuotaCard quota={item} index={index} disabled={pending || !!allowedProvider}
      onAutoSpend={onAutoSpend} onOpenReset={onOpenReset} />} />;
}

const QuotaCard = memo(function QuotaCard({ quota, index, disabled, onAutoSpend, onOpenReset }: QuotaActions & {
  quota: QuotaAccount; index: number; disabled: boolean;
}) {
      const p = usePalette();
      const checkin = quota.checkin;
      const identity = formatAccountIdentity(quota);
      const peak = primaryWindowUsage(quota);
      const peakTone = peak ? quotaTone(peak.used) : undefined;
      const hasStatusBadges = !quota.enabled || quota.signInStatus === 'expired' || Boolean(checkin?.enabled);
      return <Card renderToHardwareTextureAndroid>
        <View style={styles.quotaHead}>
          <BrandBadge id={quota.providerId} label={quota.providerName} size={38} />
          <View style={styles.copy}>
            <View style={styles.inlineRow}>
              <Label weight="bold" size={16} numberOfLines={1} style={{ flexShrink: 1 }}>{quota.providerName || '供应商'}</Label>
              {!!identity.planBadge && <BadgePill label={identity.planBadge} tone="primary" />}
            </View>
            <View style={[styles.accountTagBox, { backgroundColor: p.soft }]}>
              <Icon name={quota.kind === 'key' ? 'key' : 'mail'} size={13} color={p.primary} />
              <View style={styles.accountTagCopy}>
                <Label size={13.5} weight="medium" numberOfLines={1}>{identity.primary}</Label>
                {!!identity.secondary && <Label size={12} tone="muted" numberOfLines={1}>{identity.secondary}</Label>}
              </View>
            </View>
          </View>
          {peak && peakTone && (
            <RingGauge percent={peak.used} size={48} strokeWidth={5} color={p[peakTone]}
              label={`${Math.round(peak.used)}%`} />
          )}
        </View>

        {hasStatusBadges && (
          <View style={[styles.inlineRow, styles.wrap]}>
            {!quota.enabled && <BadgePill icon="alert" label="已停用" />}
            {quota.signInStatus === 'expired' && <BadgePill icon="alert" label="登录失效 · 请在 Mac 重登" tone="warning" />}
            {checkin?.enabled && (
              <BadgePill icon={checkin.checkedInToday ? 'flame' : 'calendar'}
                tone={checkin.checkedInToday ? 'success' : 'neutral'}
                label={checkin.checkedInToday ? `今日已签${checkin.streakDays ? ` · 连签 ${checkin.streakDays} 天` : ''}` : '今日待签到'} />
            )}
          </View>
        )}

        {quota.windows.map((window, windowIndex) => <QuotaWindow key={`${window.name}-${windowIndex}`} window={window} />)}
        {!quota.windows.length && <Label tone="muted" size={12}>暂无配额窗口</Label>}
        <ResetControls quota={quota} index={index} disabled={disabled}
          onAutoSpend={enabled => onAutoSpend(quota.accountPin, enabled)} onOpen={() => onOpenReset(quota.accountPin)} />
      </Card>;
});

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
    <Label weight="medium">{quota.providerName} · {quotaDisplayName(quota)}</Label>
    {confirm ? <>
      {selected ? <Label tone="muted">将消耗 1 张重置卡，用于「{selected.label}」。此操作无法撤销。</Label>
        : <Label tone="warning">此窗口已无可用重置卡，请返回重新选择。</Label>}
      <Button icon="ticket" label={pending ? '正在重置…' : '确认使用'} variant="danger" testID="quota-reset-confirm"
        disabled={pending || !selected} onPress={() => { if (selected) onConfirm(selected.key); }} />
      <Button label="返回选择" variant="secondary" disabled={pending} testID="quota-reset-back" onPress={() => setConfirm(false)} />
    </> : <>
      <Label tone="muted">请选择需要重置的额度窗口。选定后还需确认，不会立即消耗重置卡。</Label>
      {choices.map(choice => <ChoiceRow key={choice.key} icon="ticket" label={choice.label} selected={choice.key === selection}
        caption={choice.count === undefined ? '余量未按窗口列出' : `剩余 ${choice.count} 张`}
        disabled={pending || !choice.available} testID={`quota-reset-window-${choice.key}`} onPress={() => setSelection(choice.key)} />)}
      <Button label="下一步" disabled={pending || !selected} testID="quota-reset-next" onPress={() => setConfirm(true)} />
    </>}
  </Sheet>;
}

function UsageTrend({ days, selectedDate, onSelect }: { days: UsageDay[]; selectedDate?: string; onSelect: (date: string) => void }) {
  const [showData, setShowData] = useState(false);
  const [metric, setMetric] = useState<TrendMetric>('cost');
  const selected = days.find(day => day.date === selectedDate);

  const valueOf = (day: UsageDay): number | undefined => {
    if (metric === 'cost') return completeCost(day);
    if (metric === 'tokens') return day.inputTokens + day.outputTokens;
    return day.calls;
  };
  const formatVal = (val: number | undefined): string => {
    if (val === undefined) return '未计价';
    if (metric === 'cost') return costLabel(val);
    if (metric === 'tokens') return `${compactCount(val)} tok`;
    return `${compactCount(val)} 次`;
  };

  const values = days.map(valueOf).filter((v): v is number => v !== undefined);
  const peak = values.length ? Math.max(...values) : undefined;
  const avg = values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;

  return <Card>
    <View style={styles.row}>
      <View style={styles.inlineRow}>
        <Icon name="bar-chart" size={16} color={usePalette().primary} />
        <Label size={16} weight="bold">每日消耗趋势</Label>
      </View>
      {days.length > 0 && <Chip icon="list" label="查看明细" testID="usage-chart-data" onPress={() => setShowData(true)} />}
    </View>
    {!days.length ? <Label tone="muted">该周期暂无每日消耗数据。</Label> : <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterBar}>
        {TREND_METRICS.map(item => (
          <Chip key={item.key} label={item.label} selected={metric === item.key} onPress={() => setMetric(item.key)} />
        ))}
      </ScrollView>
      {selected && (
        <View accessibilityLiveRegion="polite">
          <Label size={12.5} tone="primary" weight="medium">
            {`已选 ${selected.date} · ${formatVal(valueOf(selected))}`}
          </Label>
        </View>
      )}
      <TrendBarChart
        items={days.map(day => {
          const val = valueOf(day);
          return {
            key: day.date,
            label: day.date.slice(5).replace('-', '/'),
            value: val,
            testID: `usage-day-${day.date}`,
            accessibilityLabel: `${day.date}，${formatVal(val)}`,
          };
        })}
        selectedKey={selectedDate}
        onSelect={onSelect}
        peakLabel={peak !== undefined ? formatVal(peak) : undefined}
        avgValue={avg}
        avgLabel={avg !== undefined ? formatVal(avg) : undefined}
      />
    </>}
    {showData && <Sheet title="每日消耗明细" onClose={() => setShowData(false)}>
      {days.map(day => <ChoiceRow key={day.date} icon="calendar" label={day.date}
        caption={`${costLabel(completeCost(day))} · ${compactCount(day.inputTokens + day.outputTokens)} tok · ${day.calls} 次`}
        selected={day.date === selectedDate} testID={`usage-table-day-${day.date}`}
        onPress={() => { onSelect(day.date); setShowData(false); }} />)}
    </Sheet>}
  </Card>;
}

function Rankings({ title, kind, rows }: {
  title: string; kind: 'model' | 'agent';
  rows: Array<{ id: string; name: string; calls: number; tokens: number; costUsd: number; costComplete?: boolean }>;
}) {
  const p = usePalette();
  const useCost = rows.length > 0 && rows.every(r => r.costComplete);
  const metricVal = (r: typeof rows[number]) => useCost ? r.costUsd : r.tokens;
  const total = rows.reduce((sum, r) => sum + metricVal(r), 0);
  const topSegments = rows.slice(0, 5).map((row, idx) => ({
    key: row.id,
    value: metricVal(row),
    color: p.chart[idx % p.chart.length]!,
    label: kind === 'model' ? shortModelName(row.name) || row.name : row.name,
  }));

  return <Card>
    <View style={styles.inlineRow}>
      <Icon name={kind === 'model' ? 'cpu' : 'terminal'} size={15} color={p.primary} />
      <Label weight="bold" size={15}>{title}</Label>
    </View>
    {!rows.length ? <Label tone="muted">暂无消耗记录</Label> : <>
      {rows.length > 1 && total > 0 && (
        <View style={[styles.rankChartBox, { backgroundColor: p.soft }]}>
          <DonutChart size={64} strokeWidth={8} segments={topSegments}
            centerValue={String(rows.length)} centerLabel={kind === 'model' ? '模型' : 'CLI'} />
          <View style={styles.rankLegend}>
            {topSegments.slice(0, 4).map(seg => {
              const share = Math.round((seg.value / total) * 100);
              return (
                <View key={seg.key} style={styles.legendRow}>
                  <View style={[styles.swatch, { backgroundColor: seg.color }]} />
                  <Label size={12} tone="muted" numberOfLines={1} style={{ flex: 1 }}>{seg.label}</Label>
                  <Label size={12} weight="medium">{share}%</Label>
                </View>
              );
            })}
          </View>
        </View>
      )}
      {rows.map((row, index) => {
        const share = total > 0 ? Math.max(0, Math.min(100, (metricVal(row) / total) * 100)) : 0;
        const barColor = p.chart[index % p.chart.length]!;
        const displayName = kind === 'model' ? shortModelName(row.name) || row.name : row.name;
        return (
          <View key={row.id} style={[styles.rank, { borderColor: p.border }]}>
            <View style={styles.rankTop}>
              <BrandBadge id={row.id} label={row.name} kind={kind === 'agent' ? 'agent' : 'provider'} size={28} />
              <View style={styles.copy}>
                <Label weight="medium" numberOfLines={1}>{index + 1}. {displayName}</Label>
                <Label size={12} tone="muted">{compactCount(row.tokens)} tok · {compactCount(row.calls)} 次</Label>
              </View>
              <Label weight="bold" tone={row.costComplete ? 'text' : 'muted'}>{costLabel(completeCost(row))}</Label>
            </View>
            <ProportionBar height={5} segments={[{ key: row.id, value: share, color: barColor }, { key: 'rest', value: Math.max(0, 100 - share), color: p.track }]} />
          </View>
        );
      })}
    </>}
  </Card>;
}

function UsageLedger({ usage, aggregateOnly }: { usage: MagpieStateSnapshot['usage']; aggregateOnly?: boolean }) {
  const p = usePalette();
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
      <StatTile icon="activity" label={`${prefix}请求`} value={compactCount(details.calls)} tone="primary" />
      <StatTile icon="hash" label={`${prefix} Token`} value={compactCount(details.totalTokens)} tone="neutral" />
    </View>
    <View style={styles.metricRow}>
      <StatTile icon="zap" label="缓存命中"
        value={details.cacheHitPercent === undefined ? '—' : `${percent.format(details.cacheHitPercent)}%`}
        tone={details.cacheHitPercent === undefined ? 'neutral' : 'success'}
        right={details.cacheHitPercent !== undefined ? <RingGauge percent={details.cacheHitPercent} size={42} strokeWidth={4.5} color={p.success} label={`${Math.round(details.cacheHitPercent)}%`} /> : undefined} />
      <StatTile icon="coins" label={`${prefix}花费`} value={costLabel(details.costUsd)}
        tone={details.costUsd === undefined ? 'neutral' : 'warning'} />
    </View>
    {!aggregateOnly && <>
      <Rankings kind="model" title={details.costUsd === undefined ? '模型 Token 排行' : '模型消耗排行'}
        rows={details.models.map(row => ({ ...row, id: row.model, name: row.model || '未命名模型' }))} />
      <Rankings kind="agent" title={details.costUsd === undefined ? 'Agent Token 排行' : 'Agent 消耗排行'}
        rows={details.agents.map(row => ({ ...row, id: row.agent, name: row.name || '未命名 Agent' }))} />
    </>}
  </>;
}

export function SharedUsage({ usage }: { usage: MagpieStateSnapshot['usage'] }) {
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content} testID="shared-gateway-usage">
    <View accessible accessibilityRole="header"><Label size={21} weight="bold">网关用量</Label></View>
    <Label size={12} tone="muted">这台电脑共享的请求、Token 和费用汇总</Label>
    <UsageLedger usage={usage} aggregateOnly />
  </ScrollView>;
}

type QuotasProps = ScreenProps & { companion: Companion };

function QuotasScreen({ snapshot, run, quotaFocus, onQuotaNestedChange, companion }: QuotasProps) {
  const p = usePalette();
  const [tab, setTab] = useState<string>(quotaTabs[0]);
  const [toolbarAction, setToolbarAction] = useState<'checkin' | 'refresh'>();
  const [chooseRefresh, setChooseRefresh] = useState(false);
  const [resetPin, setResetPin] = useState<string>();
  const { pending, execute } = useScreenAction(run);
  const setAutoSpend = useCallback((accountPin: string, enabled: boolean) => {
    void execute('更改临期自动用失败', 'quota.setAutoReset', { accountPin, enabled });
  }, [execute]);
  const { allowedProvider } = snapshot;
  const quotas = useMemo(() => snapshot.quotas.filter(quota => quotaFocus ? quota.accountPin === quotaFocus :
    quota.kind === 'account' || quota.planName || quota.windows.length || quota.checkin || quota.resets), [snapshot.quotas, quotaFocus]);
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

  const header = <>
    <View style={styles.headerRow}>
      <View style={styles.headerLeft} accessible accessibilityRole="header">
        <View style={[styles.headerBadge, { backgroundColor: p.primarySoft }]}>
          <Icon name={showingQuota ? 'gauge' : 'bar-chart'} size={18} color={p.primary} />
        </View>
        <Label size={21} weight="bold">{showingQuota ? '额度用量' : '用量账单'}</Label>
      </View>
    </View>
    {showingQuota && (
      <View style={styles.toolbarRow}>
        <View style={{ flex: 1 }}>
          <Button icon="calendar" label={toolbarAction === 'checkin' ? '签到中…' : '一键签到'} disabled={pending || !canCheckIn}
            testID="quotas-checkin" onPress={() => void checkin()} />
        </View>
        <View style={{ flex: 1 }}>
          <Button icon="refresh" label={toolbarAction === 'refresh' ? '刷新中…' : '刷新配额'} variant="secondary" disabled={pending || refreshTargets.length === 0}
            testID="quotas-refresh" onPress={() => {
              if (refreshTargets.length === 1 && refreshTargets[0]) void refresh(refreshTargets[0][0]);
              else if (refreshTargets.length > 1) setChooseRefresh(true);
            }} />
        </View>
      </View>
    )}
    <Segmented values={quotaTabs} selected={tab} onChange={setTab} />
    {showingQuota && allowedProvider && <Label tone="muted" size={12}>供应商白名单模式：不执行全局签到，其他供应商的配额仅供查看。</Label>}
  </>;
  return <View style={styles.screen}>
    {!showingQuota ? <ScrollView style={styles.screen} contentContainerStyle={styles.content}>{header}<UsageLedger usage={snapshot.usage} /></ScrollView>
      : quotaFocus ? <QuotaList header={header} quotas={quotas} pending={pending} allowedProvider={allowedProvider} onOpenReset={setResetPin}
        onAutoSpend={setAutoSpend} />
      : <QuotaDrilldown header={header} quotas={quotas} run={run} historyAllowed={!allowedProvider}
        companion={companion} forecastSupported={snapshot.subscriptionsSupported === true}
        historySupported={snapshot.quotaHistorySupported === true} onNestedChange={onQuotaNestedChange}
        resetControls={quota => <ResetControls quota={quota} index={quotas.indexOf(quota)} disabled={pending || !!allowedProvider}
          onAutoSpend={enabled => setAutoSpend(quota.accountPin, enabled)} onOpen={() => setResetPin(quota.accountPin)} />} />}
    {showingQuota && chooseRefresh && <Sheet title="刷新供应商配额" onClose={() => setChooseRefresh(false)}>
      {refreshTargets.map(([providerId, name], index) => <ChoiceRow key={providerId}
        leading={<BrandBadge id={providerId} label={name || providerId} size={28} />}
        label={name || providerId}
        onPress={() => void refresh(providerId)} disabled={pending} testID={`quotas-refresh-provider-${index}`} />)}
    </Sheet>}
    {resetQuota && <ResetSheet key={resetQuota.accountPin} quota={resetQuota} pending={pending}
      onClose={() => { if (!pending) setResetPin(undefined); }}
      onConfirm={window => {
        const accountPin = resetQuota.accountPin;
        void execute('未确认重置结果，请先刷新配额', 'quota.spendReset', window === 'generic' ? { accountPin } : { accountPin, window })
          .then(() => setResetPin(current => current === accountPin ? undefined : current));
      }} />}
  </View>;
}

export function Quotas(props: QuotasProps) {
  return <QuotasScreen key={`${props.snapshot.macInfo.macId}:${props.quotaFocus ?? ''}`} {...props} />;
}

const styles = StyleSheet.create({
  listHeader: { gap: 14 },
  screen: { flex: 1 },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 28, gap: 12 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerBadge: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  toolbarRow: { flexDirection: 'row', gap: 8 },
  kpiRow: { flexDirection: 'row', gap: 8 },
  filterBar: { gap: 6, alignItems: 'center' },
  emptyCard: { alignItems: 'center', paddingVertical: 22, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  wrap: { flexWrap: 'wrap' },
  quotaHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  copy: { flex: 1, minWidth: 0, gap: 4 },
  accountTagBox: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 9 },
  accountTagCopy: { flex: 1, minWidth: 0, gap: 1 },
  window: { gap: 5, paddingVertical: 3 },
  progress: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  resetPanel: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 6 },
  switchRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 44, gap: 6 },
  metricRow: { flexDirection: 'row', gap: 10 },
  rankChartBox: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderRadius: 12 },
  rankLegend: { flex: 1, gap: 4 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  rank: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 9, gap: 6 },
  rankTop: { flexDirection: 'row', alignItems: 'center', gap: 9 },
});
