import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';
import { Icon } from './icons';
import { Label, usePalette } from './ui';

export function RingGauge({ percent, size = 56, strokeWidth = 5.5, color, trackColor, label, sublabel }: {
  percent: number; size?: number; strokeWidth?: number; color?: string; trackColor?: string;
  label?: string; sublabel?: string;
}) {
  const p = usePalette();
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  const stroke = color ?? p.primary;
  return (
    <View style={[styles.ringWrap, { width: size, height: size }]} accessible accessibilityLabel={label ? `${label} ${sublabel ?? ''}` : `${Math.round(clamped)}%`}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <G rotation="-90" origin={`${size / 2}, ${size / 2}`}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke={trackColor ?? p.track} strokeWidth={strokeWidth} fill="none" />
          <Circle cx={size / 2} cy={size / 2} r={r} stroke={stroke} strokeWidth={strokeWidth} fill="none"
            strokeDasharray={`${c} ${c}`} strokeDashoffset={offset} strokeLinecap="round" />
        </G>
      </Svg>
      <View style={styles.ringCenter} pointerEvents="none">
        <Text numberOfLines={1} style={[styles.ringLabel, { color: p.text, fontSize: size >= 58 ? 13 : 11 }]}>
          {label ?? `${Math.round(clamped)}%`}
        </Text>
        {!!sublabel && <Text numberOfLines={1} style={[styles.ringSub, { color: p.muted, fontSize: size >= 58 ? 9.5 : 8.5 }]}>{sublabel}</Text>}
      </View>
    </View>
  );
}

export interface ChartSegment {
  key: string;
  value: number;
  color: string;
  label?: string;
}

export function ProportionBar({ segments, height = 7, trackColor, testID }: {
  segments: readonly ChartSegment[]; height?: number; trackColor?: string; testID?: string;
}) {
  const p = usePalette();
  const positive = segments.filter(item => item.value > 0);
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  return (
    <View testID={testID} style={[styles.propBar, { height, borderRadius: height / 2, backgroundColor: trackColor ?? p.track }]}>
      {total > 0 && positive.map((item, idx) => (
        <View key={item.key} style={[styles.propSeg, {
          flex: item.value / total,
          backgroundColor: item.color,
          marginLeft: idx > 0 ? 1.5 : 0,
          borderRadius: height / 2,
        }]} />
      ))}
    </View>
  );
}

export function DonutChart({ segments, size = 76, strokeWidth = 10, centerValue, centerLabel }: {
  segments: readonly ChartSegment[]; size?: number; strokeWidth?: number; centerValue?: string; centerLabel?: string;
}) {
  const p = usePalette();
  const positive = segments.filter(s => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  let accumulated = 0;
  return (
    <View style={[styles.ringWrap, { width: size, height: size }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <G rotation="-90" origin={`${size / 2}, ${size / 2}`}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke={p.track} strokeWidth={strokeWidth} fill="none" />
          {total > 0 && positive.map(segment => {
            const fraction = segment.value / total;
            const dash = Math.max(0.001, fraction * c - (positive.length > 1 ? 2 : 0));
            const offset = -accumulated * c;
            accumulated += fraction;
            return (
              <Circle key={segment.key} cx={size / 2} cy={size / 2} r={r} stroke={segment.color}
                strokeWidth={strokeWidth} fill="none" strokeDasharray={`${dash} ${c}`} strokeDashoffset={offset} />
            );
          })}
        </G>
      </Svg>
      {(centerValue || centerLabel) && (
        <View style={styles.ringCenter} pointerEvents="none">
          {!!centerValue && <Text numberOfLines={1} style={[styles.ringLabel, { color: p.text, fontSize: 13 }]}>{centerValue}</Text>}
          {!!centerLabel && <Text numberOfLines={1} style={[styles.ringSub, { color: p.muted, fontSize: 9.5 }]}>{centerLabel}</Text>}
        </View>
      )}
    </View>
  );
}

export function MiniSparkline({ values, height = 34, color }: { values: readonly number[]; height?: number; color?: string }) {
  const p = usePalette();
  const barColor = color ?? p.primary;
  if (!values.length) {
    return <View style={[styles.sparkEmpty, { height, borderBottomColor: p.border }]} />;
  }
  const max = Math.max(...values, 1);
  return (
    <View style={[styles.sparkWrap, { height, borderBottomColor: p.border }]}>
      {values.map((value, idx) => {
        const ratio = Math.max(0.12, value / max);
        const isLast = idx === values.length - 1;
        return (
          <View key={idx} style={[styles.sparkBar, {
            height: Math.max(3, Math.round(ratio * (height - 4))),
            backgroundColor: barColor,
            opacity: isLast ? 1 : 0.45 + 0.4 * ratio,
          }]} />
        );
      })}
    </View>
  );
}

export interface TrendBarItem {
  key: string;
  label: string;
  value?: number;
  accessibilityLabel: string;
  testID?: string;
}

const BAR_AREA_HEIGHT = 104;
const SLOT_MIN_WIDTH = Platform.OS === 'android' ? 46 : 42;

export function TrendBarChart({ items, selectedKey, onSelect, peakLabel, avgValue, avgLabel }: {
  items: readonly TrendBarItem[]; selectedKey?: string; onSelect: (key: string) => void;
  peakLabel?: string; avgValue?: number; avgLabel?: string;
}) {
  const p = usePalette();
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const peak = items.reduce((max, item) => Math.max(max, item.value ?? 0), 0);
  const minSlotWidth = Math.max(SLOT_MIN_WIDTH, 30 * fontScale);
  const slotWidth = Math.max(minSlotWidth, width / Math.max(items.length, 1));
  const scrolls = width > 0 && minSlotWidth * items.length > width;
  const avgBottom = avgValue !== undefined && peak > 0 ? Math.min(BAR_AREA_HEIGHT - 6, Math.max(4, (avgValue / peak) * BAR_AREA_HEIGHT)) : undefined;

  return (
    <View style={styles.trendRoot}>
      {(peakLabel || avgLabel) && (
        <View style={styles.trendAxisHints}>
          {peakLabel ? <Label size={11} tone="muted">峰值 {peakLabel}</Label> : <View />}
          {avgLabel ? <Label size={11} tone="primary">日均 {avgLabel}</Label> : null}
        </View>
      )}
      <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={styles.trendContainer}>
        {avgBottom !== undefined && width > 0 && (
          <View pointerEvents="none" style={[styles.avgLineWrap, { bottom: 20 + avgBottom, width }]}>
            <Svg width={width} height={2}>
              <Line x1="0" y1="1" x2={width} y2="1" stroke={p.primary} strokeWidth="1" strokeDasharray="4 4" strokeOpacity={0.55} />
            </Svg>
          </View>
        )}
        <ScrollView horizontal showsHorizontalScrollIndicator={scrolls}>
          {items.map(item => {
            const active = item.key === selectedKey;
            const height = item.value !== undefined && peak > 0 ? (item.value / peak) * BAR_AREA_HEIGHT : 0;
            return (
              <Pressable key={item.key} testID={item.testID} accessibilityRole="button"
                accessibilityLabel={item.accessibilityLabel} accessibilityState={{ selected: active }}
                onPress={() => onSelect(item.key)}
                style={({ pressed }) => [styles.trendSlot, { width: slotWidth, opacity: pressed ? 0.72 : 1 }]}>
                <View style={[styles.trendBaseline, { borderBottomColor: p.border }]}>
                  {item.value === undefined ? (
                    <Label size={12} tone={active ? 'primary' : 'muted'}>—</Label>
                  ) : height > 0 ? (
                    <View style={[styles.trendBar, {
                      height: Math.max(4, height),
                      backgroundColor: active ? p.primary : p.primary,
                      opacity: active ? 1 : selectedKey ? 0.32 : 0.65,
                    }]} />
                  ) : (
                    <View style={[styles.zeroDot, { borderColor: active ? p.primary : p.muted }]} />
                  )}
                </View>
                <Label size={11} tone={active ? 'primary' : 'muted'} weight={active ? 'bold' : 'normal'}>{item.label}</Label>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

export function LatencySignal({ ms, compact }: { ms: number; compact?: boolean }) {
  const p = usePalette();
  const level = ms <= 350 ? 3 : ms <= 900 ? 2 : 1;
  const tone = level === 3 ? 'success' : level === 2 ? 'warning' : 'danger';
  const color = p[tone];
  return (
    <View style={styles.signalRow}>
      <View style={styles.signalBars} accessible={false}>
        {[6, 9, 12].map((barH, idx) => (
          <View key={barH} style={[styles.signalBar, { height: barH, backgroundColor: idx < level ? color : p.track }]} />
        ))}
      </View>
      <Label size={compact ? 11 : 12} weight="medium" tone={tone}>{Math.round(ms)}ms</Label>
    </View>
  );
}

export function PipelineDiagram({ rulesCount, strategyLabel, membersCount }: {
  rulesCount: number; strategyLabel: string; membersCount: number;
}) {
  const p = usePalette();
  return (
    <View style={styles.pipeline}>
      <View style={[styles.pipeNode, { backgroundColor: p.soft, borderColor: p.border }]}>
        <Icon name="filter" size={12} color={p.primary} />
        <Label size={11} weight="medium">{rulesCount} 条规则</Label>
      </View>
      <Icon name="arrow-right" size={13} color={p.muted} />
      <View style={[styles.pipeNode, { backgroundColor: p.primarySoft, borderColor: p.primarySoft }]}>
        <Icon name="sliders" size={12} color={p.primary} />
        <Label size={11} weight="medium" tone="primary" numberOfLines={1}>{strategyLabel}</Label>
      </View>
      <Icon name="arrow-right" size={13} color={p.muted} />
      <View style={[styles.pipeNode, { backgroundColor: p.soft, borderColor: p.border }]}>
        <Icon name="layers" size={12} color={p.success} />
        <Label size={11} weight="medium">{membersCount} 成员</Label>
      </View>
    </View>
  );
}

export function EmptyIllustration({ kind, size = 84 }: {
  kind: 'agents' | 'traces' | 'quotas' | 'accounts' | 'offline' | 'pair'; size?: number;
}) {
  const p = usePalette();
  if (kind === 'pair') {
    return (
      <Svg width={196} height={88} viewBox="0 0 196 88" accessible={false}>
        <Rect x="10" y="18" width="52" height="36" rx="6" fill={p.primarySoft} stroke={p.primary} strokeWidth="2" />
        <Line x1="4" y1="60" x2="68" y2="60" stroke={p.primary} strokeWidth="2.4" strokeLinecap="round" />
        <Line x1="68" y1="36" x2="128" y2="36" stroke={p.border} strokeWidth="2" strokeDasharray="4 4" />
        <Circle cx="98" cy="36" r="16" fill={p.successSoft} stroke={p.success} strokeWidth="2" />
        <Path d="M98 28l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9v-5l7-3z" fill="none" stroke={p.success} strokeWidth="1.8" strokeLinejoin="round" />
        <Path d="m95 36.5 2 2 4-4" fill="none" stroke={p.success} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <Rect x="142" y="12" width="38" height="60" rx="8" fill={p.primarySoft} stroke={p.primary} strokeWidth="2" />
        <Rect x="150" y="22" width="22" height="22" rx="3" fill={p.surface} stroke={p.primary} strokeWidth="1.5" />
        <Line x1="156" y1="64" x2="166" y2="64" stroke={p.primary} strokeWidth="2" strokeLinecap="round" />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 84 84" accessible={false}>
      <Circle cx="42" cy="42" r="34" fill={p.primarySoft} />
      <Circle cx="42" cy="42" r="24" fill={p.surface} stroke={p.border} strokeWidth="1.5" />
      {kind === 'agents' && <>
        <Rect x="29" y="30" width="26" height="20" rx="4" fill={p.soft} stroke={p.primary} strokeWidth="2" />
        <Path d="m35 38 4 3-4 3" fill="none" stroke={p.primary} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <Line x1="42" y1="44" x2="49" y2="44" stroke={p.primary} strokeWidth="2" strokeLinecap="round" />
      </>}
      {kind === 'traces' && <>
        <Path d="M24 44h8l4-11 6 20 5-9h13" fill="none" stroke={p.primary} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {kind === 'quotas' && <>
        <Path d="M29 50a14 14 0 1 1 26 0" fill="none" stroke={p.primary} strokeWidth="2.2" strokeLinecap="round" />
        <Line x1="42" y1="44" x2="49" y2="36" stroke={p.success} strokeWidth="2.2" strokeLinecap="round" />
        <Circle cx="42" cy="44" r="2.5" fill={p.primary} />
      </>}
      {kind === 'accounts' && <>
        <Path d="M42 26 27 33l15 7 15-7-15-7z" fill={p.primarySoft} stroke={p.primary} strokeWidth="1.8" strokeLinejoin="round" />
        <Path d="M27 42l15 7 15-7" fill="none" stroke={p.primary} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <Path d="M27 50l15 7 15-7" fill="none" stroke={p.primary} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {kind === 'offline' && <>
        <Path d="M30 40a16 16 0 0 1 24 0" fill="none" stroke={p.muted} strokeWidth="2.2" strokeLinecap="round" />
        <Path d="M35 46a9 9 0 0 1 14 0" fill="none" stroke={p.muted} strokeWidth="2.2" strokeLinecap="round" />
        <Line x1="29" y1="29" x2="55" y2="55" stroke={p.danger} strokeWidth="2.2" strokeLinecap="round" />
      </>}
    </Svg>
  );
}

const styles = StyleSheet.create({
  ringWrap: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  ringCenter: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  ringLabel: { fontWeight: '700', includeFontPadding: false },
  ringSub: { fontWeight: '500', includeFontPadding: false },
  propBar: { width: '100%', flexDirection: 'row', overflow: 'hidden' },
  propSeg: { height: '100%' },
  sparkWrap: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 2, minWidth: 64 },
  sparkEmpty: { borderBottomWidth: StyleSheet.hairlineWidth, minWidth: 64 },
  sparkBar: { flex: 1, minWidth: 3, maxWidth: 8, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  trendRoot: { gap: 4 },
  trendAxisHints: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  trendContainer: { position: 'relative' },
  avgLineWrap: { position: 'absolute', left: 0, zIndex: 1 },
  trendSlot: { gap: 4, paddingBottom: 2, alignItems: 'center' },
  trendBaseline: { width: '100%', height: BAR_AREA_HEIGHT + 4, alignItems: 'center', justifyContent: 'flex-end', borderBottomWidth: StyleSheet.hairlineWidth },
  trendBar: { width: 20, borderTopLeftRadius: 5, borderTopRightRadius: 5 },
  zeroDot: { width: 5, height: 5, borderRadius: 3, borderWidth: 1.2 },
  signalRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  signalBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 12 },
  signalBar: { width: 3, borderRadius: 1.5 },
  pipeline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  pipeNode: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, maxWidth: 140 },
});
