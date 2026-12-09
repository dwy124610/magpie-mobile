import { quotaWindowMinutes } from '@magpie-mobile/protocol';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Animated, BackHandler, Easing, PanResponder, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useClockValue } from '../clock';
import { EmptyIllustration, ProportionBar } from '../charts';
import type { Companion } from '../companion';
import { BrandBadge, Icon } from '../icons';
import { useReduceMotion } from '../motion';
import type { RunAction } from '../screenProps';
import { BadgePill, Card, Label, usePalette } from '../ui';
import { formatAccountIdentity } from './accountDisplay';
import { FamilyQuotaForecasts } from './FamilyQuotaForecasts';
import { QuotaWindowDetail, quotaNumber } from './QuotaWindowDetail';
import { familyEstimates, quotaFamilies, WEEKLY_WINDOW_MINUTES, windowLabel } from './quotaFamilies';
import { resetCountdown } from './quotaUsage';
import type { QuotaEstimate, QuotaFamily } from './quotaFamilies';
import type { QuotaAccount } from './quotaUsage';

type Level = 0 | 1 | 2;
type Selection = { accountPin: string; windowIndex: number; windowName: string };

function windowTitle(name: string) {
  const minutes = quotaWindowMinutes(name);
  return minutes ? windowLabel(minutes) : name || '额度窗口';
}

function ResetCountdown({ resetsAt }: { resetsAt?: string }) {
  const label = useClockValue(now => resetsAt ? resetCountdown(resetsAt, now) : '重置时间未提供');
  return <Label size={11} tone="muted">{label}</Label>;
}

function estimateValue(estimate: QuotaEstimate) {
  return estimate.relative ? `${quotaNumber.format(estimate.remaining / estimate.limit * 100)}%`
    : `${quotaNumber.format(estimate.remaining)} ${estimate.unit}`;
}

function Estimates({ group, summary }: { group: QuotaFamily; summary?: boolean }) {
  const p = usePalette();
  const now = Number(useClockValue(value => String(Math.floor(value / 30_000) * 30_000)));
  const estimates = familyEstimates(group.accounts, now || Date.now());
  if (!estimates.length) return <Label size={12} tone="muted">{summary ? '暂无同窗口的额度读数' : `${group.accounts.length} 个账号`}</Label>;
  return estimates.map((estimate, index) => {
    const period = estimate.minutes === WEEKLY_WINDOW_MINUTES ? '周额度' : `当前 ${windowLabel(estimate.minutes)}`;
    const scope = [estimate.lane, `${estimate.accounts} 个账号`].filter(Boolean).join(' · ');
    const meter = <ProportionBar segments={[{ key: 'remaining', color: p.primary, value: estimate.remaining },
      { key: 'used', color: p.track, value: estimate.limit - estimate.remaining }]} height={6} />;
    return <View key={estimate.minutes} style={[styles.estimate, index > 0 && styles.estimateDivider, { borderColor: p.border }]}>
      {summary ? <>
        <Label size={13} tone="muted">{period} · {estimate.relative ? '账号平均剩余比例' : '预计剩余额度'}</Label>
        <Label size={26} weight="bold" tone="primary">{estimateValue(estimate)}</Label>
        {meter}
        <Label size={12} tone="muted">{scope}{estimate.relative ? '' : ` · 合计 ${quotaNumber.format(estimate.limit)} ${estimate.unit}`}</Label>
      </> : <>
        <Label size={12} tone="muted">{period} · {scope} · {estimate.relative ? '平均剩余' : '预计剩余'}</Label>
        {meter}
        <Label size={15} weight="bold" tone="primary">{estimateValue(estimate)}</Label>
      </>}
    </View>;
  });
}

export function QuotaDrilldown({ quotas, header, resetControls, run, historyAllowed, historySupported, companion, forecastSupported, onNestedChange }: {
  quotas: QuotaAccount[]; header: ReactNode; resetControls: (account: QuotaAccount) => ReactNode; run: RunAction;
  companion: Companion; forecastSupported: boolean;
  historyAllowed: boolean; historySupported: boolean; onNestedChange?: (nested: boolean) => void;
}) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const reduced = useReduceMotion();
  const groups = useMemo(() => quotaFamilies(quotas), [quotas]);
  const [groupKey, setGroupKey] = useState<string>();
  const [selection, setSelection] = useState<Selection>();
  const [level, setLevel] = useState<Level>(0);
  const [width, setWidth] = useState(0);
  const position = useRef(new Animated.Value(0)).current;
  const busy = useRef(false);
  const touchStart = useRef(0);
  const pushing = useRef<Level>(undefined);
  const animation = useRef<Animated.CompositeAnimation>(undefined);
  const group = groups.find(entry => entry.key === groupKey);
  const account = group?.accounts.find(entry => entry.accountPin === selection?.accountPin);
  const window = selection && account?.windows[selection.windowIndex];
  const matchedWindow = window?.name === selection?.windowName ? window : undefined;

  const move = useCallback((target: Level, done: () => void) => {
    const complete = () => { busy.current = false; done(); };
    if (reduced) { position.setValue(target); complete(); return; }
    busy.current = true;
    animation.current = Animated.timing(position, { toValue: target, duration: 245, easing: Easing.out(Easing.cubic),
      useNativeDriver: true, isInteraction: false });
    animation.current.start(({ finished }) => { if (finished) complete(); });
  }, [position, reduced]);

  useLayoutEffect(() => {
    if (pushing.current !== level) return;
    pushing.current = undefined;
    move(level, () => {});
  }, [level, move]);
  useLayoutEffect(() => { onNestedChange?.(level > 0); }, [level, onNestedChange]);
  useLayoutEffect(() => () => {
    animation.current?.stop();
    busy.current = false;
    onNestedChange?.(false);
  }, [onNestedChange]);

  const pop = useCallback(() => {
    if (level === 0 || busy.current) return false;
    const target = level === 2 ? 1 : 0;
    move(target, () => {
      setLevel(target);
      if (target === 0) setGroupKey(undefined);
      else setSelection(undefined);
    });
    return true;
  }, [level, move]);
  useEffect(() => {
    if (Platform.OS !== 'android' || level === 0) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { pop(); return true; });
    return () => subscription.remove();
  }, [level, pop]);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: event => {
      touchStart.current = event.nativeEvent.pageX;
      return false;
    },
    onMoveShouldSetPanResponderCapture: (_, g) => Platform.OS === 'ios' && level > 0 && !busy.current && width > 0 &&
      touchStart.current <= 32 + insets.left && g.numberActiveTouches === 1 && g.dx > 10 && g.dx > Math.abs(g.dy) * 1.4,
    onPanResponderMove: (_, g) => {
      if (!reduced && !busy.current) position.setValue(level - Math.max(0, Math.min(1, g.dx / width)));
    },
    onPanResponderRelease: (_, g) => {
      if (g.dx > width * 0.24 || (g.dx > 40 && g.vx > 0.45)) pop();
      else move(level, () => {});
    },
    onPanResponderTerminate: () => move(level, () => {}),
  }), [insets.left, level, move, pop, position, reduced, width]);

  function openFamily(key: string) {
    if (busy.current) return;
    busy.current = true;
    pushing.current = 1;
    setGroupKey(key);
    setLevel(1);
  }

  function openWindow(selected: Selection) {
    if (busy.current) return;
    busy.current = true;
    pushing.current = 2;
    setSelection(selected);
    setLevel(2);
  }

  function layer(index: Level, content: ReactNode) {
    const translateX = position.interpolate({ inputRange: [index - 1, index, index + 1], outputRange: [width, 0, -width * 0.27], extrapolate: 'clamp' });
    return <Animated.View key={index} style={[styles.layer, { transform: [{ translateX }], backgroundColor: p.bg }]}
      pointerEvents={level === index ? 'auto' : 'none'} accessibilityElementsHidden={level !== index}
      importantForAccessibility={level === index ? 'auto' : 'no-hide-descendants'}>
      {content}
    </Animated.View>;
  }

  function back(label: string) {
    return <Pressable testID="quota-back" accessibilityRole="button" accessibilityLabel={`返回${label}`} onPress={pop}
      style={({ pressed }) => [styles.back, { opacity: pressed ? 0.65 : 1 }]}>
      <Icon name="chevron-left" size={22} color={p.primary} />
      <Label tone="primary" weight="medium">{label}</Label>
    </Pressable>;
  }

  const safeContent = [styles.content, { paddingBottom: Math.max(20, insets.bottom + 12) }];
  return <View style={styles.stage} onLayout={event => setWidth(event.nativeEvent.layout.width)} {...pan.panHandlers}>
    {layer(0, <ScrollView testID="quota-families" contentContainerStyle={styles.content}>
      {header}
      <Label size={17} weight="bold">模型家族</Label>
      {!groups.length && <Card style={styles.empty}>
        <EmptyIllustration kind="quotas" size={68} />
        <Label weight="bold">暂无订阅配额</Label>
        <Label size={12} tone="muted">点按「刷新配额」从 Mac 获取最新配额。</Label>
      </Card>}
      {groups.map((entry, index) => <Pressable key={entry.key} accessibilityRole="button" testID={`quota-family-${index}`}
        onPress={() => openFamily(entry.key)} style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}>
        <Card>
          <View style={styles.row}>
            <BrandBadge id={entry.brand} label={entry.name} size={38} />
            <Label size={16} weight="bold" style={styles.grow}>{entry.name}</Label>
            <Icon name="chevron-right" size={18} color={p.muted} />
          </View>
          <Estimates group={entry} />
        </Card>
      </Pressable>)}
    </ScrollView>)}
    {groupKey && layer(1, <>
      {back('额度用量')}
      <ScrollView testID="quota-family-detail" contentContainerStyle={safeContent}>
        {!group ? <Label tone="muted">Mac 未返回这个模型家族的配额。</Label> : <>
          <View accessible accessibilityRole="header">
            <Label size={24} weight="bold">{group.name}</Label>
            <Label size={13} tone="muted">{group.accounts.length} 个账号</Label>
          </View>
          <FamilyQuotaForecasts key={group.key} family={group} families={groups} companion={companion}
            supported={forecastSupported} active={level === 1} />
          <Card><Estimates group={group} summary /></Card>
          <Label size={17} weight="bold">按账号查看</Label>
          {group.accounts.map((entry, index) => {
            const identity = formatAccountIdentity(entry);
            return <Card key={entry.accountPin}>
              <View style={styles.row}>
                <BrandBadge id={entry.providerId} label={entry.providerName} size={32} />
                <View style={styles.grow}>
                  <Label weight="bold" numberOfLines={1}>{identity.primary}</Label>
                  <Label size={12} tone="muted" numberOfLines={1}>{identity.planBadge || entry.providerName || identity.kindLabel}</Label>
                  {identity.secondary && <Label size={11} tone="muted" numberOfLines={1}>{identity.secondary}</Label>}
                </View>
                {!entry.enabled ? <BadgePill label="已停用" /> : entry.signInStatus === 'expired' ? <BadgePill label="登录已失效" tone="warning" /> : null}
              </View>
              {entry.windows.map((item, windowIndex) => <Pressable key={windowIndex} testID={`quota-window-${index}-${windowIndex}`}
                accessibilityRole="button"
                onPress={() => openWindow({ accountPin: entry.accountPin, windowIndex, windowName: item.name })}
                style={({ pressed }) => [styles.row, styles.window, { borderColor: p.border, opacity: pressed ? 0.72 : 1 }]}>
                <View style={styles.grow}>
                  <Label weight="medium">{windowTitle(item.name)}</Label>
                  <ResetCountdown resetsAt={item.resetsAt} />
                </View>
                <Label size={12} tone="muted" numberOfLines={2} style={styles.reading}>{item.usedPercent === undefined
                  ? item.displayText || '暂无读数' : `${quotaNumber.format(100 - item.usedPercent)}% 剩余`}</Label>
                <Icon name="chevron-right" size={16} color={p.muted} />
              </Pressable>)}
              {!entry.windows.length && <><Label size={12} tone="muted">Mac 暂未提供额度窗口。</Label>{resetControls(entry)}</>}
            </Card>;
          })}
        </>}
      </ScrollView>
    </>)}
    {selection && layer(2, <>
      {back(group?.name || '模型家族')}
      <ScrollView testID="quota-window-detail" contentContainerStyle={safeContent}>
        {account && matchedWindow ? <>
          <View accessible accessibilityRole="header">
            <Label size={24} weight="bold">{formatAccountIdentity(account).primary}</Label>
            <Label size={13} tone="muted">{windowTitle(matchedWindow.name)} · {account.planName || account.providerName}</Label>
          </View>
          <QuotaWindowDetail accountPin={account.accountPin} windowIndex={selection.windowIndex} window={matchedWindow}
            run={run} allowed={historyAllowed} supported={historySupported} />
          {resetControls(account)}
        </> : <Label tone="muted">这个额度窗口已更新，请返回选择。</Label>}
      </ScrollView>
    </>)}
  </View>;
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: 'hidden' },
  layer: StyleSheet.absoluteFill,
  content: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 20, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  grow: { flex: 1, minWidth: 0 },
  reading: { flexShrink: 1 },
  back: { minHeight: 46, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 13 },
  empty: { alignItems: 'center', paddingVertical: 20 },
  estimate: { gap: 10 },
  estimateDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  window: { minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 5 },
});
