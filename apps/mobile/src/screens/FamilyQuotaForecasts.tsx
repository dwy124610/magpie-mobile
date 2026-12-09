import { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useClockValue } from '../clock';
import type { Companion } from '../companion';
import { Button, Card, Label, Section } from '../ui';
import { QuotaForecastChart, quotaPercent } from './QuotaForecastChart';
import type { QuotaFamily } from './quotaFamilies';
import { familySubscriptions, forecastFamilyQuota } from './quotaForecast';
import { resetCountdown } from './quotaUsage';

const minute = 60_000;
const windows = [
  { kind: '5h', title: '5 小时额度预测' },
  { kind: 'week', title: '周额度预测' },
] as const;

export function FamilyQuotaForecasts({ family, families, companion, supported, active }: {
  family: QuotaFamily; families: readonly QuotaFamily[]; companion: Companion; supported: boolean; active: boolean;
}) {
  const { online, access, data, error } = useStore(companion.store, useShallow(state => ({
    online: state.status === 'online', access: state.subscriptionAccess, data: state.subscriptions, error: state.subscriptionError,
  })));
  const shared = supported && access?.shared === true;
  useEffect(() => {
    if (!active || !online || !shared) return;
    void companion.reloadSubscriptions();
    const timer = setInterval(() => void companion.reloadSubscriptions(), minute);
    return () => clearInterval(timer);
  }, [active, online, shared, companion]);

  const tick = useClockValue(now => String(Math.floor(now / minute)));
  const now = useMemo(() => Date.now(), [tick, data]);
  const groups = useMemo(() => shared && data?.historyAvailable
    ? familySubscriptions(family, families, data) : undefined, [shared, data, family, families]);
  const forecasts = useMemo(() => groups?.length ? windows.map(window => ({
    ...window, ...forecastFamilyQuota(groups, window.kind, now),
  })) : undefined, [groups, now]);

  if (!forecasts) {
    const message = !supported ? '更新 Mac 上的 Magpie Mobile 插件后可查看预测。'
      : !access ? '正在确认订阅额度授权…'
      : !shared ? '在 Mac「移动端操控 → 已授权移动设备」为这台手机开启「共享订阅额度」，即可查看 5 小时和周额度预测。'
      : error || (!data ? '正在读取订阅额度…' : !data.historyAvailable ? 'Mac 暂时无法读取订阅额度历史。'
        : 'Mac 暂未提供可归入此家族的订阅额度历史。');
    return <Card>
      <Label weight="bold" size={16}>家族额度预测</Label>
      <View accessibilityLiveRegion="polite"><Label size={13} tone="muted">{message}</Label></View>
      {shared && <Button label="刷新预测" icon="refresh" variant="ghost" onPress={() => void companion.reloadSubscriptions()} testID="quota-family-forecast-refresh" />}
    </Card>;
  }

  return <>
    <Section title="家族额度预测" action={<Button label="刷新预测" icon="refresh" variant="ghost"
      onPress={() => void companion.reloadSubscriptions()} testID="quota-family-forecast-refresh" />} />
    {!!error && <Label size={13} tone="warning">{error}</Label>}
    {forecasts.map(({ kind, title, points, resets, covered, total }) => <View key={kind} testID={`quota-family-forecast-${kind}`}>
      <Card>
        <View style={styles.heading}>
          <Label size={16} weight="bold">{title}</Label>
          <Label size={12} tone="muted">{covered}/{total} 个订阅账号可预测</Label>
        </View>
        {points.length > 0 ? <>
          <Label size={13} tone="primary" weight="medium">预计当前平均剩余 {quotaPercent(points[0]!.value)}</Label>
          <QuotaForecastChart points={points} resets={resets} max={100} unit="percent" testID={`quota-family-forecast-${kind}-chart`} />
          {resets[0] !== undefined && <Label size={12} tone="muted">最早重置 · {resetCountdown(new Date(resets[0]).toISOString(), now)}</Label>}
        </> : <Label size={13} tone="muted">此窗口的有效读数或历史不足，暂无法预测。</Label>}
      </Card>
    </View>)}
  </>;
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
});
