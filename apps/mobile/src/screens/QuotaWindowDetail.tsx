import type { QuotaUsage, QuotaWindow } from '@magpie-mobile/protocol';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';
import { DonutChart } from '../charts';
import { Icon } from '../icons';
import type { RunAction } from '../screenProps';
import { Button, Card, Label, usePalette } from '../ui';
import { useClockValue } from '../clock';
import { dateTimeLabel } from './screenHelpers';
import type { QuotaAccount } from './quotaUsage';
import { quotaUnit, windowLabel } from './quotaFamilies';
import { resetCountdown } from './quotaUsage';
import { forecastQuotaWindow } from './quotaForecast';

export const quotaNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const amount = (value: number, unit: string) => `${quotaNumber.format(value)} ${quotaUnit(unit)}`;
const time = (iso: string) => dateTimeLabel(iso).slice(11, 16);
const interval = (start: string, end: string) => {
  const a = dateTimeLabel(start);
  const b = dateTimeLabel(end);
  return a.slice(0, 10) === b.slice(0, 10) ? `${a.slice(11, 16)}–${b.slice(11, 16)}` : `${a.slice(0, 16)} – ${b.slice(0, 16)}`;
};

function QuotaTrend({ usage }: { usage: QuotaUsage }) {
  const p = usePalette();
  const [choice, setChoice] = useState<number>();
  const maxIndex = usage.buckets.length - 1;
  const index = Math.max(0, Math.min(choice ?? maxIndex, maxIndex));
  const chosen = usage.buckets[index];
  const peak = Math.max(1, ...usage.buckets.map(bucket => bucket.calls));
  const x = (i: number) => 8 + (maxIndex === 0 ? 152 : 304 * i / maxIndex);
  const y = (calls: number) => 83 - (calls / peak) * 68;
  const points = usage.buckets.map((bucket, i) => `${x(i)},${y(bucket.calls)}`).join(' ');
  const [plotWidth, setPlotWidth] = useState(0);
  const step = (next: number, direction: 'chevron-left' | 'chevron-right', label: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: next < 0 || next > maxIndex }}
      disabled={next < 0 || next > maxIndex} onPress={() => setChoice(next)} style={styles.step} testID={`quota-trend-${direction}`}>
      <Icon name={direction} color={next < 0 || next > maxIndex ? p.border : p.primary} />
    </Pressable>
  );
  return <Card>
    <View style={styles.row}>
      <Label size={16} weight="bold">用量趋势</Label>
      <Label size={11} tone="muted">每 {windowLabel(usage.bucketMinutes)} · 请求数</Label>
    </View>
    <View style={styles.row}>
      {step(index - 1, 'chevron-left', '上一用量时段')}
      {chosen && <View style={styles.readout} accessible accessibilityLiveRegion="polite" testID="quota-trend-selection">
        <Label size={12} tone="muted">{interval(chosen.startsAt, chosen.endsAt)}</Label>
        <Label weight="bold" tone="primary">{quotaNumber.format(chosen.calls)} 次</Label>
      </View>}
      {step(index + 1, 'chevron-right', '下一用量时段')}
    </View>
    <Pressable accessible={false} onLayout={event => setPlotWidth(event.nativeEvent.layout.width)} onPress={event => {
      if (plotWidth > 0) setChoice(Math.round((event.nativeEvent.locationX / plotWidth * 320 - 8) / 304 * maxIndex));
    }}>
      <View pointerEvents="none">
        <Svg width="100%" height={90} viewBox="0 0 320 90" preserveAspectRatio="none">
          {[15, 49, 83].map(value => <Line key={value} x1={8} x2={312} y1={value} y2={value} stroke={p.border} strokeDasharray="3 4" />)}
          {chosen && <Line x1={x(index)} x2={x(index)} y1={15} y2={83} stroke={p.primary} strokeOpacity={0.3} />}
          <Polyline points={points} fill="none" stroke={p.primary} strokeWidth={2.6} strokeLinejoin="round" strokeLinecap="round" />
          {chosen && <Circle cx={x(index)} cy={y(chosen.calls)} r={4} fill={p.surface} stroke={p.primary} strokeWidth={2} />}
        </Svg>
      </View>
    </Pressable>
    <View style={styles.row}>
      <Label size={11} tone="muted">{time(usage.startsAt)}</Label>
      <Label size={11} tone="muted">{time(usage.endsAt)}</Label>
    </View>
  </Card>;
}

function QuotaHistory({ usage }: { usage: QuotaUsage }) {
  const p = usePalette();
  const scope = usage.scope === 'window' ? '当前额度窗口' : '近 24 小时';
  const segments = usage.projects.map((project, index) => ({ ...project, key: String(index), value: project.calls,
    color: project.name === '未归因项目' ? p.muted : p.chart[index % p.chart.length]!, label: project.name }));
  return <View style={styles.history} testID="quota-history">
    <Label size={12} tone="muted">{scope} · {interval(usage.startsAt, usage.endsAt)} · 账号请求 {quotaNumber.format(usage.calls)} 次</Label>
    {usage.partial && <Label size={12} tone="warning">请求较多，图表覆盖已读取的近期记录。</Label>}
    <QuotaTrend usage={usage} />
    <Card>
      <Label size={16} weight="bold">按项目分布</Label>
      {usage.calls ? <View style={styles.pie}>
        <DonutChart segments={segments} size={94} strokeWidth={11} centerValue={quotaNumber.format(usage.calls)} centerLabel="请求数" />
        <View style={styles.legend}>
          {segments.map(project => <View key={project.key} style={styles.row}>
            <View style={[styles.swatch, { backgroundColor: project.color }]} />
            <Label size={12} style={styles.grow} numberOfLines={2}>{project.name}</Label>
            <Label size={12} weight="medium">{quotaNumber.format(project.calls)} 次 · {quotaNumber.format(project.calls / usage.calls * 100)}%</Label>
          </View>)}
        </View>
      </View> : <Label size={13} tone="muted">这个时段暂无请求记录。</Label>}
    </Card>
    <Card>
      <Label size={16} weight="bold">最近使用</Label>
      {usage.recent.length ? usage.recent.map((entry, index) => <View key={index} style={[styles.activity, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: p.border }]}>
        <View style={styles.row}>
          <Label size={13} weight="medium" numberOfLines={1} style={styles.grow}>{entry.project || '未归因项目'}</Label>
          <Label size={11} tone="muted">{dateTimeLabel(entry.occurredAt)}</Label>
        </View>
        <Label size={12} tone="muted" numberOfLines={2}>{entry.agent} · {entry.model}</Label>
      </View>) : <Label size={13} tone="muted">这个时段暂无使用记录。</Label>}
    </Card>
  </View>;
}

function QuotaForecast({ window, usage, waiting }: { window: QuotaWindow; usage?: QuotaUsage; waiting: boolean }) {
  const p = usePalette();
  const expired = useClockValue(now => Date.parse(window.resetsAt ?? '') <= now);
  const forecast = useMemo(() => usage && forecastQuotaWindow(window, usage, Date.now()), [window, usage, expired]);
  if (!forecast || !('points' in forecast)) return <Card>
    <Label size={16} weight="bold">额度预测</Label>
    <View testID="quota-forecast-unavailable"><Label size={13} tone="muted">{forecast?.reason ??
      (waiting ? '正在读取请求记录…' : '请求记录不可用，暂无法预测。')}</Label></View>
  </Card>;
  const now = forecast.points[0]!.at;
  const { capacity, resetAt, exhaustedAt } = forecast;
  const x = (at: number) => 8 + (at - now) * 304 / (resetAt - now);
  const y = (remaining: number) => 83 - remaining * 68 / capacity.limit;
  const points = forecast.points.map(point => `${x(point.at)},${y(point.remaining)}`).join(' ');
  return <Card>
    <Label size={16} weight="bold">额度预测</Label>
    <Label size={12} tone="muted">消耗速度 {quotaNumber.format(forecast.ratePerHour)} 次/小时</Label>
    <View style={styles.row} testID="quota-forecast-chart">
      <View style={styles.forecastAxis}>
        <Label size={11} tone="muted">{amount(capacity.limit, capacity.unit)}</Label>
        <Label size={11} tone="muted">0 次</Label>
      </View>
      <View style={styles.grow}>
        <Svg width="100%" height={90} viewBox="0 0 320 90" preserveAspectRatio="none">
          {[15, 49, 83].map(value => <Line key={value} x1={8} x2={312} y1={value} y2={value} stroke={p.border} />)}
          <Line x1={312} x2={312} y1={15} y2={83} stroke={p.muted} strokeDasharray="1 4" />
          <Polyline points={points} fill="none" stroke={p.warning} strokeWidth={2.6} strokeDasharray="6 4" />
          <Circle cx={x(now)} cy={y(capacity.remaining)} r={4} fill={p.surface} stroke={p.primary} strokeWidth={2} />
        </Svg>
      </View>
    </View>
    <View style={styles.row}>
      <Label size={11} tone="muted">当前 {amount(capacity.remaining, capacity.unit)}</Label>
      <Label size={11} tone="muted">{dateTimeLabel(new Date(resetAt).toISOString())} 重置</Label>
    </View>
    <Label size={12} tone={exhaustedAt === undefined ? 'muted' : 'warning'}>{capacity.remaining === 0 ? '当前额度已用尽'
      : exhaustedAt !== undefined ? `预计 ${dateTimeLabel(new Date(exhaustedAt).toISOString())} 用尽` : '重置前预计不会用尽'}</Label>
  </Card>;
}

export function QuotaWindowDetail({ accountPin, windowIndex, window, allowed, supported, run }: {
  accountPin: QuotaAccount['accountPin']; windowIndex: number; window: QuotaWindow; allowed: boolean; supported: boolean; run: RunAction;
}) {
  const [attempt, setAttempt] = useState(0);
  const [usage, setUsage] = useState<QuotaUsage>();
  const [failed, setFailed] = useState(false);
  const { name, resetsAt, capacity, usedPercent } = window;
  const resetLabel = useClockValue(value => resetsAt ? resetCountdown(resetsAt, value) : '重置时间未提供');
  useEffect(() => {
    if (!allowed || !supported) return;
    let current = true;
    setUsage(undefined);
    setFailed(false);
    void run('quota.usage', { accountPin, windowIndex, windowName: name }).then(result => {
      if (!current) return;
      if (result.ok !== false && result.quotaUsage) setUsage(result.quotaUsage);
      else setFailed(true);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [accountPin, windowIndex, name, resetsAt, attempt, allowed, supported, run]);
  const used = capacity ? amount(capacity.limit - capacity.remaining, capacity.unit) : usedPercent === undefined ? '—' : `${quotaNumber.format(usedPercent)}%`;
  const remaining = capacity ? amount(capacity.remaining, capacity.unit) : usedPercent === undefined ? '—' : `${quotaNumber.format(100 - usedPercent)}%`;
  return <>
    <Card>
      <View style={styles.row}>
        <View style={styles.metric}><Label size={12} tone="muted">已用额度</Label><Label size={18} weight="bold">{used}</Label></View>
        <View style={styles.metric}><Label size={12} tone="muted">剩余额度</Label><Label size={18} weight="bold" tone="primary">{remaining}</Label></View>
        {capacity && <View style={styles.metric}><Label size={12} tone="muted">总额度</Label><Label size={18} weight="bold">{amount(capacity.limit, capacity.unit)}</Label></View>}
      </View>
      <Label size={12} tone="muted">{[resetLabel, resetsAt && dateTimeLabel(resetsAt), window.displayText].filter(Boolean).join(' · ')}</Label>
    </Card>
    <QuotaForecast window={window} usage={allowed && supported ? usage : undefined} waiting={allowed && supported && !failed} />
    {allowed && supported && usage ? <QuotaHistory usage={usage} /> : <Card>
      <Label size={16} weight="bold">请求明细</Label>
      <View accessibilityLiveRegion="polite"><Label size={13} tone="muted">{!allowed ? '供应商白名单模式下请在 Mac 查看请求明细。'
        : !supported ? '更新 Mac 上的 Magpie Mobile 插件后可查看使用记录。'
        : failed ? '暂时无法读取这个账号的请求，请检查 Mac 连接。' : '正在读取 Mac 记录…'}</Label></View>
      {allowed && supported && failed && <Button label="重试" icon="refresh" variant="secondary" onPress={() => setAttempt(retry => retry + 1)} />}
    </Card>}
  </>;
}

const styles = StyleSheet.create({
  history: { gap: 10 },
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  metric: { flex: 1, gap: 3, minWidth: 0 },
  readout: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 5 },
  step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pie: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  forecastAxis: { height: 90, paddingVertical: 8, justifyContent: 'space-between' },
  legend: { flex: 1, gap: 8 },
  swatch: { width: 8, height: 8, borderRadius: 4 },
  activity: { paddingVertical: 6, gap: 3 },
});
