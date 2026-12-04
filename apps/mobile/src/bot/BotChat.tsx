import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { setStringAsync } from 'expo-clipboard';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { beijingTime, BOT_CHAT_PAGE_SIZE, boundBotMessage, configCard, isBotSnapshotPreset, quotaCard, randomId } from '@magpie-mobile/protocol';
import type { BotChatItem, BotChatRequest, BotChatSummary, BotPreset, BotQuickAction, BotWindow } from '@magpie-mobile/protocol';
import { CompanionRpcError } from '../companion';
import type { Companion } from '../companion';
import { Icon } from '../icons';
import type { IconName } from '../icons';
import { useSlideProgress } from '../motion';
import { nativeRandom } from '../nativeRandom';
import { Button, Card, Chip, Field, Label, Sheet, usePalette } from '../ui';
import { BotMessageView } from './BotCards';
import { BotSettingsSheet } from './BotSettingsSheet';
import { BotSheet } from './BotSheet';

type Props = { companion: Companion; visible: boolean; anchor?: { id: string; order: number }; onClose(): void; onNavigate(accountPin: string): void };
type Edit = { chat: BotChatSummary; kind: 'rename' | 'delete' };
const presets: Array<{ id: BotPreset; label: string }> = [
  { id: 'health', label: '体检建议' }, { id: 'quotas', label: '查全号额度' },
  { id: 'speed', label: '测速排行' }, { id: 'config', label: '查配置' },
];
const examples = ['今天用了多少钱，缓存命中多少？', '哪些账号还需要签到？', '哪个备用号还能接当前模型？', '刚才为什么慢？', '当前主副模型和路由怎么配的？'];
const stepLabel = { planned: '待处理', running: '进行中', waiting: '待确认', done: '已完成', failed: '未完成', stopped: '已停止' };
const problem = (error: unknown) => error instanceof Error ? error.message : '这次没有完成，请再试一次。';
const tap = Platform.OS === 'android' ? 48 : 44;
const AnimatedSafeArea = Animated.createAnimatedComponent(SafeAreaView);

export function BotSurface({ companion, visible, anchor, onClose, onNavigate }: Props) {
  const p = usePalette();
  const progress = useSlideProgress(visible);
  const online = useStore(companion.store, state => state.status === 'online');
  const bot = useStore(companion.store, state => state.bot);
  const event = useStore(companion.store, state => state.botChatEvent);
  const run = companion.run;
  const [support, setSupport] = useState<'ready' | 'legacy' | 'loading'>('loading');
  const [alerts, setAlerts] = useState(Boolean(anchor));
  const [drawer, setDrawer] = useState(false);
  const [settings, setSettings] = useState(false);
  const [history, setHistory] = useState<BotChatSummary[]>([]);
  const [chatId, setChatId] = useState<string>();
  const active = useRef<string | undefined>(undefined);
  const [items, setItems] = useState<BotChatItem[]>([]);
  const [preview, setPreview] = useState<BotChatItem>();
  const [stream, setStream] = useState<{ id: string; text: string }>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<Edit>();
  const [title, setTitle] = useState('');
  const [issue, setIssue] = useState('');
  const [sending, setSending] = useState(false);
  const [before, setBefore] = useState<number>();
  const [editing, setEditing] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [copied, setCopied] = useState<string>();
  const [choice, setChoice] = useState<{ id: string; action: BotQuickAction; windows: BotWindow[] }>();
  const [rowBusy, setRowBusy] = useState<string>();
  const rowLock = useRef<string | undefined>(undefined);
  const viewport = useRef<FlatList<BotChatItem>>(null);
  const atLatest = useRef(true);
  const selected = useRef(false);
  const sendingLock = useRef(false);
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const paging = useRef(false);
  const revision = useRef(-1);
  const offsets = useRef(new Map<string, number>());
  const restore = useRef<number | undefined>(undefined);
  const setup = useRef(0);
  const draftKey = chatId ?? 'new';
  const draft = drafts[draftKey] ?? '';
  const activeRun = items.find(item => item.run?.state === 'running' || item.run?.state === 'waiting');
  const lastAnswer = items.filter(item => item.message.role === 'assistant').at(-1)?.message.id;
  const data = useMemo(() => {
    const rows = [...items].reverse();
    if (preview && !rows.some(item => item.message.id === preview.message.id)) rows.unshift(preview);
    return rows;
  }, [items, preview]);

  const rpc = useCallback(async (params: BotChatRequest, id?: string) => {
    const result = await run('bot.chat', params, id);
    if (!result.botChat) throw new Error('Mac 没有返回对话记录，请检查插件版本。');
    return result.botChat;
  }, [run]);

  const loadHistory = useCallback(async () => {
    const result = await rpc({ kind: 'list' });
    if (result.kind !== 'list') throw new Error('Mac 没有返回对话列表。');
    setHistory(result.chats);
    return result.chats;
  }, [rpc]);

  const load = useCallback(async (id: string, older?: number) => {
    const result = await rpc({ kind: 'open', chatId: id, before: older });
    if (active.current !== id || result.kind !== 'open' || (older === undefined && result.revision < revision.current)) return;
    if (older === undefined) revision.current = result.revision;
    setItems(current => {
      if (older !== undefined) {
        const present = new Set(current.map(item => item.message.id));
        return [...result.items.filter(item => !present.has(item.message.id)), ...current];
      }
      const present = new Set(result.items.flatMap(item => [item.message.id, ...(item.versions ?? [])]));
      const earliest = result.items[0]?.message.order ?? 0;
      const prefix = current.filter(item => item.message.order < earliest && !present.has(item.message.id));
      return [...prefix, ...result.items];
    });
    if (older !== undefined || result.items.length < BOT_CHAT_PAGE_SIZE || revision.current === result.revision) {
      setBefore(previous => older === undefined && previous !== undefined ? Math.min(previous, result.before ?? previous) : result.before);
    }
  }, [rpc]);

  const open = useCallback((id?: string) => {
    if (active.current === id) {
      if (id) void load(id).catch(error => setIssue(problem(error)));
      return;
    }
    active.current = id;
    revision.current = -1;
    setChatId(id);
    setItems([]);
    setBefore(undefined);
    setPreview(undefined);
    setStream(undefined);
    setChoice(undefined);
    setIssue('');
    setUnseen(false);
    restore.current = id ? offsets.current.get(id) ?? 0 : 0;
    atLatest.current = !restore.current;
    if (id) void load(id).catch(error => { if (active.current === id) setIssue(problem(error)); });
  }, [load]);

  useEffect(() => { if (anchor) setAlerts(true); }, [anchor]);
  useEffect(() => {
    if (!visible || !online) return;
    const generation = ++setup.current;
    void run('bot.getState', {}).catch(() => {});
    void loadHistory().then(chats => {
      if (generation !== setup.current) return;
      setSupport('ready');
      if (!selected.current) { selected.current = true; open(chats[0]?.id); }
      else if (active.current && chats.some(chat => chat.id === active.current)) open(active.current);
      else if (active.current) open();
    }).catch(error => {
      if (generation !== setup.current) return;
      if (error instanceof CompanionRpcError && error.code === 'BAD_REQUEST') setSupport('legacy');
      else setIssue(problem(error));
    });
    return () => { setup.current++; };
  }, [visible, online, loadHistory, open, run]);

  useEffect(() => {
    if (!event || !online || event.chatId !== active.current) return;
    if (event.kind === 'text') {
      setStream({ id: event.messageId, text: event.text });
      if (!atLatest.current) setUnseen(true);
    } else {
      if (!atLatest.current) setUnseen(true);
      const timer = setTimeout(() => void load(event.chatId).catch(error => {
        if (active.current === event.chatId) setIssue(problem(error));
      }), 60);
      return () => clearTimeout(timer);
    }
  }, [event, online, load]);

  useEffect(() => {
    if (!visible || support === 'legacy' || alerts) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      Keyboard.dismiss();
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [visible, support, alerts, onClose]);

  const latest = () => {
    atLatest.current = true;
    setUnseen(false);
    viewport.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const submit = async (text: string, preset?: BotPreset, sourceId?: string) => {
    const clean = text.trim();
    if (!clean || !online || support !== 'ready' || sendingLock.current || (activeRun && !preset)) return;
    sendingLock.current = true;
    setSending(true);
    setIssue('');
    Keyboard.dismiss();
    const from = active.current;
    const key = JSON.stringify([from, clean, preset, sourceId]);
    const id = attempt.current?.key === key ? attempt.current.id : randomId(nativeRandom);
    attempt.current = { key, id };
    const snapshot = companion.store.getState().snapshot;
    if (snapshot && isBotSnapshotPreset(preset)) {
      setPreview({ message: boundBotMessage({ id, order: (items.at(-1)?.message.order ?? 0) + 1, role: 'assistant', status: 'done',
        createdAt: snapshot.capturedAt, card: preset === 'quotas' ? quotaCard(snapshot, undefined, nativeRandom) : configCard(snapshot) }) });
    }
    if (sourceId) setAlerts(false);
    latest();
    try {
      const result = await rpc({ kind: 'send', chatId: from, text: clean, preset, sourceId }, id);
      if (result.kind !== 'sent') throw new Error('Mac 没有确认这条提问。');
      attempt.current = undefined;
      if (!preset && !sourceId) setDrafts(current => current[draftKey]?.trim() === clean ? { ...current, [draftKey]: '' } : current);
      if (active.current === from) open(result.chatId);
      void loadHistory().catch(() => {});
    } catch (error) { setIssue(problem(error)); }
    finally { sendingLock.current = false; setSending(false); setPreview(undefined); }
  };

  const operation = async (params: BotChatRequest) => {
    setIssue('');
    try {
      await rpc(params);
      if ('chatId' in params && params.chatId && active.current === params.chatId) await load(params.chatId);
    } catch (error) { setIssue(problem(error)); }
  };

  const applyEdit = async () => {
    if (!edit || !online || editing) return;
    setEditing(true);
    setIssue('');
    try {
      await rpc(edit.kind === 'rename' ? { kind: 'rename', chatId: edit.chat.id, title } : { kind: 'delete', chatId: edit.chat.id });
      if (edit.kind === 'delete' && active.current === edit.chat.id) open();
      setEdit(undefined);
      await loadHistory();
    } catch (error) { setIssue(problem(error)); }
    finally { setEditing(false); }
  };

  const runRow = async (id: string, action: () => ReturnType<typeof run>) => {
    if (rowLock.current || !online) return;
    rowLock.current = id;
    setRowBusy(id);
    setIssue('');
    try { return await action(); }
    catch (error) { setIssue(problem(error)); }
    finally { rowLock.current = undefined; setRowBusy(undefined); }
  };

  const quick = async (id: string, action: BotQuickAction, window?: string) => {
    if (action.kind === 'navigate') { Keyboard.dismiss(); onNavigate(action.accountPin); return; }
    if (action.kind === 'prompt') { void submit(action.query, undefined, id); return; }
    const result = await runRow(id, () => run('bot.runQuickAction', { messageId: id, actionId: action.id, window }));
    setChoice(result?.botReceipt?.status === 'choose_window' ? { id, action, windows: result.botReceipt.windows } : undefined);
  };

  if (support === 'legacy') return <BotSheet {...{ companion, visible, anchor, onClose, onNavigate }} />;
  const inChat = visible && !alerts;
  const name = history.find(chat => chat.id === chatId)?.title ?? '管家';
  return <>
    <AnimatedSafeArea edges={['top', 'left', 'right', 'bottom']} pointerEvents={inChat ? 'auto' : 'none'}
      accessibilityElementsHidden={!inChat} importantForAccessibility={inChat ? 'auto' : 'no-hide-descendants'}
      style={[styles.overlay, { backgroundColor: p.bg, opacity: progress, zIndex: inChat ? 21 : 19 }]}>
      <KeyboardAvoidingView style={styles.main} behavior="padding" accessibilityViewIsModal={inChat}>
        <View style={[styles.head, { backgroundColor: p.surface, borderColor: p.border }]}>
          <ChatIcon icon="chevron-right" label="返回业务页" testID="bot-close" reverse onPress={() => { Keyboard.dismiss(); onClose(); }} />
          <ChatIcon icon="list" label="对话历史" testID="bot-history" onPress={() => {
            Keyboard.dismiss(); setDrawer(true); if (online) void loadHistory().catch(error => setIssue(problem(error)));
          }} />
          <Label style={styles.flex} weight="bold" size={17} numberOfLines={1}>{name}</Label>
          <ChatIcon icon="sliders" label="管家设置" testID="bot-open-settings" disabled={!bot} onPress={() => { Keyboard.dismiss(); setSettings(true); }} />
          <ChatIcon icon="plus" label="新建对话" testID="bot-new-chat" onPress={() => { Keyboard.dismiss(); selected.current = true; open(); }} />
        </View>
        {!online && <Label tone="warning" style={styles.notice}>Mac 暂未连接，已打开的消息仍可查看。</Label>}
        <View style={styles.flex}>
          {data.length ? <FlatList ref={viewport} testID="bot-stream" inverted data={data} keyExtractor={item => item.message.id}
            style={styles.flex} contentContainerStyle={styles.messages} keyboardShouldPersistTaps="handled" removeClippedSubviews={false}
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 52 }}
            onContentSizeChange={() => {
              if (restore.current !== undefined) {
                viewport.current?.scrollToOffset({ offset: restore.current, animated: false });
                restore.current = undefined;
              } else if (atLatest.current) viewport.current?.scrollToOffset({ offset: 0, animated: false });
            }}
            onScroll={e => {
              const y = Math.max(0, e.nativeEvent.contentOffset.y);
              if (chatId) offsets.current.set(chatId, y);
              atLatest.current = y < 52;
              if (atLatest.current) setUnseen(false);
            }} scrollEventThrottle={48}
            onEndReachedThreshold={0.2} onEndReached={() => {
              if (chatId && before !== undefined && online && !paging.current) {
                paging.current = true;
                void load(chatId, before).catch(error => setIssue(problem(error))).finally(() => { paging.current = false; });
              }
            }}
            renderItem={({ item }) => {
              const id = item.message.id;
              const reading = item.run?.state === 'running' && stream?.id === id ? { ...item.message, text: stream.text } : item.message;
              const complete = item.run?.state !== 'running' && item.run?.state !== 'waiting';
              const versions = item.versions ?? [];
              const version = versions.indexOf(id);
              return <View style={styles.reply}>
                <BotMessageView message={reading} canRun={online} pending={rowBusy === id}
                  quick={(action, window) => void quick(id, action, window)} choose={choice?.id === id ? choice : undefined}
                  cancelChoice={() => setChoice(undefined)} confirm={(approvalId, decision) => void runRow(id, () => run('bot.confirmAction', { approvalId, decision }))} />
                {item.run && item.run.steps.length > 0 && <Steps run={item.run} />}
                {reading.role === 'assistant' && complete && <View style={[styles.actions, styles.wrap]}>
                  {reading.text && <Chip label={copied === id ? '已复制' : '复制'} testID="bot-copy" onPress={() => {
                    void setStringAsync(reading.text!).then(() => setCopied(id), () => setIssue('没有复制成功，请重试。'));
                  }} />}
                  {chatId && item.run?.canRegenerate && id === lastAnswer && <Chip label="重新生成" icon="refresh" testID="bot-regenerate"
                    disabled={!online || !!activeRun} onPress={() => void operation({ kind: 'regenerate', chatId, messageId: id })} />}
                  {chatId && id === lastAnswer && versions.length > 1 && <>
                    <Chip label="上一版" disabled={!online || version < 1 || !!activeRun} testID="bot-previous-version"
                      onPress={() => void operation({ kind: 'version', chatId, messageId: id, versionId: versions[version - 1]! })} />
                    <Label tone="muted" size={12}>{version + 1} / {versions.length}</Label>
                    <Chip label="下一版" disabled={!online || version >= versions.length - 1 || !!activeRun} testID="bot-next-version"
                      onPress={() => void operation({ kind: 'version', chatId, messageId: id, versionId: versions[version + 1]! })} />
                  </>}
                </View>}
                {id === lastAnswer && item.run?.state === 'done' && item.run.canRegenerate && <View style={styles.actions}>
                  <Chip label={reading.context ? '它几点重置？' : '接下来先检查什么？'} disabled={!online || sending}
                    onPress={() => void submit(reading.context ? '它几点重置？' : '接下来先检查什么？', undefined, id)} />
                </View>}
              </View>;
            }} /> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.welcome}>
            <Icon name="sparkles" size={30} color={p.primary} />
            <Label size={22} weight="bold">想查什么？</Label>
            {examples.map(example => <Chip key={example} label={example} disabled={!online || support !== 'ready' || !bot?.config.primaryModel}
              onPress={() => void submit(example)} />)}
          </ScrollView>}
          {unseen && <View style={styles.latest}><Chip label="回到最新消息" icon="chevron-down" testID="bot-latest" onPress={latest} /></View>}
        </View>
        <View style={[styles.composer, { borderColor: p.border, backgroundColor: p.surface }]}>
          {issue && <View accessibilityLiveRegion="polite"><Label tone="danger">{issue}</Label></View>}
          {activeRun?.run?.state === 'waiting' && <Label tone="warning">等待你确认卡片上的操作</Label>}
          <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.actions}>
            {presets.map(preset => <Chip key={preset.id} label={preset.label} testID={`bot-preset-${preset.id}`}
              disabled={!online || support !== 'ready' || sending} onPress={() => void submit(preset.label, preset.id)} />)}
          </ScrollView>
          {bot?.config.primaryModel ? <View style={styles.inputRow}>
            <TextInput accessibilityLabel="向管家提问" testID="bot-input" multiline value={draft} onChangeText={value => setDrafts(current => ({ ...current, [draftKey]: value }))}
              placeholder="向管家提问" placeholderTextColor={p.muted} maxLength={1600}
              style={[styles.input, { color: p.text, borderColor: p.border, backgroundColor: p.soft }]} />
            {chatId && activeRun ? <Button label="停止" variant="secondary" testID="bot-stop" disabled={!online}
              onPress={() => void operation({ kind: 'stop', chatId, messageId: activeRun.message.id })} />
              : <Button label="发送" icon="arrow-right" testID="bot-send" disabled={!online || support !== 'ready' || sending || !draft.trim()} onPress={() => void submit(draft)} />}
          </View> : bot ? <Button label="选择模型" icon="brain" variant="secondary" testID="bot-pick-model" onPress={() => setSettings(true)} /> : null}
        </View>
      </KeyboardAvoidingView>
    </AnimatedSafeArea>
    <BotSheet companion={companion} visible={visible && alerts} anchor={anchor} onClose={() => setAlerts(false)} onNavigate={onNavigate}
      alertsOnly onAsk={(text, id) => void submit(text, undefined, id)} />
    {inChat && drawer && <Modal transparent onRequestClose={() => setDrawer(false)}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="关闭对话历史" onPress={() => setDrawer(false)} />
        <SafeAreaView style={[styles.drawer, { backgroundColor: p.surface }]} accessibilityViewIsModal>
          <View style={styles.head}><Label size={18} weight="bold" style={styles.flex}>对话历史</Label>
            <ChatIcon icon="plus" label="新建对话" onPress={() => { selected.current = true; open(); setDrawer(false); }} /></View>
          <ScrollView contentContainerStyle={styles.history}>
            <Button label="管家提醒" icon="alert" variant="secondary" testID="bot-open-alerts" onPress={() => { setDrawer(false); setAlerts(true); }} />
            {history.map(chat => <Card key={chat.id} style={chat.id === chatId ? { borderColor: p.primary } : undefined}>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: chat.id === chatId }} testID={`bot-chat-${chat.id}`}
                onPress={() => { selected.current = true; open(chat.id); setDrawer(false); }}>
                <Label weight="medium" numberOfLines={2}>{chat.title}</Label>
                <Label tone="muted" size={12}>{beijingTime(Date.parse(chat.updatedAt)).slice(0, 10)}</Label>
              </Pressable>
              <View style={styles.actions}>
                <Chip label="改名" icon="pen" disabled={!online} onPress={() => { setDrawer(false); setTitle(chat.title); setEdit({ kind: 'rename', chat }); }} />
                <Chip label="删除" icon="trash" disabled={!online} onPress={() => { setDrawer(false); setEdit({ kind: 'delete', chat }); }} />
              </View>
            </Card>)}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>}
    {inChat && settings && bot && <BotSettingsSheet state={bot} run={run} online={online} onClose={() => setSettings(false)} />}
    {inChat && edit && <Sheet title={edit.kind === 'rename' ? '修改对话名称' : '删除对话？'} onClose={() => { if (!editing) setEdit(undefined); }}>
      {edit.kind === 'rename' ? <Field label="对话名称" value={title} onChangeText={setTitle} /> : <Label tone="muted">删除「{edit.chat.title}」的问答记录。</Label>}
      {issue && <Label tone="danger">{issue}</Label>}
      <Button label={edit.kind === 'rename' ? '保存' : '确认删除'} variant={edit.kind === 'rename' ? 'primary' : 'danger'}
        disabled={editing || !online || edit.kind === 'rename' && (!title.trim() || title.trim().length > 80)} onPress={() => void applyEdit()} />
    </Sheet>}
  </>;
}

function ChatIcon({ icon, label, onPress, testID, disabled, reverse }: {
  icon: IconName; label: string; onPress(): void; testID?: string; disabled?: boolean; reverse?: boolean;
}) {
  const p = usePalette();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} testID={testID} onPress={onPress}
    style={({ pressed }) => [styles.icon, { opacity: pressed ? 0.65 : 1 }]}>
    <View style={reverse && styles.reverse}><Icon name={icon} size={20} color={disabled ? p.muted : p.primary} /></View>
  </Pressable>;
}

function Steps({ run }: { run: NonNullable<BotChatItem['run']> }) {
  const [open, setOpen] = useState(false);
  return <View style={styles.steps}>
    <Chip label={`执行步骤 · ${run.steps.filter(step => step.state === 'done').length}/${run.steps.length}`}
      icon="chevron-down" testID="bot-task-steps" onPress={() => setOpen(current => !current)} />
    {open && run.steps.map((step, index) => <View key={`${index}:${step.label}`} style={styles.step}>
      <Label size={13} style={styles.flex}>{step.label}{step.detail ? ` · ${step.detail}` : ''}</Label>
      <Label size={12} tone={step.state === 'failed' ? 'danger' : 'muted'}>{stepLabel[step.state]}</Label>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }, main: { flex: 1, width: '100%', maxWidth: 650, alignSelf: 'center' },
  flex: { flex: 1, minWidth: 0 }, head: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 7,
    borderBottomWidth: StyleSheet.hairlineWidth }, icon: { width: tap, height: tap, alignItems: 'center', justifyContent: 'center' },
  reverse: { transform: [{ rotate: '180deg' }] }, notice: { paddingHorizontal: 14, paddingVertical: 6 },
  welcome: { padding: 24, alignItems: 'flex-start', gap: 12 }, messages: { padding: 12, gap: 10 }, reply: { gap: 4 },
  composer: { paddingHorizontal: 12, paddingVertical: 8, gap: 6, borderTopWidth: StyleSheet.hairlineWidth },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 6 }, wrap: { flexWrap: 'wrap' }, steps: { gap: 4, paddingHorizontal: 5 },
  step: { gap: 7, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  input: { flex: 1, minHeight: tap, maxHeight: 130, borderWidth: 1, borderRadius: 15, fontSize: 16, paddingHorizontal: 12, paddingVertical: 10 },
  latest: { position: 'absolute', bottom: 6, alignSelf: 'center' },
  backdrop: { flex: 1, backgroundColor: '#0D192866' }, drawer: { flex: 1, width: '84%', maxWidth: 350 },
  history: { gap: 8, padding: 12 },
});
