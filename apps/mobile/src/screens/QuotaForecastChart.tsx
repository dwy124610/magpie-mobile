import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';
import { Button, Label, usePalette } from '../ui';
import { dateTimeLabel } from './screenHelpers';

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
export const quotaPercent = (value: number) => `${number.format(value)}%`;
const chartTime = (at: number) => dateTimeLabel(new Date(at).toISOString()).slice(5, 16);

export function QuotaForecastChart({ points, resets = [], max, unit, actual, testID }: {
  points: readonly { at: number; value: number }[]; resets?: readonly number[]; max: number;
  unit: 'percent' | 'account'; actual?: boolean; testID: string;
}) {
  const p = usePalette();
  const [selectedIndex, select] = useState(0);
  const [width, setWidth] = useState(0);
  const start = points[0]?.at;
  const end = points.at(-1)?.at;
  if (start === undefined || end === undefined || end <= start) return null;

  const x = (at: number) => 5 + (at - start) * 310 / (end - start);
  const y = (value: number) => 84 - value * 72 / Math.max(1, max);
  const polyline = points.map(point => `${x(point.at)},${y(point.value)}`).join(' ');
  const chosenIndex = Math.min(selectedIndex, points.length - 1);
  const chosen = points[chosenIndex]!;
  const color = actual ? p.primary : p.warning;
  const format = (value: number) => unit === 'percent' ? quotaPercent(value) : `${value} 个账号`;
  return <View style={styles.chart} testID={testID}>
    <View style={styles.row}>
      <Label size={12} tone="muted">{actual ? '实线 · 实际' : '虚线 · 预测'}</Label>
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
          const offset = Math.max(0, Math.min(1, (event.nativeEvent.locationX / width * 320 - 5) / 310));
          const at = start + offset * (end - start);
          const next = points.findIndex(point => point.at > at);
          select(next < 0 ? points.length - 1 : Math.max(0, next - 1));
        }}>
        <View pointerEvents="none">
          <Svg width="100%" height={96} viewBox="0 0 320 96" preserveAspectRatio="none">
            {[12, 48, 84].map(line => <Line key={line} x1={5} y1={line} x2={315} y2={line} stroke={p.border} />)}
            {[...new Set(resets)].filter(at => at >= start && at <= end).map(at =>
              <Line key={at} x1={x(at)} y1={12} x2={x(at)} y2={84} stroke={p.muted} strokeOpacity={0.6} strokeDasharray="1 4" />)}
            <Line x1={x(chosen.at)} y1={12} x2={x(chosen.at)} y2={84} stroke={p.primary} opacity={0.25} />
            <Polyline points={polyline} fill="none" stroke={color} strokeWidth={2.5} strokeDasharray={actual ? undefined : '6 4'} />
            <Circle cx={x(chosen.at)} cy={y(chosen.value)} r={3.5} fill={p.surface} stroke={color} strokeWidth={2} />
          </Svg>
        </View>
      </Pressable>
    </View>
    <View style={styles.row}>
      <Label size={11} tone="muted">{chartTime(start)}</Label>
      <Label size={11} tone="muted">{chartTime(end)}</Label>
    </View>
    <View style={styles.row}>
      <Button label="上一点" variant="ghost" disabled={chosenIndex === 0} onPress={() => select(chosenIndex - 1)} />
      <View style={styles.grow} accessible accessibilityLiveRegion="polite" testID={`${testID}-selection`}>
        <Label size={12} style={styles.center}>{chartTime(chosen.at)} · {actual ? '实测' : '预计'} {format(chosen.value)}</Label>
      </View>
      <Button label="下一点" variant="ghost" disabled={chosenIndex === points.length - 1} onPress={() => select(chosenIndex + 1)} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  chart: { gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  plot: { flexDirection: 'row', alignItems: 'stretch', gap: 4 },
  axis: { paddingTop: 4, paddingBottom: 5, justifyContent: 'space-between' },
  grow: { flex: 1, minWidth: 0 },
  center: { textAlign: 'center' },
});
