import { Activity, memo, startTransition, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AppState, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { addNetworkStateListener } from 'expo-network';
import { modelName } from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { BotAlertBanner, BotTopPill } from './src/bot/BotSheet';
import { BotSurface } from './src/bot/BotChat';
import { clearInspectionAction } from './src/bot/useInspection';
import { ModelTraceSheet, ModelTraceSummaryCard } from './src/bot/ModelTraceSheet';
import { EmptyIllustration } from './src/charts';
import { Companion } from './src/companion';
import { Icon } from './src/icons';
import type { IconName } from './src/icons';
import { PageTransition, PulseDot } from './src/motion';
import { nativeRandom } from './src/nativeRandom';
import { nativeDecrypt } from './src/nativeDecrypt';
import { PairScreen } from './src/PairScreen';
import { ArenaSurface } from './src/ArenaSurface';
import { describeRelay, transportNames } from './src/transportPresentation';
import { Accounts } from './src/screens/Accounts';
import { Overview } from './src/screens/Overview';
import { SubscriptionQuotas } from './src/screens/SubscriptionQuotas';
import { listenQuotaNotifications, quotaPushConfigured, revokeQuotaNotifications, setQuotaNotifications } from './src/quotaNotifications';
import { Quotas, SharedUsage } from './src/screens/Quotas';
import { Routing } from './src/screens/Routing';
import type { ScreenProps } from './src/screenProps';
import { BadgePill, Button, Card, Chip, Field, Label, Sheet, usePalette } from './src/ui';

const options: SecureStore.SecureStoreOptions = { keychainService: 'magpie-mobile', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const controlTabs = ['控制台', '实时路由', '额度用量', '号池管理'] as const;
const tabs = [...controlTabs, '更多'] as const;
type Tab = typeof controlTabs[number] | '竞技场';
const TAB_META: Record<typeof tabs[number], { icon: IconName; testID: string }> = {
  控制台: { icon: 'dashboard', testID: 'tab-overview' },
  实时路由: { icon: 'git-branch', testID: 'tab-routing' },
  额度用量: { icon: 'pie-chart', testID: 'tab-quotas' },
  号池管理: { icon: 'users', testID: 'tab-accounts' },
  更多: { icon: 'grid', testID: 'tab-more' },
};

function sameSections(keys: readonly (keyof ScreenProps['snapshot'])[]) {
  return (a: ScreenProps, b: ScreenProps) => a.run === b.run && a.quotaFocus === b.quotaFocus &&
    keys.every(key => a.snapshot[key] === b.snapshot[key]);
}
const StableOverview = memo(Overview, sameSections(['macInfo', 'allowedProvider', 'agents', 'providers', 'recentSessions', 'usage']));
const StableQuotas = memo(Quotas, sameSections(['macInfo', 'allowedProvider', 'quotas', 'providers', 'usage', 'quotaHistorySupported', 'subscriptionsSupported']));
const StableAccounts = memo(Accounts, sameSections(['macInfo', 'allowedProvider', 'canUpdateAccounts', 'providers', 'quotas', 'seatHealth', 'providerPresets']));
const idleTraces: ScreenProps['traces'] = { inFlightCount: 0, items: [] };
const ScreenContent = memo(function ScreenContent({ companion, tab, onLiveChange, quotaFocus, onQuotaNestedChange, routingHeader }: {
  companion: Companion; tab: typeof controlTabs[number]; onLiveChange: (active: boolean) => void; quotaFocus?: string; onQuotaNestedChange?: (nested: boolean) => void;
  routingHeader?: ReactNode;
}) {
  const snapshot = useStore(companion.store, state => state.snapshot);
  const traces = useStore(companion.store, state => tab === '实时路由' ? state.traces : idleTraces);
  if (!snapshot) return null;
  if (snapshot.usageOnly) return <>
    <ModelTraceSummaryCard key={snapshot.macInfo.macId} companion={companion} />
    <SharedUsage usage={snapshot.usage} />
  </>;
  const props: ScreenProps = { snapshot, traces, run: companion.run, quotaFocus, onQuotaNestedChange };
  if (tab === '实时路由') return <Routing {...props} onLiveChange={onLiveChange} shellHeader={routingHeader} />;
  if (tab === '额度用量') return <StableQuotas {...props} companion={companion} />;
  const Screen = tab === '控制台' ? StableOverview : StableAccounts;
  return <Screen {...props} />;
});

function Shell() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const tabBottomPadding = Platform.OS === 'ios' ? Math.max(5, insets.bottom - 23) : Math.max(5, insets.bottom);
  const [companion] = useState(() => new Companion({
    get: (key) => SecureStore.getItemAsync(key, options),
    set: (key, value) => SecureStore.setItemAsync(key, value, options),
    remove: (key) => SecureStore.deleteItemAsync(key, options),
  }, nativeRandom, nativeDecrypt));
  const state = useStore(companion.store, useShallow(state => ({
    loaded: state.loaded, macs: state.macs, activeMacId: state.activeMacId, status: state.status, error: state.error,
    hasSnapshot: state.snapshot !== null,
    usageOnly: state.snapshot?.usageOnly,
    transport: state.snapshot?.transport, transportFailure: state.transportFailure,
    botSummary: state.snapshot?.botSummary,
    hasExpiredAccount: Boolean(state.snapshot?.quotas.some(q => q.signInStatus === 'expired')),
    hasInFlight: state.traces.inFlightCount > 0,
  })));
  useEffect(() => {
    let previous: string | undefined;
    const sub = addNetworkStateListener(({ type, isConnected }) => {
      const key = type + '/' + isConnected;
      if (previous !== key && (previous !== undefined || isConnected === false)) {
        companion.networkChanged(isConnected !== false);
      }
      previous = key;
    });
    return () => sub.remove();
  }, [companion]);
  const active = state.macs.find(({ macId }) => macId === state.activeMacId);
  const [tab, setTab] = useState<Tab>('控制台');
  const [subscriptionMac, setSubscriptionMac] = useState<string>();
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string>();
  const [openQuotaMac, setOpenQuotaMac] = useState<string>();
  const { subscriptionAccess, subscriptions, subscriptionError } = useStore(companion.store, useShallow(state => ({
    subscriptionAccess: state.subscriptionAccess, subscriptions: state.subscriptions, subscriptionError: state.subscriptionError,
  })));
  const [fingerprintLink, setFingerprintLink] = useState<{ macId: string; runId: string }>();
  const [fingerprintRun, setFingerprintRun] = useState<string>();
  const clearFingerprintRun = useCallback(() => setFingerprintRun(undefined), []);
  useEffect(() => listenQuotaNotifications(setOpenQuotaMac, (macId, runId) => setFingerprintLink({ macId, runId })), []);
  useEffect(() => companion.onBindingRemoved(macId => {
    for (const topic of ['quota', 'modeltrace'] as const) {
      void revokeQuotaNotifications(macId, topic).catch(() => { /* Desktop revokes independently when notified. */ });
    }
  }), [companion]);
  useEffect(() => {
    if (!openQuotaMac || !state.loaded) return;
    if (!state.macs.some(mac => mac.macId === openQuotaMac)) { setOpenQuotaMac(undefined); return; }
    if (state.activeMacId !== openQuotaMac) {
      void companion.select(openQuotaMac).catch(() => setOpenQuotaMac(undefined));
      return;
    }
    if (state.status !== 'online' || !subscriptionAccess) return;
    if (subscriptionAccess.shared) setSubscriptionMac(openQuotaMac);
    setOpenQuotaMac(undefined);
  }, [companion, openQuotaMac, state.loaded, state.macs, state.activeMacId, state.status, subscriptionAccess]);
  const showingSubscriptions = Boolean(subscriptionAccess?.shared && subscriptionMac === state.activeMacId);
  useEffect(() => {
    if (!showingSubscriptions || state.status !== 'online') return;
    const timer = setInterval(() => { void companion.reloadSubscriptions(); }, 60_000);
    return () => clearInterval(timer);
  }, [companion, showingSubscriptions, state.status]);
  useEffect(() => {
    if (state.status === 'online' && subscriptionAccess && !subscriptionAccess.notificationsAllowed && state.activeMacId) {
      void revokeQuotaNotifications(state.activeMacId).catch(() => { /* Desktop revokes independently. */ });
    }
  }, [state.activeMacId, state.status, subscriptionAccess]);
  const toggleQuotaPush = () => {
    if (!subscriptionAccess?.notificationsAllowed || pushBusy) return;
    setPushBusy(true);
    setPushError(undefined);
    void setQuotaNotifications(companion, !subscriptionAccess.notificationsEnabled)
      .catch(error => setPushError(error instanceof Error ? error.message : '通知设置失败'))
      .finally(() => setPushBusy(false));
  };
  const [moreOpen, setMoreOpen] = useState(false);
  const [modelTraceOpen, setModelTraceOpen] = useState(false);
  useEffect(() => companion.store.subscribe((current, previous) => {
    if (!current.snapshot || current.activeMacId !== previous.activeMacId) clearInspectionAction(companion);
  }), [companion]);
  const [arenaMounted, setArenaMounted] = useState(false);
  const openArena = useCallback(() => { setMoreOpen(false); setArenaMounted(true); setTab('竞技场'); }, []);
  const closeArena = useCallback(() => setTab('控制台'), []);
  const [preparedTabMacId, setPreparedTabMacId] = useState<string>();
  const [visible, setVisible] = useState(AppState.currentState !== 'background');
  const [routeLive, setRouteLive] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const [unbinding, setUnbinding] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const unbindLock = useRef(false);
  const [alias, setAlias] = useState('');
  const [pairing, setPairing] = useState(false);
  const [initialLink, setInitialLink] = useState('');
  const [problem, setProblem] = useState('');
  const [botMounted, setBotMounted] = useState(false);
  const [botOpen, setBotOpen] = useState(false);
  const [botAnchor, setBotAnchor] = useState<{ id: string; order: number }>();
  useEffect(() => {
    if (!fingerprintLink || !state.loaded) return;
    if (!state.macs.some(mac => mac.macId === fingerprintLink.macId)) { setFingerprintLink(undefined); return; }
    if (state.activeMacId !== fingerprintLink.macId) {
      void companion.select(fingerprintLink.macId).catch(() => setFingerprintLink(undefined));
      return;
    }
    if (state.status !== 'online' || !state.hasSnapshot) {
      if (state.status === 'offline') setProblem('巡检所在的 Mac 暂未连接，连接后会打开本轮报告。');
      return;
    }
    if (!state.usageOnly) {
      setProblem('');
      setModelTraceOpen(false); setMoreOpen(false);
      setFingerprintRun(fingerprintLink.runId);
      setBotMounted(true);
      setBotOpen(true);
    }
    setFingerprintLink(undefined);
  }, [companion, fingerprintLink, state.loaded, state.macs, state.activeMacId, state.hasSnapshot, state.usageOnly, state.status]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [quotaTrip, setQuotaTrip] = useState<{ accountPin: string; previous: Tab }>();
  const [quotaNested, setQuotaNested] = useState(false);
  const closeBot = useCallback(() => setBotOpen(false), []);

  useEffect(() => {
    const macId = state.activeMacId;
    if (!state.hasSnapshot || !macId) return;
    const id = requestIdleCallback(() => startTransition(() => setPreparedTabMacId(macId)));
    return () => cancelIdleCallback(id);
  }, [state.activeMacId, state.hasSnapshot]);

  useEffect(() => {
    setModelTraceOpen(false); setMoreOpen(false);
    setBotOpen(false); setBotMounted(false); setBotAnchor(undefined); setDismissed(new Set()); setQuotaTrip(undefined);
    setUnbinding(undefined);
  }, [state.activeMacId]);

  useEffect(() => {
    if (!state.hasSnapshot || state.usageOnly) { setModelTraceOpen(false); setFingerprintRun(undefined); setBotOpen(false); setQuotaTrip(undefined); setQuotaNested(false); }
  }, [state.hasSnapshot, state.usageOnly]);

  useEffect(() => {
    void companion.load().catch(() => setProblem('无法打开本机绑定记录，请重试'));
    return () => companion.dispose();
  }, [companion]);
  useEffect(() => {
    companion.setForeground(AppState.currentState !== 'background');
    const subscription = AppState.addEventListener('change', (value) => {
      setVisible(value === 'active');
      if (value === 'active' || value === 'background') companion.setForeground(value === 'active');
    });
    return () => subscription.remove();
  }, [companion]);
  useEffect(() => {
    companion.setLive(!state.usageOnly && visible && !pairing && !botOpen && tab === '实时路由' && routeLive);
  }, [botOpen, companion, pairing, routeLive, state.usageOnly, tab, visible]);
  useEffect(() => {
    let mounted = true;
    const open = (url: string | null | undefined) => {
      if (!mounted || !url?.startsWith('magpie-mobile://pair?')) return;
      setSwitching(false);
      setInitialLink(url);
      setPairing(true);
    };
    const subscription = Linking.addEventListener('url', ({ url }) => open(url));
    void Linking.getInitialURL().then(open, () => {});
    return () => { mounted = false; subscription.remove(); };
  }, []);

  const select = async (macId: string) => {
    try { await companion.select(macId); setSwitching(false); setProblem(''); }
    catch { setProblem('没有切换到这台 Mac，请再试一次'); }
  };
  const saveAlias = async () => {
    if (!renaming) return;
    try { await companion.rename(renaming, alias); setRenaming(undefined); setProblem(''); }
    catch { setProblem('没有保存备注，请再试一次'); }
  };
  const startPair = () => { setRenaming(undefined); setSwitching(false); setInitialLink(''); setPairing(true); };
  const online = state.status === 'online' && state.hasSnapshot;
  const activeTab = state.usageOnly ? '控制台' : tab;
  const showShellChrome = showingSubscriptions || state.usageOnly || !(online && tab === '额度用量' && quotaNested && !quotaTrip);
  const activeTransport = active && (online && state.transport ? state.transport : describeRelay(active.relay));
  const exhausted = state.transportFailure === 'quota_exceeded';
  const rebind = state.transportFailure === 'rebind';
  const confirmUnbind = async () => {
    if (unbindLock.current || !unbinding || companion.store.getState().activeMacId !== unbinding) return;
    unbindLock.current = true;
    setRemoving(true);
    setProblem('');
    try {
      if (online) await companion.unbind();
      else await companion.forget(unbinding);
      setUnbinding(undefined);
      setSwitching(false);
      setTab('控制台');
    } catch {
      setProblem(online ? '未能确认双方解绑，请重试。' : '未能移除本机的配对记录，请重试。');
    } finally {
      unbindLock.current = false;
      setRemoving(false);
    }
  };
  const arenaVisible = state.loaded && !pairing && activeTab === '竞技场';
  const renderedTabs = state.usageOnly ? ['控制台'] as const : active && preparedTabMacId === active.macId
    ? controlTabs.filter(item => item !== '实时路由' || item === tab) : tab === '竞技场' ? [] : [tab];
  const status = state.status === 'online' ? '实时在线' : state.status === 'connecting' ? '正在连接' : '未连接';
  const { hasExpiredAccount, hasInFlight } = state;
  const alert = state.botSummary?.latestUnreadAlert;
  const alertKey = alert && `${alert.messageId}:${alert.order}`;
  const openBot = (anchor?: { id: string; order: number }) => { setBotAnchor(anchor); setBotMounted(true); setBotOpen(true); };
  const returnToBot = () => {
    if (quotaTrip) setTab(quotaTrip.previous);
    setQuotaTrip(undefined);
    setBotOpen(true);
  };

  const shellHeader = active ? <>
    <View style={styles.top}>
      <Pressable accessibilityRole="button" accessibilityLabel={`切换已绑定的 Mac，${active.alias || active.hostname}，${status}，${transportNames[activeTransport!.kind]}`} testID="mac-switcher" onPress={() => { setProblem(''); setSwitching(true); }}
        style={({ pressed }) => [styles.macTarget, { opacity: pressed ? 0.75 : 1 }]}>
        <View style={[styles.macPill, { backgroundColor: p.surface, borderColor: p.border }]}>
          <View style={[styles.macIconWrap, { backgroundColor: state.status === 'online' ? p.successSoft : p.soft }]}>
            <Icon name="laptop" size={14} color={state.status === 'online' ? p.success : p.muted} />
          </View>
          <PulseDot color={state.status === 'online' ? p.success : state.status === 'connecting' ? p.warning : p.muted} active={state.status === 'online'} size={7} />
          <Label size={13} weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>{active.alias || active.hostname}</Label>
          <Icon name="chevron-down" size={14} color={p.muted} />
        </View>
      </Pressable>
      <View style={styles.topActions}>
        <BadgePill icon="shield" label={state.status === 'online' ? 'E2EE 在线' : status} style={styles.connectionBadge}
          tone={state.status === 'online' ? 'success' : state.status === 'connecting' ? 'warning' : 'neutral'} />
        {!state.usageOnly && <BotTopPill unread={state.botSummary?.unread ?? 0} onPress={() => quotaTrip ? returnToBot() : openBot()} />}
      </View>
    </View>
    {state.status === 'online' && subscriptionAccess?.shared && (state.usageOnly || tab === '额度用量' || showingSubscriptions) &&
      <View style={styles.quotaReturn} accessibilityRole="tablist">
        <Chip label={state.usageOnly ? '网关用量' : '额度用量'} icon="activity" testID="subscription-back"
          onPress={() => setSubscriptionMac(undefined)} />
        <Chip label="订阅额度" icon="pie-chart" testID="subscription-tab" onPress={() => {
          setSubscriptionMac(state.activeMacId ?? undefined);
          void companion.reloadSubscriptions();
        }} />
      </View>}
    {alert && alertKey && !dismissed.has(alertKey) && !quotaTrip ? <BotAlertBanner alert={alert}
      open={() => openBot({ id: alert.messageId, order: alert.order })}
      dismiss={() => setDismissed(current => new Set([...current, alertKey]))} /> : null}
  </> : null;

  return <SafeAreaView edges={['top', 'left', 'right']} style={[styles.root, { backgroundColor: p.bg }]}>
    <StatusBar style={p.bg === '#0D1523' ? 'light' : 'dark'} />
    {arenaMounted && <View style={arenaVisible ? [styles.panel, !active && { paddingBottom: insets.bottom }] : styles.hidden}>
      <ArenaSurface key={active?.macId || 'standalone'} companion={companion} macId={active?.macId}
        visible={arenaVisible && visible} standalone={!active} onBack={closeArena} />
    </View>}
    {!state.loaded ? <View style={styles.center}>
      <EmptyIllustration kind="pair" />
      <Label tone={problem ? 'danger' : 'muted'}>{problem || '正在打开 Magpie…'}</Label>
      {problem ? <Button icon="refresh" label="重试" onPress={() => { setProblem(''); void companion.load().catch(() => setProblem('无法打开本机绑定记录，请重试')); }} /> : null}
    </View> : pairing || !active ? !arenaVisible && <PairScreen key={pairing ? `pair:${initialLink.length}` : 'first-pair'} initialLink={initialLink}
      onCancel={active ? () => { setPairing(false); setInitialLink(''); } : undefined}
      onArena={!pairing && !active ? openArena : undefined}
      onBind={async (uri) => {
        setSubscriptionMac(undefined); setPushError(undefined);
        await companion.bind(uri, modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Android'));
        setPairing(false); setInitialLink(''); setTab('控制台'); setProblem('');
      }} /> : <>
      <View style={arenaVisible ? styles.hidden : styles.panel} accessibilityElementsHidden={botOpen || arenaVisible}
        importantForAccessibility={botOpen || arenaVisible ? 'no-hide-descendants' : 'auto'}>
        {showShellChrome && (!online || showingSubscriptions || activeTab !== '实时路由') && shellHeader}
        {!state.usageOnly && quotaTrip && tab === '额度用量' ? <View style={styles.quotaReturn}>
          <Chip label="返回管家卡片" icon="chevron-right" testID="bot-return-to-card" onPress={returnToBot} />
        </View> : null}
        {problem && !switching ? <View style={styles.problem}><Label tone="danger">{problem}</Label></View> : null}
        {state.hasSnapshot && !online && <View style={styles.problem}>
          <Label tone="warning">{state.error || '正在重连 Mac，暂时显示上次同步的数据。'}</Label>
        </View>}
        {state.hasSnapshot ? <View key={active.macId} style={styles.content} pointerEvents={online ? 'auto' : 'none'}
          accessibilityElementsHidden={!online} importantForAccessibility={online ? 'auto' : 'no-hide-descendants'}>
          {showingSubscriptions ? <SubscriptionQuotas data={subscriptions} error={pushError || subscriptionError}
            reload={() => { setPushError(undefined); void companion.reloadSubscriptions(); }}
            notification={quotaPushConfigured && subscriptionAccess?.notificationsAllowed ? {
              enabled: subscriptionAccess.notificationsEnabled, busy: pushBusy, toggle: toggleQuotaPush,
            } : undefined} /> : renderedTabs.map(item => <Activity key={item} mode={activeTab === item ? 'visible' : 'hidden'}>
            <PageTransition style={styles.content}>
              <ScreenContent companion={companion} tab={item} onLiveChange={setRouteLive} quotaFocus={item === '额度用量' ? quotaTrip?.accountPin : undefined}
                onQuotaNestedChange={item === '额度用量' ? setQuotaNested : undefined}
                routingHeader={online && item === '实时路由' ? shellHeader : undefined} />
            </PageTransition>
          </Activity>)}
        </View> : <View style={styles.center}>
          <EmptyIllustration kind="offline" />
          <Label size={18} weight="bold">{state.status === 'connecting' ? '正在连接 Mac' : exhausted ? '流量已用尽' : 'Mac 暂未连接'}</Label>
          <Label tone="muted" style={styles.centerText}>{state.error || (state.status === 'connecting' ? '正在建立端到端加密通道…' : '请确认 Mac 上的 Magpie 正在运行且联网正常。')}</Label>
          {state.status !== 'connecting' && (rebind
            ? <Button icon="qr" label="重新扫码绑定" onPress={startPair} testID="mac-rebind" />
            : <Button icon="refresh" label="重新连接" onPress={() => companion.reconnect()} testID="mac-reconnect" />)}
        </View>}
      </View>
      {showShellChrome && !state.usageOnly && <View accessibilityElementsHidden={botOpen} importantForAccessibility={botOpen ? 'no-hide-descendants' : 'auto'}
        style={[styles.tabWrapper, { backgroundColor: p.surface, borderColor: p.border, paddingBottom: tabBottomPadding }]}>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {tabs.map((item) => {
            const activeTab = item === '更多' ? moreOpen || tab === '竞技场' : tab === item;
            const meta = TAB_META[item];
            const showDot = (item === '实时路由' && hasInFlight) || (item === '号池管理' && hasExpiredAccount);
            const dotColor = item === '实时路由' ? p.primary : p.warning;
            return (
              <Pressable key={item} android_ripple={{ color: p.primarySoft, foreground: true }} accessibilityRole="tab" accessibilityLabel={item} accessibilityState={{ selected: activeTab }}
                testID={meta.testID} onPress={() => {
                  setProblem(''); setQuotaTrip(undefined); setSubscriptionMac(undefined);
                  if (item === '更多') { setMoreOpen(true); return; }
                  if (item === '实时路由' && tab !== item) setRouteLive(true);
                  setTab(item);
                }}
                style={({ pressed }) => [styles.tab, activeTab && { backgroundColor: p.primarySoft }, { opacity: pressed ? 0.72 : 1 }]}>
                <View style={styles.tabIconBox}>
                  <Icon name={meta.icon} size={22} color={activeTab ? p.primary : p.muted} strokeWidth={activeTab ? 2.1 : 1.9} />
                  {showDot && <View style={[styles.tabBadgeDot, { backgroundColor: dotColor, borderColor: activeTab ? p.primarySoft : p.surface }]} />}
                </View>
                <Label size={12} numberOfLines={1} weight={activeTab ? 'bold' : 'normal'} tone={activeTab ? 'primary' : 'muted'}>{item}</Label>
              </Pressable>
            );
          })}
        </View>
      </View>}
    </>}
    {moreOpen && <Sheet title="更多" onClose={() => setMoreOpen(false)}>
      <Pressable accessibilityRole="button" accessibilityLabel="模型巡检" testID="menu-model-trace" onPress={() => { setMoreOpen(false); setModelTraceOpen(true); }}
        style={({ pressed }) => [styles.menuItem, { backgroundColor: pressed ? p.primarySoft : p.soft }]}>
        <View style={[styles.menuIcon, { backgroundColor: p.primarySoft }]}><Icon name="scan" size={24} color={p.primary} /></View>
        <View style={styles.menuText}><Label size={16} weight="bold">模型巡检</Label><Label size={13} tone="muted">批量检测、定时巡检与结果复核</Label></View>
        <Icon name="chevron-right" size={18} color={p.muted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="竞技场" testID="tab-arena" onPress={openArena}
        style={({ pressed }) => [styles.menuItem, { backgroundColor: pressed ? p.primarySoft : p.soft }]}>
        <View style={[styles.menuIcon, { backgroundColor: p.primarySoft }]}><Icon name="trophy" size={24} color={p.primary} /></View>
        <View style={styles.menuText}><Label size={16} weight="bold">竞技场</Label><Label size={13} tone="muted">与 AI 同场竞技，查看对战与战绩</Label></View>
        <Icon name="chevron-right" size={18} color={p.muted} />
      </Pressable>
    </Sheet>}
    {active && state.hasSnapshot && !state.usageOnly && modelTraceOpen && !pairing && <ModelTraceSheet key={active.macId} companion={companion} onClose={() => setModelTraceOpen(false)} />}
    {active && state.hasSnapshot && !state.usageOnly && botMounted && !pairing && <BotSurface key={active.macId} companion={companion} visible={botOpen} anchor={botAnchor} fingerprintRun={fingerprintRun} onFingerprintOpened={clearFingerprintRun} onClose={closeBot}
      onNavigate={accountPin => { setQuotaTrip({ accountPin, previous: tab }); setTab('额度用量'); setBotOpen(false); }} />}
    {switching && active ? <Sheet title={unbinding ? (online ? '解绑此 Mac？' : '移除本机配对？') : renaming ? '修改 Mac 备注' : '切换已绑定的 Mac'}
      onClose={() => { if (!unbindLock.current) { setSwitching(false); setRenaming(undefined); setUnbinding(undefined); setProblem(''); } }}>
      {problem ? <View accessibilityLiveRegion="polite"><Label tone="danger">{problem}</Label></View> : null}
      {unbinding === active.macId ? <>
        <Label tone="muted">移除「{active.alias || active.hostname}」后，再次连接需要重新扫码。</Label>
        {!online && <Label tone="warning">此操作只移除这部手机上的配对记录。要撤销 Mac 上的授权，请在 Mac 的设备绑定页解绑这部手机。</Label>}
        <Button icon="unlink" label={removing ? '正在处理…' : online ? '确认解绑' : '从本机移除'} variant="danger" disabled={removing}
          testID="mac-unbind-confirm" onPress={() => void confirmUnbind()} />
        <Button label="取消" variant="secondary" disabled={removing} testID="mac-unbind-cancel"
          onPress={() => { setUnbinding(undefined); setProblem(''); }} />
      </> : renaming ? <>
        <Field label="备注名" value={alias} onChangeText={setAlias} placeholder="留空使用电脑名称" testID="mac-alias" />
        <Button icon="check" label="保存备注" onPress={() => void saveAlias()} testID="mac-alias-save" />
        <Button label="返回电脑列表" variant="ghost" onPress={() => { setRenaming(undefined); setProblem(''); }} />
      </> : <>
        {state.macs.map((item, index) => {
          const selected = active.macId === item.macId;
          const route = selected && activeTransport ? activeTransport : describeRelay(item.relay);
          const quota = selected && online ? route.quota : undefined;
          const remaining = quota && (Math.max(0, quota.quotaBytes - quota.usedBytes) / 1024 ** 3).toFixed(1);
          const detail = route.kind !== 'official' ? route.host : quota?.quotaBytes === Number.MAX_SAFE_INTEGER ? '不限量' : remaining ? `余 ${remaining} GiB`
            : selected && exhausted ? '流量已用尽' : selected && online ? '已连接' : '';
          const relayLabel = [transportNames[route.kind], detail].filter(Boolean).join(' · ');
          return <Card key={item.macId} style={selected ? { borderColor: p.primary, backgroundColor: p.primarySoft } : undefined}>
            <View style={styles.machine}>
              <View style={[styles.machineAvatar, { backgroundColor: selected ? p.primary : p.soft }]}>
                <Icon name="laptop" size={18} color={selected ? p.onPrimary : p.muted} />
              </View>
              <Pressable testID={`mac-choice-${index}`} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => void select(item.macId)} style={styles.machineChoice}>
                <Label weight="bold">{selected ? '✓ ' : ''}{item.alias || item.hostname}</Label>
                <View testID={`mac-relay-${index}`}><Label size={12} tone="muted">{relayLabel}</Label></View>
              </Pressable>
              <Chip icon="pen" label="改备注" testID={`mac-edit-${index}`} onPress={() => { setRenaming(item.macId); setAlias(item.alias || ''); setProblem(''); }} />
            </View>
          </Card>;
        })}
        <Button icon="qr" label="扫码绑定新 Mac" onPress={startPair} testID="mac-pair-another" />
        <Button icon="unlink" label="解绑此 Mac" variant="danger" testID="mac-unbind"
          onPress={() => { setUnbinding(active.macId); setProblem(''); }} />
      </>}
    </Sheet> : null}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider initialMetrics={initialWindowMetrics}><Shell /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  root: { flex: 1 }, panel: { flex: 1, width: '100%', maxWidth: 650, alignSelf: 'center' }, content: { flex: 1 },
  hidden: { display: 'none' },
  top: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  connectionBadge: { alignSelf: 'center' },
  quotaReturn: { paddingHorizontal: 16 },
  macTarget: { minHeight: 44, flexShrink: 1, justifyContent: 'center' },
  macPill: { flexDirection: 'row', gap: 6, alignItems: 'center', paddingLeft: 6, paddingRight: 10, paddingVertical: 5, borderWidth: 1, borderRadius: 22 },
  macIconWrap: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  problem: { paddingHorizontal: 16, paddingVertical: 4 },
  tabWrapper: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, paddingHorizontal: 12 },
  tabs: { width: '100%', maxWidth: 650, alignSelf: 'center', flexDirection: 'row', gap: 8 },
  tab: { flex: 1, minHeight: 56, borderRadius: 16, borderCurve: 'continuous', overflow: 'hidden', justifyContent: 'center', gap: 4, alignItems: 'center', paddingVertical: 6 },
  menuItem: { minHeight: 80, borderRadius: 16, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  menuIcon: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  menuText: { flex: 1, gap: 4 },
  tabIconBox: { position: 'relative' },
  tabBadgeDot: { position: 'absolute', top: 0, right: -4, width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 }, centerText: { textAlign: 'center', maxWidth: 300 },
  machine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  machineAvatar: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  machineChoice: { flex: 1, gap: 3, justifyContent: 'center', minHeight: 44 },
});
