import { forecastSubscription, projectSubscriptionGroup, subscriptionReadingStale } from '@magpie-mobile/protocol';
import type { SubscriptionKind, Subscriptions, SubscriptionWindow } from '@magpie-mobile/protocol';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useClockValue } from '../clock';
import { Icon } from '../icons';
import { Button, Card, Label, Segmented, usePalette } from '../ui';
import { QuotaForecastChart, quotaPercent } from './QuotaForecastChart';
import { resetCountdown } from './quotaUsage';
import { dateTimeLabel } from './screenHelpers';

const windowLabels = { '5h': '5 小时', week: '周额度' } as const;
const windowOptions = Object.values(windowLabels);
const minute = 60_000;
const timestamp = (at: number) => dateTimeLabel(new Date(at).toISOString());
type Group = Subscriptions['groups'][number];

function AccountHistory({ window }: { window: SubscriptionWindow }) {
  const { left, readAt, history, resetsAt } = window;
  const resetIso = resetsAt === undefined ? undefined : new Date(resetsAt).toISOString();
  const countdown = useClockValue(now => resetIso ? resetCountdown(resetIso, now) : '重置时间未提供');
  const points = history.filter(point => readAt === undefined || point.at < readAt)
    .map(point => ({ at: point.at, value: point.left }));
  if (left !== undefined && readAt !== undefined) points.push({ at: readAt, value: left });
  return <View style={styles.details}>
    <Label size={12} tone="muted">{countdown}</Label>
    <QuotaForecastChart points={points} max={100} unit="percent" actual testID="subscription-account-history" />
    <Label tone="muted" size={12}>{readAt === undefined ? '上次读取时间未知' : `上次读取 ${timestamp(readAt)}`}</Label>
  </View>;
}

function GroupCard({ group, kind, now, multiple }: { group: Group; kind: SubscriptionKind; now: number; multiple: boolean }) {
  const p = usePalette();
  const [expanded, setExpanded] = useState<string>();
  const windows = useMemo(() => group.accounts.map(account => {
    const window = account.windows.find(window => window.kind === kind);
    return { account, window, forecast: group.comparable && window ? forecastSubscription(window, now) : undefined };
  }), [group, kind, now]);
  const groupForecast = useMemo(
    () => group.comparable ? projectSubscriptionGroup(windows.map(item => item.forecast), windows.length, now) : undefined,
    [group.comparable, windows, now],
  );
  const groupPoints = groupForecast?.points ?? [];
  const complete = groupPoints[0]?.known === windows.length;
  const resets = windows.flatMap(item => item.forecast?.resetAt ?? []);
  const points = groupPoints.flatMap(({ at, available }, index) =>
    index ? [{ at, value: groupPoints[index - 1]!.available }, { at, value: available }] : [{ at, value: available }]);
  return <Card style={styles.group}>
    <View style={styles.row}>
      <Label weight="bold" size={16}>{group.provider}{multiple ? ` · 组 ${group.id.slice(-4)}` : ''}</Label>
      <Label size={12} tone="muted">{group.accounts.length} 个订阅账号</Label>
    </View>
    {groupForecast?.outage && <Label tone="danger" size={13}>
      预计 {timestamp(groupForecast.outage.startsAt)} 至 {timestamp(groupForecast.outage.endsAt)} 整组额度用尽
    </Label>}
    {complete && <QuotaForecastChart points={points} resets={resets} max={windows.length} unit="account"
      testID="subscription-forecast-chart" />}
    {groupForecast && !complete && <Label tone="muted" size={12}>
      当前可预测 {groupPoints[0]?.known ?? 0} / {windows.length} 个账号，整组趋势待更新。
    </Label>}
    {!group.comparable && <Label tone="muted" size={12}>此组未提供可比较的额度信息，可分别查看每个账号。</Label>}
    {windows.map(({ account, window }) => {
      const open = expanded === account.id;
      const stale = window?.left !== undefined && subscriptionReadingStale(kind, window.readAt, now);
      const content = window?.left === undefined ? '供应商未提供' : `剩余 ${quotaPercent(window.left)}`;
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
        {open && window && <AccountHistory key={`${account.id}-${kind}`} window={window} />}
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
  grow: { flex: 1, minWidth: 0 },
  details: { gap: 6, paddingVertical: 8 },
  account: { borderTopWidth: StyleSheet.hairlineWidth },
  accountButton: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 },
  amount: { alignItems: 'flex-end' },
});
