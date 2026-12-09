import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSlideProgress } from '../motion';
import { useStore } from 'zustand';
import { botReadOrder, boundBotMessage, configCard, isBotSnapshotPreset, quotaCard, randomId, reportRunIdFromMessage, timeLabel } from '@magpie-mobile/protocol';
import type { BotMessage, BotPreset, BotQuickAction, BotSummary, BotWindow, RpcResult } from '@magpie-mobile/protocol';
import type { Companion } from '../companion';
import { Icon } from '../icons';
import type { IconName } from '../icons';
import { nativeRandom } from '../nativeRandom';
import { Button, Chip, Label, Sheet, usePalette } from '../ui';
import { BotAvatar } from './BotAvatar';
import { BotMessageView } from './BotCards';
import { BotSettingsSheet } from './BotSettingsSheet';

const tap = Platform.OS === 'android' ? 48 : 44;
const presets: Array<{ id: BotPreset; label: string; icon: IconName }> = [
  { id: 'health', label: '体检建议', icon: 'activity' }, { id: 'quotas', label: '查全号额度', icon: 'coins' },
  { id: 'speed', label: '测速排行', icon: 'zap' }, { id: 'config', label: '查配置', icon: 'sliders' },
];
const reason = (error: unknown) => error instanceof Error ? error.message : '请检查 Mac 连接后再试';
type Alert = NonNullable<BotSummary['latestUnreadAlert']>;
type WindowChoice = { id: string; action: BotQuickAction; windows: BotWindow[] };

export function BotTopPill({ unread, onPress }: { unread: number; onPress: () => void }) {
  const p = usePalette();
  return <Pressable accessibilityRole="button" accessibilityLabel={unread ? `Bot 管家，${unread} 条未读提醒` : 'Bot 管家'}
    testID="bot-entry" onPress={onPress} style={({ pressed }) => [styles.topPill, { opacity: pressed ? 0.72 : 1 }]}>
    <View style={[styles.pill, { backgroundColor: p.primarySoft, borderColor: p.border }]}>
      <BotAvatar size={22} />
      <Label size={13} tone="primary" weight="bold" numberOfLines={1}>管家</Label>
      {unread > 0 && <View style={[styles.count, { backgroundColor: p.primary }]}>
        <Label size={11} weight="bold" style={{ color: p.onPrimary }}>{unread}</Label>
      </View>}
    </View>
  </Pressable>;
}

export function BotAlertBanner({ alert, open, dismiss }: { alert: Alert; open: () => void; dismiss: () => void }) {
  const p = usePalette();
  return <View style={[styles.banner, { backgroundColor: p[`${alert.severity}Soft`] }]}>
    <Pressable accessibilityRole="button" testID="bot-alert-banner" onPress={open} style={styles.bannerBody}>
      <Icon name="alert" size={17} color={p[alert.severity]} />
      <Label weight="medium" style={styles.flex} tone={alert.severity} numberOfLines={2}>{alert.title}</Label>
      <Icon name="chevron-right" size={16} color={p[alert.severity]} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="收起这条提醒" testID="bot-alert-dismiss" style={styles.iconButton} onPress={dismiss}>
      <Icon name="chevron-down" size={17} color={p[alert.severity]} />
    </Pressable>
  </View>;
}

export function BotSheet({ companion, visible, anchor, onClose, onNavigate, alertsOnly, onAsk, upgradeHint, onOpenReport }: {
  companion: Companion; visible: boolean; anchor?: { id: string; order: number };
  onClose: () => void; onNavigate: (accountPin: string) => void;
  alertsOnly?: boolean; onAsk?: (text: string, sourceId: string) => void; upgradeHint?: boolean;
  onOpenReport?: (runId: string) => void;
}) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const isDark = p.bg === '#0D1523';
  const progress = useSlideProgress(visible);
  const state = useStore(companion.store, value => value.bot);
  const online = useStore(companion.store, value => value.status === 'online');
  const run = companion.run;
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState('');
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [choice, setChoice] = useState<WindowChoice>();
  const [preview, setPreview] = useState<BotMessage>();
  const [unseen, setUnseen] = useState(false);
  const unseenProgress = useSlideProgress(unseen);
  const busy = useRef(new Set<string>());
  const viewport = useRef<FlatList<BotMessage>>(null);
  const atLatest = useRef(true);
  const sequence = useRef(0);
  const visibleItems = useRef<string[]>([]);
  const retryJump = useRef<number | undefined>(undefined);
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const allowRead = useRef(false);
  const newest = useRef(state);
  newest.current = state;
  allowRead.current = visible && !settings && !menu && online;
  const data = useMemo(() => {
    const messages = (state?.messages ?? []).filter(message => !alertsOnly || message.role === 'system_alert').reverse();
    if (preview && !messages.some(message => message.id === preview.id)) messages.unshift(preview);
    return messages;
  }, [state?.messages, preview, alertsOnly]);
  const jumped = useRef<typeof anchor>(undefined);

  const load = useCallback(() => {
    setIssues(current => ({ ...current, load: '' }));
    void run('bot.getState', {}).catch(error => setIssues(current => ({ ...current, load: reason(error) })));
  }, [run]);
  useEffect(() => { if (visible && online) load(); }, [visible, online, load]);

  const mark = useCallback(() => {
    const latest = newest.current;
    if (!allowRead.current || !latest) return;
    const shown = latest.messages.filter(message => visibleItems.current.includes(message.id));
    const through = shown.sort((a, b) => botReadOrder(b) - botReadOrder(a))[0];
    if (!through || botReadOrder(through) <= Math.max(sequence.current, latest.readThrough)) return;
    const usedOrder = botReadOrder(through);
    sequence.current = usedOrder;
    void run('bot.markRead', { upToMessageId: through.id }).catch(() => {
      if (sequence.current === usedOrder) sequence.current = 0;
    });
  }, [run]);
  const viewability = useRef(({ viewableItems }: { viewableItems: Array<{ item: BotMessage }> }) => {
    visibleItems.current = viewableItems.flatMap(item => item.item?.id ? [item.item.id] : []);
    mark();
  });
  useEffect(() => { mark(); }, [state, visible, settings, menu, mark]);
  useEffect(() => {
    if (!visible || !anchor || jumped.current === anchor) return;
    const index = data.findIndex(message => message.id === anchor.id);
    if (index < 0) return;
    jumped.current = anchor;
    retryJump.current = index;
    clearTimeout(jumpTimer.current);
    jumpTimer.current = setTimeout(() => viewport.current?.scrollToIndex({ index, animated: false, viewPosition: 0.4 }), 80);
  }, [anchor, data, visible]);
  useEffect(() => () => clearTimeout(jumpTimer.current), []);

  const lastHead = useRef<string | undefined>(undefined);
  useEffect(() => {
    const head = data[0]?.id;
    if (head === lastHead.current) return;
    if (lastHead.current && !atLatest.current) setUnseen(true);
    lastHead.current = head;
  }, [data]);

  useEffect(() => {
    if (!visible) return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (settings) setSettings(false);
      else if (menu) setMenu(false);
      else { Keyboard.dismiss(); onClose(); }
      return true;
    });
    return () => handler.remove();
  }, [visible, settings, menu, onClose]);

  function call(key: string, request: () => Promise<RpcResult>, onResult?: (result: RpcResult) => void) {
    if (busy.current.has(key) || !online) return;
    busy.current.add(key);
    setPending(new Set(busy.current));
    setIssues(current => ({ ...current, [key]: '' }));
    void request().then(onResult).catch(error => setIssues(current => ({ ...current, [key]: reason(error) }))).finally(() => {
      busy.current.delete(key);
      setPending(new Set(busy.current));
    });
  }

  const latest = (animated = true) => {
    atLatest.current = true;
    setUnseen(false);
    retryJump.current = undefined;
    viewport.current?.scrollToOffset({ offset: 0, animated });
  };
  function send(text: string, preset?: BotPreset, messageId?: string) {
    const clean = text.trim();
    if (!clean) return;
    const key = messageId ?? 'input';
    const snapshot = !messageId && isBotSnapshotPreset(preset) ? companion.store.getState().snapshot : null;
    const params = { text: clean, preset, messageId };
    call(key, async () => {
      if (!snapshot) return run('bot.ask', params);
      const id = randomId(nativeRandom);
      setPreview(boundBotMessage({
        id, order: (state?.messages.at(-1)?.order ?? 0) + 1, createdAt: snapshot.capturedAt, role: 'assistant', status: 'done',
        card: preset === 'quotas' ? quotaCard(snapshot, undefined, nativeRandom) : configCard(snapshot),
        text: preset === 'config' ? `快照采集于 ${timeLabel(snapshot.capturedAt)}` : undefined,
      }));
      latest(false);
      try { return await run('bot.ask', params, id); }
      finally { setPreview(undefined); }
    }, () => {
      if (!preset && !messageId) setDraft(current => current.trim() === clean ? '' : current);
      if (!messageId && !snapshot) latest();
    });
  }
  function quick(messageId: string, action: BotQuickAction, window?: string) {
    if (action.kind === 'navigate') {
      Keyboard.dismiss();
      onNavigate(action.accountPin);
      return;
    }
    if (action.kind === 'prompt') {
      if (onAsk) onAsk(action.query, messageId);
      else send(action.query, undefined, messageId);
      return;
    }
    call(messageId, () => run('bot.runQuickAction', { messageId, actionId: action.id, window }), ({ botReceipt }) => {
      setChoice(botReceipt?.status === 'choose_window' ? { id: messageId, action, windows: botReceipt.windows } : undefined);
    });
  }

  return <Animated.View
    pointerEvents={visible ? 'auto' : 'none'} accessibilityElementsHidden={!visible}
    importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    style={[styles.overlay, { backgroundColor: p.bg, opacity: progress,
      transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }] }]}>
    <View style={[
      styles.headerBar,
      {
        backgroundColor: p.surface,
        borderBottomColor: p.border,
        paddingTop: insets.top + 2,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      },
      !isDark && styles.headerShadow,
    ]}>
      <View style={styles.headerInner}>
        <Pressable accessibilityRole="button" accessibilityLabel={alertsOnly ? '返回管家对话' : '返回业务页'} testID="bot-close" hitSlop={6}
          onPress={() => { Keyboard.dismiss(); onClose(); }}
          style={({ pressed }) => [styles.headBtn, { backgroundColor: p.soft, opacity: pressed ? 0.72 : 1 }]}>
          <View style={styles.backIcon}><Icon name="chevron-right" size={18} color={p.text} strokeWidth={2.05} /></View>
        </Pressable>
        <View style={styles.flex}><Label size={17} weight="bold" numberOfLines={1}>{alertsOnly ? '管家提醒' : 'Magpie 管家'}</Label></View>
        <Pressable accessibilityRole="button" accessibilityLabel="管家设置" testID="bot-open-settings" hitSlop={6}
          disabled={!state} onPress={() => { Keyboard.dismiss(); setSettings(true); }}
          style={({ pressed }) => [styles.headBtn, { backgroundColor: p.soft, opacity: !state ? 0.5 : pressed ? 0.72 : 1 }]}>
          <Icon name="sliders" size={18} color={state ? p.text : p.muted} strokeWidth={2.05} />
        </Pressable>
        {!alertsOnly && <Pressable accessibilityRole="button" accessibilityLabel="更多操作" testID="bot-more" hitSlop={6}
          disabled={!state} onPress={() => { Keyboard.dismiss(); setMenu(true); }}
          style={({ pressed }) => [styles.headBtn, { backgroundColor: p.soft, opacity: !state ? 0.5 : pressed ? 0.72 : 1 }]}>
          <Icon name="list" size={18} color={state ? p.text : p.muted} strokeWidth={2.05} />
        </Pressable>}
      </View>
    </View>
    <KeyboardAvoidingView style={[styles.main, { paddingLeft: insets.left, paddingRight: insets.right }]} behavior="padding" accessibilityViewIsModal={visible}>
      {!online ? <Label tone="warning" style={styles.status}>Mac 暂未连接</Label> : null}
      {upgradeHint ? <Label tone="muted" style={styles.status}>更新 Mac 上的移动端操控插件以使用会话搜索和附件。</Label> : null}
      {issues.load ? <View style={styles.status}>
        <Label tone="danger">{issues.load}</Label>
        <Button label="重新读取管家" variant="secondary" disabled={!online} onPress={load} />
      </View> : null}
      <View style={styles.list}>
        <FlatList ref={viewport} testID="bot-stream" inverted data={data} keyExtractor={message => message.id}
          keyboardShouldPersistTaps="handled" style={styles.list} contentContainerStyle={styles.messages}
          removeClippedSubviews={false}
          maintainVisibleContentPosition={preview ? undefined : { minIndexForVisible: 0, autoscrollToTopThreshold: 66 }}
          viewabilityConfig={{ viewAreaCoveragePercentThreshold: 30, minimumViewTime: 100 }}
          onViewableItemsChanged={viewability.current}
          onScroll={event => {
            atLatest.current = event.nativeEvent.contentOffset.y < 72;
            if (atLatest.current) setUnseen(false);
          }}
          scrollEventThrottle={64}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            if (retryJump.current !== index) return;
            retryJump.current = undefined;
            viewport.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index), animated: false });
            jumpTimer.current = setTimeout(() => viewport.current?.scrollToIndex({ index, animated: false, viewPosition: 0.4 }), 160);
          }}
          ListEmptyComponent={state ? <Label tone="muted" style={styles.empty}>当前没有需要处理的事项。</Label> :
            !issues.load ? <Label tone="muted" style={styles.empty}>正在读取管家…</Label> : undefined}
          renderItem={({ item }) => {
            const runId = item.role === 'system_alert' && item.card?.cardType === 'insight' && reportRunIdFromMessage(item.id);
            return <View>
              <BotMessageView message={item} canRun={online} pending={pending.has(item.id)}
                error={issues[item.id]} quick={(action, window) => quick(item.id, action, window)}
                choose={choice?.id === item.id ? choice : undefined} cancelChoice={() => setChoice(undefined)}
                confirm={(approvalId, decision) => call(item.id, () => run('bot.confirmAction', { approvalId, decision }))} />
              {runId && onOpenReport && <Button label="查看本轮报告" variant="secondary" testID="bot-open-inspection-report"
                onPress={() => onOpenReport(runId)} />}
            </View>;
          }}
        />
        <Animated.View
          pointerEvents={unseen ? 'auto' : 'none'}
          style={[
            styles.newMessages,
            {
              opacity: unseenProgress,
              transform: [{ translateY: unseenProgress.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }],
            },
          ]}
        >
          <Chip label="回到最新消息" icon="chevron-down" testID="bot-latest" onPress={() => latest()} />
        </Animated.View>
      </View>
      {!alertsOnly ? <View style={[styles.composer, { backgroundColor: p.surface, borderColor: p.border, paddingBottom: Math.max(insets.bottom, 10) }]}>
        <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quick}>
          {presets.map(preset => <Chip key={preset.id} label={preset.label} icon={preset.icon} testID={`bot-preset-${preset.id}`}
            disabled={!online || !state || pending.has('input')} onPress={() => send(preset.label, preset.id)} />)}
        </ScrollView>
        {state?.config.primaryModel ? <View style={styles.inputRow}>
          <TextInput style={[styles.input, { backgroundColor: p.soft, borderColor: p.border, color: p.text }]} accessibilityLabel="向管家提问"
            placeholder="向管家提问" placeholderTextColor={p.muted} testID="bot-input" multiline value={draft} onChangeText={setDraft} maxLength={1600} />
          <Button label="发送" icon="arrow-right" testID="bot-send" disabled={!online || !draft.trim() || pending.has('input')} onPress={() => send(draft)} />
        </View> : state ? <Button label="选择模型" icon="brain" variant="secondary" testID="bot-pick-model" onPress={() => setSettings(true)} /> : null}
        {issues.input ? <Label tone="danger">{issues.input}</Label> : null}
      </View> : <View style={{ height: insets.bottom }} />}
    </KeyboardAvoidingView>
    {visible && state && settings ? <BotSettingsSheet state={state} run={run} online={online} onClose={() => setSettings(false)} /> : null}
    {visible && menu ? <Sheet title="更多操作" onClose={() => setMenu(false)}>
      <Button label="清空对话" variant="secondary" testID="bot-clear" disabled={!online || pending.has('clear')}
        onPress={() => call('clear', () => run('bot.clear', {}), () => setMenu(false))} />
      {issues.clear ? <Label tone="danger">{issues.clear}</Label> : null}
    </Sheet> : null}
  </Animated.View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  topPill: { minHeight: tap, minWidth: tap, justifyContent: 'center' },
  pill: { paddingLeft: 5, paddingRight: 10, paddingVertical: 4, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 6, alignItems: 'center' },
  count: { minWidth: 18, paddingHorizontal: 4, borderRadius: 10, alignItems: 'center' },
  banner: { marginHorizontal: 16, marginBottom: 5, borderRadius: 12, flexDirection: 'row', alignItems: 'center' },
  bannerBody: { flex: 1, minHeight: tap, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  overlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 20 },
  main: { flex: 1, width: '100%', maxWidth: 650, alignSelf: 'center' },
  headerBar: { borderBottomWidth: StyleSheet.hairlineWidth },
  headerShadow: Platform.select({
    ios: { shadowColor: '#121B2D', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 6 },
    android: { elevation: 2 },
    default: {},
  }),
  headerInner: { width: '100%', maxWidth: 650, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 8, minHeight: 54 },
  headBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  iconButton: { minWidth: tap, minHeight: tap, alignItems: 'center', justifyContent: 'center' },
  backIcon: { transform: [{ rotate: '180deg' }] },
  status: { paddingHorizontal: 16, paddingVertical: 6, gap: 4 },
  list: { flex: 1 },
  messages: { gap: 9, paddingHorizontal: 14, paddingVertical: 12 },
  empty: { padding: 20, textAlign: 'center' },
  newMessages: { position: 'absolute', left: 0, right: 0, bottom: 10, alignItems: 'center' },
  composer: { gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 7, borderTopWidth: StyleSheet.hairlineWidth },
  quick: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  input: { flex: 1, minHeight: tap, maxHeight: 104, borderWidth: 1, borderRadius: 11, fontSize: 16, paddingHorizontal: 11, paddingVertical: 10 },
});
