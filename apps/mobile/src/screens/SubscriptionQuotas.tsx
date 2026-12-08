import { forecastSubscription, projectSubscriptionGroup, subscriptionReadingStale } from '@magpie-mobile/protocol';
import type { SubscriptionForecast, SubscriptionKind, SubscriptionPoint, Subscriptions, SubscriptionWindow } from '@magpie-mobile/protocol';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';
import { useClockValue } from '../clock';
import { Icon } from '../icons';
import { Button, Card, Label, Segmented, usePalette } from '../ui';
import { resetCountdown } from './quotaUsage';
import { dateTimeLabel } from './screenHelpers';

const windowLabels = { '5h': '5 小时', week: '周额度' } as const;
const windowOptions = Object.values(windowLabels);
const minute = 60_000;
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const timestamp = (at: number) => dateTimeLabel(new Date(at).toISOString()).slice(0, 16);
const shortTimestamp = (at: number) => timestamp(at).slice(5);
const remaining = (left: number) => `${percent.format(left)}%`;
type Group = Subscriptions['groups'][number];
type GraphPoint = { at: number; value: number };

function stepped(points: GraphPoint[]) {
  return points.flatMap((point, index) => index ?
    [{ at: point.at, value: points[index - 1]!.value }, point] : [point]);
}

function QuotaChart({ actual, predicted, resets, max, start, end, unit }: {
  actual: GraphPoint[]; predicted: GraphPoint[]; resets: number[]; max: number; start: number; end: number; unit: 'percent' | 'account';
}) {
  const p = usePalette();
  const [selectedIndex, setSelectedIndex] = useState<number>();
  const [width, setWidth] = useState(0);
  const points = [...actual.map(point => ({ ...point, forecast: false })),
    ...predicted.map(point => ({ ...point, forecast: true }))];
  if (!points.length || !(end > start)) return null;
  const x = (at: number) => 5 + (at - start) * 310 / (end - start);
  const y = (value: number) => 96 - value * 84 / Math.max(1, max);
  const draw = (rows: GraphPoint[]) => rows.map(point => `${x(point.at)},${y(point.value)}`).join(' ');
  const chosenIndex = Math.min(selectedIndex ?? points.length - 1, points.length - 1);
  const chosen = points[chosenIndex]!;
  const format = (value: number) => unit === 'percent' ? remaining(value) : `${value} 个账号`;
  return <View style={styles.chart} testID="subscription-forecast-chart">
    <View style={styles.row}>
      <Label size={12} tone="muted">{actual.length ? '实线 · 实际' : ''}{predicted.length ? '  虚线 · 预测' : ''}</Label>
      {resets.length > 0 && <Label size={12} tone="muted">点线 · 重置</Label>}
    </View>
    <View style={styles.plot}>
      <View style={styles.axis}>
        <Label size={11} tone="muted">{format(max)}</Label>
        <Label size={11} tone="muted">{format(0)}</Label>
      </View>
      <Pressable accessible={false} style={styles.grow} onLayout={event => setWidth(event.nativeEvent.layout.width)}
        onPress={event => {
          if (!width) return;
          const at = Math.max(start, Math.min(end, start + (event.nativeEvent.locationX / width * 320 - 5) * (end - start) / 310));
          let index = points.length - 1;
          while (index > 0 && points[index]!.at > at) index--;
          setSelectedIndex(index);
        }}>
        <View pointerEvents="none">
          <Svg width="100%" height={105} viewBox="0 0 320 105" preserveAspectRatio="none">
            {[12, 54, 96].map(line => <Line key={line} x1={5} y1={line} x2={315} y2={line} stroke={p.border} />)}
            {[...new Set(resets)].filter(at => at >= start && at <= end).map(at =>
              <Line key={at} x1={x(at)} y1={12} x2={x(at)} y2={96} stroke={p.muted} strokeDasharray="1 4" />)}
            <Line x1={x(chosen.at)} y1={12} x2={x(chosen.at)} y2={96} stroke={p.primary} opacity={0.2} />
            {actual.length > 0 && <Polyline points={draw(actual)} fill="none" stroke={p.primary} strokeWidth={2} />}
            {predicted.length > 0 && <Polyline points={draw(predicted)} fill="none" stroke={p.warning} strokeWidth={2} strokeDasharray="6 4" />}
            <Circle cx={x(chosen.at)} cy={y(chosen.value)} r={3} fill={p.surface} stroke={chosen.forecast ? p.warning : p.primary} strokeWidth={2} />
          </Svg>
        </View>
      </Pressable>
    </View>
    <View style={styles.row}>
      <Label size={11} tone="muted">{shortTimestamp(start)}</Label>
      <Label size={11} tone="muted">{shortTimestamp(end)}</Label>
    </View>
    <View style={styles.row}>
      <Button label="上一点" variant="ghost" disabled={chosenIndex === 0} onPress={() => setSelectedIndex(chosenIndex - 1)} />
      <View style={styles.readout} accessibilityLiveRegion="polite">
        <Label size={12} style={styles.center}>{shortTimestamp(chosen.at)} · {chosen.forecast ? '预计' : '实测'} {format(chosen.value)}</Label>
      </View>
      <Button label="下一点" variant="ghost" disabled={chosenIndex === points.length - 1} onPress={() => setSelectedIndex(chosenIndex + 1)} />
    </View>
  </View>;
}

function ChartForAccount({ window, forecast }: { window: SubscriptionWindow; forecast?: SubscriptionForecast }) {
  const { left, readAt, history } = window;
  const resetIso = window.resetsAt === undefined ? undefined : new Date(window.resetsAt).toISOString();
  const countdown = useClockValue(now => resetIso ? resetCountdown(resetIso, now) : '重置时间未提供');
  const actual = ([...history.filter(point => readAt === undefined || point.at < readAt),
    ...(left !== undefined && readAt !== undefined ? [{ at: readAt, left }] : [])] satisfies SubscriptionPoint[])
    .map(point => ({ at: point.at, value: point.left }));
  const predicted = forecast?.points.map(point => ({ at: point.at, value: point.left })) ?? [];
  const start = actual[0]?.at ?? predicted[0]?.at;
  const end = predicted.at(-1)?.at ?? actual.at(-1)?.at;
  return <View style={styles.details}>
    <Label size={12} tone="muted">{countdown}</Label>
    {start !== undefined && end !== undefined && end > start &&
      <QuotaChart actual={actual} predicted={predicted} start={start} end={end} unit="percent" max={100}
        resets={forecast?.resetAt === undefined ? [] : [forecast.resetAt]} />}
    {left !== 0 && forecast?.exhaustedAt !== undefined &&
      <Label tone="warning" size={13}>预计 {timestamp(forecast.exhaustedAt)} 用尽</Label>}
    {forecast?.ratePerHour !== undefined && <Label tone="muted" size={12}>近期消耗速度 {percent.format(forecast.ratePerHour)} 个百分点/小时</Label>}
    {!forecast && <Label tone="muted" size={13}>当前读数或历史不足，暂无法预测。</Label>}
    <Label tone="muted" size={12}>{readAt === undefined ? '上次读取时间未知' : `上次读取 ${timestamp(readAt)}`}</Label>
  </View>;
}

function GroupCard({ group, kind, now, multiple }: { group: Group; kind: SubscriptionKind; now: number; multiple: boolean }) {
  const p = usePalette();
  const [expanded, setExpanded] = useState<string>();
  const windows = useMemo(() => group.accounts.map(account => {
    const window = account.windows.find(window => window.kind === kind);
    return { account, window, forecast: window ? forecastSubscription(window, now) : undefined };
  }), [group, kind, now]);
  const groupForecast = useMemo(
    () => group.comparable ? projectSubscriptionGroup(windows.map(item => item.forecast), windows.length, now) : undefined,
    [group.comparable, windows, now],
  );
  const groupPoints = groupForecast?.points ?? [];
  const groupEnd = groupPoints.at(-1)?.at ?? now;
  const complete = groupForecast !== undefined && groupPoints[0]?.known === windows.length;
  const resets = windows.flatMap(item => item.forecast?.resetAt ?? []);
  return <Card style={styles.group}>
    <View style={styles.row}>
      <Label weight="bold" size={16}>{group.provider}{multiple ? ` · 组 ${group.id.slice(-4)}` : ''}</Label>
      <Label size={12} tone="muted">{group.accounts.length} 个订阅账号</Label>
    </View>
    {groupForecast?.outage && <Label tone="danger" size={13}>
      预计 {timestamp(groupForecast.outage.startsAt)} 至 {timestamp(groupForecast.outage.endsAt)} 整组额度用尽
    </Label>}
    {complete && groupEnd > now && <QuotaChart actual={[]} predicted={stepped(groupPoints.map(point => ({ at: point.at, value: point.available })))}
      resets={resets} start={now} end={groupEnd} max={windows.length} unit="account" />}
    {groupForecast && !complete && <Label tone="muted" size={12}>
      当前可预测 {groupPoints[0]?.known ?? 0} / {windows.length} 个账号，整组趋势待更新。
    </Label>}
    {!group.comparable && <Label tone="muted" size={12}>此组未提供可比较的额度信息，可分别查看每个账号。</Label>}
    {windows.map(({ account, window, forecast }) => {
      const open = expanded === account.id;
      const stale = window?.left !== undefined && subscriptionReadingStale(kind, window.readAt, now);
      const content = window?.left === undefined ? '供应商未提供' : `剩余 ${remaining(window.left)}`;
      return <View key={account.id} style={[styles.account, { borderTopColor: p.border }]}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
          accessibilityLabel={`账号 ${account.id.slice(-6)}，${content}${stale ? '，读数过旧' : ''}`} testID={`subscription-account-${account.id}`}
          onPress={() => setExpanded(open ? undefined : account.id)} style={styles.accountButton}>
          <View style={styles.grow}>
            <Label weight="medium">账号 {account.id.slice(-6)}</Label>
            <Label tone="muted" size={12}>{window?.resetsAt === undefined ? '重置时间未提供' : `${timestamp(window.resetsAt)} 重置`}</Label>
          </View>
          <View style={styles.amount}>
            <Label tone={window?.left === 0 ? 'danger' : stale || window?.left === undefined ? 'muted' : 'primary'} weight="medium">{content}</Label>
            {stale && <Label size={12} tone="warning">读数过旧</Label>}
          </View>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} color={p.muted} size={15} />
        </Pressable>
        {open && window && <ChartForAccount key={`${account.id}-${kind}`} window={window} forecast={forecast} />}
      </View>;
    })}
  </Card>;
}

export function SubscriptionQuotas({ data, error, reload, notification }: {
  data: Subscriptions | undefined; error?: string; reload: () => void;
  notification?: { enabled: boolean; busy: boolean; toggle: () => void };
}) {
  const [kind, setKind] = useState<SubscriptionKind>('5h');
  const minuteTick = useClockValue(now => String(Math.floor(now / minute)));
  const now = useMemo(() => Date.now(), [minuteTick, data]);
  const groups = data?.groups ?? [];
  return <ScrollView contentContainerStyle={styles.screen} testID="subscription-quotas" alwaysBounceVertical={false}>
    <View style={styles.row}>
      <View accessibilityRole="header"><Label weight="bold" size={21}>订阅额度</Label></View>
      <Button icon="refresh" label="重读额度" onPress={reload} variant="ghost" testID="subscription-reload" />
    </View>
    <Segmented values={windowOptions} selected={windowLabels[kind]} onChange={value => setKind(value === windowLabels['5h'] ? '5h' : 'week')} />
    {notification && <Card style={styles.group}>
      <Label weight="bold">管家告警</Label>
      <Label tone="muted" size={13}>预计整组订阅额度断档时，通知这台手机。</Label>
      <Button label={notification.busy ? '正在设置通知' : notification.enabled ? '关闭后台通知' : '开启后台通知'} variant="secondary"
        disabled={notification.busy} onPress={notification.toggle} testID="subscription-notification" />
    </Card>}
    {error && <Label tone="warning" size={13}>{error}</Label>}
    {!error && !data && <Label tone="muted">正在读取订阅额度…</Label>}
    {data && !data.historyAvailable && <Label tone="warning" size={13}>历史暂不可用，仍可查看当前额度。</Label>}
    {data && !groups.length && <Label tone="muted">这台电脑暂无可共享的订阅额度。</Label>}
    {groups.map(group => <GroupCard key={group.id} group={group} kind={kind} now={now}
      multiple={groups.some(other => other.id !== group.id && other.provider === group.provider)} />)}
  </ScrollView>;
}

const styles = StyleSheet.create({
  screen: { padding: 14, paddingBottom: 28, gap: 12 },
  group: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  grow: { flex: 1 },
  chart: { gap: 4 },
  plot: { flexDirection: 'row', alignItems: 'stretch', gap: 4 },
  axis: { paddingTop: 6, paddingBottom: 5, justifyContent: 'space-between' },
  readout: { flex: 1 },
  center: { textAlign: 'center' },
  details: { gap: 6, paddingVertical: 8 },
  account: { borderTopWidth: StyleSheet.hairlineWidth },
  accountButton: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 },
  amount: { alignItems: 'flex-end' },
});
