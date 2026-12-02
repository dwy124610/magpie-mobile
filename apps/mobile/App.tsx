import { useEffect, useState } from 'react';
import { AppState, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { getRandomValues } from 'expo-crypto';
import { modelName } from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { Companion } from './src/companion';
import { PairScreen } from './src/PairScreen';
import { Accounts } from './src/screens/Accounts';
import { Overview } from './src/screens/Overview';
import { Quotas } from './src/screens/Quotas';
import { Routing } from './src/screens/Routing';
import type { ScreenProps } from './src/screenProps';
import { Button, Card, Chip, Field, Label, Sheet, usePalette } from './src/ui';

const options: SecureStore.SecureStoreOptions = { keychainService: 'magpie-mobile', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const tabs = ['控制台', '实时路由', '额度用量', '号池管理'] as const;
type Tab = typeof tabs[number];

function Shell() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [companion] = useState(() => new Companion({
    get: (key) => SecureStore.getItemAsync(key, options),
    set: (key, value) => SecureStore.setItemAsync(key, value, options),
    remove: (key) => SecureStore.deleteItemAsync(key, options),
  }, (size) => getRandomValues(new Uint8Array(size))));
  const state = useStore(companion.store);
  const active = state.macs.find(({ macId }) => macId === state.activeMacId);
  const [tab, setTab] = useState<Tab>('控制台');
  const [visible, setVisible] = useState(AppState.currentState !== 'background');
  const [routeLive, setRouteLive] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const [alias, setAlias] = useState('');
  const [pairing, setPairing] = useState(false);
  const [initialLink, setInitialLink] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    void companion.load().catch(() => setProblem('无法打开本机绑定记录，请重试'));
    return () => companion.dispose();
  }, [companion]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (value) => setVisible(value === 'active'));
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    companion.setLive(visible && !pairing && tab === '实时路由' && routeLive);
  }, [companion, pairing, routeLive, tab, visible]);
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
  const screenProps: ScreenProps | undefined = state.status === 'online' && state.snapshot ? {
    snapshot: state.snapshot, traces: state.traces,
    run: (method, params) => companion.run(method, params), unbind: () => companion.unbind(),
  } : undefined;
  const status = state.status === 'online' ? '实时在线' : state.status === 'connecting' ? '正在连接' : '未连接';
  const routes = { 控制台: Overview, 实时路由: Routing, 额度用量: Quotas, 号池管理: Accounts };
  const Screen = routes[tab];

  return <SafeAreaView edges={['top', 'left', 'right']} style={[styles.root, { backgroundColor: p.bg }]}>
    <StatusBar style={p.bg === '#0D1523' ? 'light' : 'dark'} />
    {!state.loaded ? <View style={styles.center}>
      <Label tone={problem ? 'danger' : 'muted'}>{problem || '正在打开 Magpie…'}</Label>
      {problem ? <Button label="重试" onPress={() => { setProblem(''); void companion.load().catch(() => setProblem('无法打开本机绑定记录，请重试')); }} /> : null}
    </View> : pairing || !active ? <PairScreen key={pairing ? `pair:${initialLink.length}` : 'first-pair'} initialLink={initialLink}
      onCancel={active ? () => { setPairing(false); setInitialLink(''); } : undefined}
      onBind={async (uri) => {
        await companion.bind(uri, modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Android'));
        setPairing(false); setInitialLink(''); setTab('控制台'); setProblem('');
      }} /> : <>
      <View style={styles.panel}>
        <View style={styles.top}>
          <Pressable accessibilityRole="button" accessibilityLabel={`切换已绑定的 Mac，${active.alias || active.hostname}，${status}`} testID="mac-switcher" onPress={() => { setProblem(''); setSwitching(true); }}
            style={({ pressed }) => [styles.macTarget, { opacity: pressed ? 0.75 : 1 }]}>
            <View style={[styles.macPill, { backgroundColor: p.surface, borderColor: p.border }]}>
              <View style={[styles.dot, { backgroundColor: state.status === 'online' ? p.success : p.muted }]} />
              <Label size={13} weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>{active.alias || active.hostname}  ▾</Label>
            </View>
          </Pressable>
        </View>
        {problem && !switching ? <View style={styles.problem}><Label tone="danger">{problem}</Label></View> : null}
        {screenProps ? <View key={active.macId} style={styles.content}>
          {tab === '实时路由' ? <Routing {...screenProps} onLiveChange={setRouteLive} /> : <Screen {...screenProps} />}
        </View> : <View style={styles.center}>
          <Label size={18} weight="bold">{state.status === 'connecting' ? '正在连接 Mac' : 'Mac 暂未连接'}</Label>
          <Label tone="muted" style={styles.centerText}>{state.error || (state.status === 'connecting' ? '正在建立加密连接…' : '请确认 Mac 上的 Magpie 正在运行。')}</Label>
          {state.status !== 'connecting' ? <Button label="重新连接" onPress={() => companion.reconnect()} testID="mac-reconnect" /> : null}
        </View>}
      </View>
      <View style={[styles.tabWrapper, { backgroundColor: p.surface, borderColor: p.border, paddingBottom: Math.max(insets.bottom, 4) }]}>
        <View accessibilityRole="tablist" style={[styles.tabs, { borderColor: p.border }]}>
          {tabs.map((item, index) => <Pressable key={item} accessibilityRole="tab" accessibilityLabel={item} accessibilityState={{ selected: tab === item }}
            testID={['tab-overview', 'tab-routing', 'tab-quotas', 'tab-accounts'][index]} onPress={() => { setProblem(''); if (item === '实时路由' && tab !== item) setRouteLive(true); setTab(item); }}
            style={({ pressed }) => [styles.tab, { opacity: pressed ? 0.7 : 1 }]}>
            <View style={[styles.dot, { backgroundColor: tab === item ? p.primary : p.muted }]} />
            <Label size={12} weight={tab === item ? 'bold' : 'normal'} tone={tab === item ? 'primary' : 'muted'}>{item}</Label>
          </Pressable>)}
        </View>
      </View>
    </>}
    {switching && active ? <Sheet title={renaming ? '修改 Mac 备注' : '切换已绑定的 Mac'} onClose={() => { setSwitching(false); setRenaming(undefined); setProblem(''); }}>
      {problem ? <Label tone="danger">{problem}</Label> : null}
      {renaming ? <>
        <Field label="备注名" value={alias} onChangeText={setAlias} placeholder="留空使用电脑名称" testID="mac-alias" />
        <Button label="保存备注" onPress={() => void saveAlias()} testID="mac-alias-save" />
        <Button label="返回电脑列表" variant="ghost" onPress={() => { setRenaming(undefined); setProblem(''); }} />
      </> : <>
        {state.macs.map((item, index) => {
          const selected = active.macId === item.macId;
          return <Card key={item.macId} style={selected ? { borderColor: p.primary, backgroundColor: p.primarySoft } : undefined}>
            <View style={styles.machine}>
              <Pressable testID={`mac-choice-${index}`} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => void select(item.macId)} style={styles.machineChoice}>
                <Label weight="bold">{selected ? '✓ ' : ''}{item.alias || item.hostname}</Label>
                <Label size={12} tone="muted">{selected ? status : '已绑定 · 点击切换'}{item.magpieVersion ? ` · Magpie ${item.magpieVersion}` : ''}</Label>
              </Pressable>
              <Chip label="改备注" testID={`mac-edit-${index}`} onPress={() => { setRenaming(item.macId); setAlias(item.alias || ''); setProblem(''); }} />
            </View>
          </Card>;
        })}
        <Button label="＋ 扫码绑定新 Mac" onPress={startPair} testID="mac-pair-another" />
      </>}
    </Sheet> : null}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider initialMetrics={initialWindowMetrics}><Shell /></SafeAreaProvider>;
}
const styles = StyleSheet.create({
  root: { flex: 1 }, panel: { flex: 1, width: '100%', maxWidth: 650, alignSelf: 'center' }, content: { flex: 1 },
  top: { paddingHorizontal: 16, alignItems: 'flex-start', paddingTop: 2 }, macTarget: { minHeight: 44, maxWidth: '100%', justifyContent: 'center' },
  macPill: { flexDirection: 'row', gap: 7, alignItems: 'center', paddingHorizontal: 12, paddingVertical: 5, borderWidth: 1, borderRadius: 22 },
  dot: { width: 8, height: 8, borderRadius: 5 }, problem: { paddingHorizontal: 16, paddingVertical: 4 },
  tabWrapper: { borderTopWidth: 1 }, tabs: { width: '100%', maxWidth: 650, alignSelf: 'center', flexDirection: 'row' },
  tab: { flex: 1, minHeight: 48, justifyContent: 'center', gap: 4, alignItems: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 }, centerText: { textAlign: 'center' },
  machine: { flexDirection: 'row', alignItems: 'center', gap: 8 }, machineChoice: { flex: 1, gap: 4, justifyContent: 'center', minHeight: 44 },
});
