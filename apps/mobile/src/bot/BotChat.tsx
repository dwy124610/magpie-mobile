import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, FlatList, Keyboard, KeyboardAvoidingView, PanResponder, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { setStringAsync } from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { beijingTime, BOT_CHAT_PAGE_SIZE, botFollowUpText, boundBotMessage, configCard, isBotSnapshotPreset, quotaCard, randomId } from '@magpie-mobile/protocol';
import type { BotAttachmentRequest, BotChatItem, BotChatRequest, BotChatResult, BotChatSummary, BotPreset, BotQuickAction, BotWindow } from '@magpie-mobile/protocol';
import { CompanionRpcError } from '../companion';
import type { Companion } from '../companion';
import { Icon } from '../icons';
import type { IconName } from '../icons';
import { AnimatedChevron, CardEntrance, EASE_IN_OUT, EASE_OUT_EXPO, PulseDot, StaggeredItem, usePressScale, useReduceMotion, useSlideProgress } from '../motion';
import { nativeRandom } from '../nativeRandom';
import { BadgePill, Button, Chip, Field, Label, Sheet, usePalette } from '../ui';
import { BotAvatar } from './BotAvatar';
import { BotMessageView, isBotPlaceholderText } from './BotCards';
import { BotSettingsSheet } from './BotSettingsSheet';
import { ModelTraceSheet } from './ModelTraceSheet';
import { BotSheet } from './BotSheet';
import { ThinkingBlock } from './ThinkingBlock';
import { BotAttachmentSheet, pickBotAttachments, releaseBotDraft, uploadBotDraft } from './BotAttachmentSheet';
import type { DraftAttachment, SelectedAttachment } from './BotAttachmentSheet';

type Props = { companion: Companion; visible: boolean; anchor?: { id: string; order: number }; fingerprintRun?: string; onFingerprintOpened?(): void; onClose(): void; onNavigate(accountPin: string): void };
type Edit = { chat: BotChatSummary; kind: 'rename' | 'delete' };
type StreamSlice = { id: string; text?: string; thinking?: string; thinkingMs?: number };
type SearchResult = Extract<BotChatResult, { kind: 'search' }>;

const presets: Array<{ id: BotPreset; label: string; icon: IconName }> = [
  { id: 'health', label: '体检建议', icon: 'activity' },
  { id: 'quotas', label: '查全号额度', icon: 'coins' },
  { id: 'speed', label: '测速排行', icon: 'zap' },
  { id: 'config', label: '查配置', icon: 'sliders' },
];

const examples: Array<{ text: string; icon: IconName }> = [
  { text: '今天用了多少钱，缓存命中多少？', icon: 'coins' },
  { text: '哪些账号还需要签到？', icon: 'calendar' },
  { text: '哪个备用号还能接当前模型？', icon: 'layers' },
  { text: '刚才为什么慢？', icon: 'activity' },
  { text: '当前主副模型和路由怎么配的？', icon: 'sliders' },
];

const problem = (error: unknown) => error instanceof Error ? error.message : '这次没有完成，请再试一次。';
const tap = Platform.OS === 'android' ? 48 : 44;
const EMPTY_ITEMS: BotChatItem[] = [];

export function BotSurface({ companion, visible, anchor, fingerprintRun, onFingerprintOpened, onClose, onNavigate }: Props) {
  const [fingerprints, setFingerprints] = useState<{ runId?: string }>();
  useEffect(() => {
    if (visible && fingerprintRun) { setFingerprints({ runId: fingerprintRun }); onFingerprintOpened?.(); }
  }, [fingerprintRun, onFingerprintOpened, visible]);
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isDark = p.bg === '#0D1523';
  const reduced = useReduceMotion();
  const progress = useSlideProgress(visible);
  const online = useStore(companion.store, state => state.status === 'online');
  const bot = useStore(companion.store, state => state.bot);
  const macId = useStore(companion.store, state => state.activeMacId);
  const run = companion.run;

  const [support, setSupport] = useState<'ready' | 'legacy' | 'loading'>('loading');
  const [extensions, setExtensions] = useState<'checking' | 'ready' | 'legacy' | 'error'>('checking');
  const richChat = useRef(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchResult>();
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchIssue, setSearchIssue] = useState('');
  const searchGeneration = useRef(0);
  const [alerts, setAlerts] = useState(Boolean(anchor));
  const [drawer, setDrawer] = useState(false);
  const [drawerPresent, setDrawerPresent] = useState(false);
  const [settings, setSettings] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [history, setHistory] = useState<BotChatSummary[]>([]);
  const [chatId, setChatId] = useState<string>();
  const active = useRef<string | undefined>(undefined);

  const drawerWidth = Math.min(Math.round(windowWidth * 0.82), 340);
  const drawerProgress = useRef(new Animated.Value(0)).current;
  const drawerAnim = useRef<Animated.CompositeAnimation | undefined>(undefined);
  const drawerOpenRef = useRef(false);
  const drawerWidthRef = useRef(drawerWidth);
  drawerWidthRef.current = drawerWidth;

  // Per-chat caches (Chatbox architecture): switching sessions never blocks or drops background streams.
  const [itemsByChat, setItemsByChat] = useState<Record<string, BotChatItem[]>>({});
  const [beforeByChat, setBeforeByChat] = useState<Record<string, number | undefined>>({});
  const [streamsByChat, setStreamsByChat] = useState<Record<string, StreamSlice>>({});
  const [streamingChats, setStreamingChats] = useState<ReadonlySet<string>>(() => new Set());
  const [preview, setPreview] = useState<{ chatId?: string; item: BotChatItem }>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftFiles, setDraftFiles] = useState<Record<string, DraftAttachment[]>>({});
  const draftsRef = useRef(draftFiles);
  draftsRef.current = draftFiles;
  const [attachmentStatus, setAttachmentStatus] = useState('');
  const [selectedFile, setSelectedFile] = useState<SelectedAttachment>();
  const [located, setLocated] = useState<{ chatId: string; messageId: string }>();
  const locatedRef = useRef<{ chatId: string; messageId: string } | undefined>(undefined);
  const targetPending = useRef(false);
  const scrollRetries = useRef(0);
  const anchorGeneration = useRef(0);
  const picking = useRef(false);
  const mounted = useRef(true);
  const [edit, setEdit] = useState<Edit>();
  const [title, setTitle] = useState('');
  const [issue, setIssue] = useState('');
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const unseenProgress = useSlideProgress(unseen);
  const [copied, setCopied] = useState<string>();
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [choice, setChoice] = useState<{ id: string; action: BotQuickAction; windows: BotWindow[] }>();
  const [rowBusy, setRowBusy] = useState<string>();

  const rowLock = useRef<string | undefined>(undefined);
  const viewport = useRef<FlatList<BotChatItem>>(null);
  const atLatest = useRef(true);
  const selected = useRef(false);
  const sendingLock = useRef(false);
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const paging = useRef(false);
  const revisions = useRef(new Map<string, number>());
  const loadTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const offsets = useRef(new Map<string, number>());
  const restore = useRef<number | undefined>(undefined);
  const setup = useRef(0);

  const items = chatId ? (itemsByChat[chatId] ?? EMPTY_ITEMS) : EMPTY_ITEMS;
  const before = chatId ? beforeByChat[chatId] : undefined;
  const stream = chatId ? streamsByChat[chatId] : undefined;
  const draftKey = chatId ?? 'new';
  const draft = drafts[draftKey] ?? '';
  const files = draftFiles[draftKey] ?? [];
  const readingHit = Boolean(located && located.chatId === chatId);
  const activeRun = items.find(item => item.run?.state === 'running' || item.run?.state === 'waiting');
  const runningRun = items.find(item => item.run?.state === 'running');
  const lastAnswer = items.filter(item => item.message.role === 'assistant').at(-1)?.message.id;

  const data = useMemo(() => {
    const rows = [...items].reverse();
    if (preview && preview.chatId === chatId && !rows.some(item => item.message.id === preview.item.message.id)) {
      rows.unshift(preview.item);
    }
    return rows;
  }, [items, preview, chatId]);

  const revealTarget = useCallback(() => {
    const target = locatedRef.current;
    if (!targetPending.current || !target || target.chatId !== chatId) return;
    const index = data.findIndex(item => item.message.id === target.messageId);
    if (index >= 0 && viewport.current) {
      targetPending.current = false;
      viewport.current.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
    }
  }, [chatId, data]);

  useEffect(() => {
    if (!targetPending.current) return;
    const frame = requestAnimationFrame(revealTarget);
    return () => cancelAnimationFrame(frame);
  }, [revealTarget]);

  const rpc = useCallback(async (params: BotChatRequest, id?: string) => {
    if (companion.store.getState().activeMacId !== macId) throw new Error('已切换 Mac，请重新打开管家。');
    const result = await run('bot.chat', params, id);
    if (!result.botChat) throw new Error('Mac 没有返回对话记录，请检查插件版本。');
    return result.botChat;
  }, [run, companion, macId]);

  const attachmentCall = useCallback(async (params: BotAttachmentRequest) => {
    if (companion.store.getState().activeMacId !== macId) throw new Error('已切换 Mac，请重新选择附件。');
    const result = await run('bot.attachment', params);
    if (!result.botAttachment) throw new Error('Mac 没有返回附件数据。');
    return result.botAttachment;
  }, [run, companion, macId]);

  const loadHistory = useCallback(async () => {
    const result = await rpc({ kind: 'list' });
    if (result.kind !== 'list') throw new Error('Mac 没有返回对话列表。');
    setHistory(result.chats);
    return result.chats;
  }, [rpc]);

  const load = useCallback(async (id: string, older?: number, replace = false) => {
    const generation = anchorGeneration.current;
    const focused = locatedRef.current;
    const target = older === undefined && focused?.chatId === id ? focused.messageId : undefined;
    const result = await rpc({ kind: 'open', chatId: id, before: older,
      ...(richChat.current ? { includeAttachments: true, anchorMessageId: target } : {}) });
    if (generation !== anchorGeneration.current && (target || locatedRef.current?.chatId === id)) return;
    const prevRevision = revisions.current.get(id) ?? -1;
    if (result.kind !== 'open' || (older === undefined && result.revision < prevRevision)) return;
    if (older === undefined) revisions.current.set(id, result.revision);
    if (target && replace) targetPending.current = true;
    setItemsByChat(currentMap => {
      const current = currentMap[id] ?? EMPTY_ITEMS;
      let next: BotChatItem[];
      if (older !== undefined) {
        const present = new Set(current.map(item => item.message.id));
        next = [...result.items.filter(item => !present.has(item.message.id)), ...current];
      } else {
        const present = new Set(result.items.flatMap(item => [item.message.id, ...(item.versions ?? [])]));
        const earliest = result.items[0]?.message.order ?? 0;
        const prefix = replace ? [] : current.filter(item => item.message.order < earliest && !present.has(item.message.id));
        next = [...prefix, ...result.items];
      }
      return { ...currentMap, [id]: next };
    });
    if (older === undefined) {
      const stillRunning = result.items.some(item => item.run?.state === 'running');
      setStreamingChats(current => {
        if (stillRunning === current.has(id)) return current;
        const next = new Set(current);
        if (stillRunning) next.add(id);
        else next.delete(id);
        return next;
      });
      setStreamsByChat(current => {
        const existing = current[id];
        if (!existing) return current;
        const settled = result.items.find(item => item.message.id === existing.id && item.run?.state !== 'running');
        if (!settled) return current;
        const { [id]: _, ...rest } = current;
        return rest;
      });
    }
    if (older !== undefined || result.items.length < BOT_CHAT_PAGE_SIZE || (revisions.current.get(id) ?? -1) === result.revision) {
      setBeforeByChat(current => {
        const previous = current[id];
        const nextBefore = !replace && older === undefined && previous !== undefined ? Math.min(previous, result.before ?? previous) : result.before;
        return { ...current, [id]: nextBefore };
      });
    }
  }, [rpc]);

  const open = useCallback((id?: string, messageId?: string) => {
    const previous = locatedRef.current;
    const target = id && messageId ? { chatId: id, messageId } : undefined;
    const changedTarget = previous?.chatId !== target?.chatId || previous?.messageId !== target?.messageId;
    if (active.current === id && !changedTarget) {
      if (id) void load(id).catch(error => setIssue(problem(error)));
      return;
    }
    if (changedTarget || active.current !== id) anchorGeneration.current++;
    locatedRef.current = target;
    targetPending.current = false;
    scrollRetries.current = 0;
    setLocated(target);
    active.current = id;
    setChatId(id);
    setChoice(undefined);
    setIssue('');
    setUnseen(Boolean(target));
    restore.current = target ? undefined : previous ? 0 : id ? offsets.current.get(id) ?? 0 : 0;
    atLatest.current = !target && !restore.current;
    if (id) void load(id, undefined, Boolean(target || previous)).catch(error => {
      if (active.current === id) {
        targetPending.current = false;
        setIssue(problem(error));
      }
    });
  }, [load]);

  useEffect(() => { if (anchor) setAlerts(true); }, [anchor]);
  useEffect(() => {
    if (!visible || !online) return;
    const generation = ++setup.current;
    void run('bot.getState', {}).catch(() => {});
    void loadHistory().then(async chats => {
      if (generation !== setup.current) return;
      setSupport('ready');
      try {
        const feature = await rpc({ kind: 'capabilities' });
        if (generation !== setup.current) return;
        richChat.current = feature.kind === 'capabilities';
        setExtensions(richChat.current ? 'ready' : 'legacy');
      } catch (error) {
        if (generation !== setup.current) return;
        if (error instanceof CompanionRpcError && error.code === 'BAD_REQUEST') {
          richChat.current = false;
          setExtensions('legacy');
        } else if (!richChat.current) setExtensions('error');
      }
      if (!selected.current) { selected.current = true; open(chats[0]?.id); }
      else if (active.current && chats.some(chat => chat.id === active.current)) open(active.current, locatedRef.current?.messageId);
      else if (active.current) open();
    }).catch(error => {
      if (generation !== setup.current) return;
      if (error instanceof CompanionRpcError && error.code === 'BAD_REQUEST') setSupport('legacy');
      else setIssue(problem(error));
    });
    return () => { setup.current++; };
  }, [visible, online, loadHistory, open, run, rpc]);

  // Direct zero-drop event subscription (never loses changed/text/thinking frames across chats).
  useEffect(() => {
    if (!online) return;
    const timers = loadTimers.current;
    let historyRefresh: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = companion.onBotChatEvent(event => {
      if (event.kind === 'thinking') {
        setStreamingChats(current => current.has(event.chatId) ? current : new Set([...current, event.chatId]));
        setStreamsByChat(current => {
          const prev = current[event.chatId];
          const same = prev?.id === event.messageId;
          return {
            ...current,
            [event.chatId]: {
              id: event.messageId,
              text: same ? prev.text : undefined,
              thinking: event.thinking,
              thinkingMs: event.thinkingMs,
            },
          };
        });
        if (event.chatId === active.current && !atLatest.current) setUnseen(true);
        return;
      }
      if (event.kind === 'text') {
        setStreamingChats(current => current.has(event.chatId) ? current : new Set([...current, event.chatId]));
        setStreamsByChat(current => {
          const prev = current[event.chatId];
          const same = prev?.id === event.messageId;
          return {
            ...current,
            [event.chatId]: {
              id: event.messageId,
              text: event.text,
              thinking: same ? prev.thinking : undefined,
              thinkingMs: event.thinkingMs ?? (same ? prev.thinkingMs : undefined),
            },
          };
        });
        if (event.chatId === active.current && !atLatest.current) setUnseen(true);
        return;
      }
      clearTimeout(historyRefresh);
      historyRefresh = setTimeout(() => void loadHistory().then(chats => {
        if (active.current && !chats.some(item => item.id === active.current)) open();
      }).catch(error => { if (visible) setIssue(problem(error)); }), 150);
      // Debounce per chat so updates in one conversation leave the others intact.
      if (event.chatId === active.current && !atLatest.current) setUnseen(true);
      const existing = timers.get(event.chatId);
      if (existing) clearTimeout(existing);
      timers.set(event.chatId, setTimeout(() => {
        timers.delete(event.chatId);
        void load(event.chatId).catch(error => {
          if (active.current === event.chatId && !(error instanceof CompanionRpcError && error.code === 'NOT_FOUND')) setIssue(problem(error));
        });
      }, 45));
    });
    return () => {
      unsubscribe();
      clearTimeout(historyRefresh);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [companion, online, load, loadHistory, open, visible]);

  const searchHistory = useCallback(async (cursor?: SearchResult['cursor']) => {
    const value = query.trim();
    if (!drawer || !online || extensions !== 'ready' || !value) return;
    const generation = ++searchGeneration.current;
    setSearchIssue('');
    setSearchBusy(true);
    try {
      const result = await rpc({ kind: 'search', query: value, cursor });
      if (generation !== searchGeneration.current || result.kind !== 'search') return;
      setMatches(previous => cursor && previous ? { ...result, hits: [...previous.hits, ...result.hits] } : result);
    } catch (error) {
      if (generation === searchGeneration.current) setSearchIssue(problem(error));
    } finally {
      if (generation === searchGeneration.current) setSearchBusy(false);
    }
  }, [query, drawer, online, extensions, rpc]);

  useEffect(() => {
    setMatches(undefined);
    setSearchIssue('');
    setSearchBusy(false);
    const timer = setTimeout(() => void searchHistory(), 180);
    return () => { clearTimeout(timer); searchGeneration.current++; };
  }, [searchHistory]);

  const animateDrawer = useCallback((target: 0 | 1, onDone?: () => void) => {
    drawerAnim.current?.stop();
    drawerAnim.current = undefined;
    if (target === 1) {
      drawerOpenRef.current = true;
      setDrawerPresent(true);
      setDrawer(true);
    } else {
      drawerOpenRef.current = false;
      setDrawer(false);
    }
    if (reduced) {
      drawerProgress.setValue(target);
      if (target === 0) setDrawerPresent(false);
      onDone?.();
      return;
    }
    const anim = Animated.timing(drawerProgress, {
      toValue: target,
      duration: target === 1 ? 260 : 210,
      easing: target === 1 ? EASE_OUT_EXPO : EASE_IN_OUT,
      useNativeDriver: true,
      isInteraction: false,
    });
    drawerAnim.current = anim;
    anim.start(({ finished }) => {
      if (drawerAnim.current === anim) drawerAnim.current = undefined;
      if (!finished) return;
      if (target === 0) setDrawerPresent(false);
      onDone?.();
    });
  }, [drawerProgress, reduced]);

  const animateDrawerRef = useRef(animateDrawer);
  animateDrawerRef.current = animateDrawer;

  const openDrawer = useCallback(() => {
    Keyboard.dismiss();
    animateDrawer(1);
    if (online) void loadHistory().catch(error => setIssue(problem(error)));
  }, [animateDrawer, loadHistory, online]);

  const closeDrawer = useCallback((onDone?: () => void) => {
    animateDrawer(0, onDone);
  }, [animateDrawer]);

  const drawerPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        drawerOpenRef.current && g.dx < -10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.25,
      onPanResponderGrant: () => {
        drawerAnim.current?.stop();
        drawerAnim.current = undefined;
      },
      onPanResponderMove: (_, g) => {
        const w = Math.max(1, drawerWidthRef.current);
        const next = Math.max(0, Math.min(1, 1 + g.dx / w));
        drawerProgress.setValue(next);
      },
      onPanResponderRelease: (_, g) => {
        const w = Math.max(1, drawerWidthRef.current);
        const shouldClose = -g.dx > w * 0.22 || g.vx < -0.45;
        animateDrawerRef.current(shouldClose ? 0 : 1);
      },
      onPanResponderTerminate: () => {
        animateDrawerRef.current(1);
      },
    }),
  ).current;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      drawerAnim.current?.stop();
      clearTimeout(copiedTimer.current);
      if (!sendingLock.current) Object.values(draftsRef.current).flat().forEach(releaseBotDraft);
    };
  }, []);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, event => { setKeyboardOpen(true); setKeyboardHeight(event.endCoordinates.height); });
    const hideSub = Keyboard.addListener(hideEvent, () => { setKeyboardOpen(false); setKeyboardHeight(0); });
    return () => { showSub.remove(); hideSub.remove(); };
  }, []);

  useEffect(() => {
    if (!visible || support === 'legacy' || alerts) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (drawerOpenRef.current) {
        closeDrawer();
        return true;
      }
      Keyboard.dismiss();
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [visible, support, alerts, onClose, closeDrawer]);

  const latest = () => {
    if (locatedRef.current) open(active.current);
    atLatest.current = true;
    setUnseen(false);
    viewport.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const pickFiles = async () => {
    if (picking.current || sendingLock.current) return;
    picking.current = true;
    Keyboard.dismiss();
    try {
      const result = await pickBotAttachments(files);
      if (!result) return;
      if (!mounted.current || companion.store.getState().activeMacId !== macId) {
        result.files.filter(file => !files.includes(file)).forEach(releaseBotDraft);
        return;
      }
      setDraftFiles(current => ({ ...current, [draftKey]: result.files }));
      setIssue(result.issue);
    } catch (error) { setIssue(problem(error)); }
    finally { picking.current = false; }
  };

  const removeFile = (file: DraftAttachment) => {
    setDraftFiles(current => ({ ...current, [draftKey]: (current[draftKey] ?? []).filter(item => item.id !== file.id) }));
    releaseBotDraft(file);
    if (online) void attachmentCall({ kind: 'abort', id: file.id }).catch(error => {
      if (!(error instanceof CompanionRpcError && error.code === 'NOT_FOUND')) setIssue(problem(error));
    });
  };

  const submit = async (text: string, preset?: BotPreset, sourceId?: string, interrupt = false, selectedFiles: DraftAttachment[] = []) => {
    const clean = text.trim();
    if ((!clean && !selectedFiles.length) || !online || support !== 'ready' || sendingLock.current) return;
    const from = active.current;
    const fromItems = from ? (itemsByChat[from] ?? EMPTY_ITEMS) : EMPTY_ITEMS;
    const fromRun = fromItems.find(item => item.run?.state === 'running' || item.run?.state === 'waiting');
    const shouldInterrupt = interrupt || Boolean(sourceId) || fromRun?.run?.state === 'waiting';
    if (fromRun && !preset && !shouldInterrupt) return;

    sendingLock.current = true;
    setSending(true);
    setIssue('');
    Keyboard.dismiss();
    const key = JSON.stringify([from, clean, preset, sourceId, selectedFiles.map(file => file.id)]);
    const id = attempt.current?.key === key ? attempt.current.id : randomId(nativeRandom);
    attempt.current = { key, id };
    const snapshot = companion.store.getState().snapshot;
    if (snapshot && isBotSnapshotPreset(preset)) {
      setPreview({
        chatId: from,
        item: {
          message: boundBotMessage({
            id,
            order: (fromItems.at(-1)?.message.order ?? 0) + 1,
            role: 'assistant',
            status: 'done',
            createdAt: snapshot.capturedAt,
            card: preset === 'quotas' ? quotaCard(snapshot, undefined, nativeRandom) : configCard(snapshot),
          }),
        },
      });
    }
    if (sourceId) setAlerts(false);
    latest();
    try {
      if (selectedFiles.length) await uploadBotDraft(attachmentCall, selectedFiles, setAttachmentStatus);
      const result = await rpc({
        kind: 'send',
        chatId: from,
        text: clean,
        preset,
        sourceId,
        ...(selectedFiles.length ? { attachmentIds: selectedFiles.map(file => file.id) } : {}),
        ...(shouldInterrupt ? { interrupt: true } : {}),
      }, id);
      if (result.kind !== 'sent') throw new Error('Mac 没有确认这条提问。');
      attempt.current = undefined;
      if (!preset && !sourceId) setDrafts(current => current[draftKey]?.trim() === clean ? { ...current, [draftKey]: '' } : current);
      if (selectedFiles.length) {
        const sent = new Set(selectedFiles.map(file => file.id));
        setDraftFiles(current => ({ ...current, [draftKey]: (current[draftKey] ?? []).filter(file => !sent.has(file.id)) }));
        selectedFiles.forEach(releaseBotDraft);
      }
      if (!preset) {
        setStreamingChats(current => new Set([...current, result.chatId]));
      }
      if (active.current === from) open(result.chatId);
      else void load(result.chatId).catch(() => {});
      void loadHistory().catch(() => {});
    } catch (error) { setIssue(problem(error)); }
    finally {
      sendingLock.current = false;
      if (!mounted.current) Object.values(draftsRef.current).flat().forEach(releaseBotDraft);
      setSending(false);
      setAttachmentStatus('');
      setPreview(undefined);
    }
  };

  const operation = async (params: BotChatRequest) => {
    setIssue('');
    try {
      await rpc(params, params.kind === 'regenerate' ? randomId(nativeRandom) : undefined);
      if ('chatId' in params && params.chatId) await load(params.chatId);
    } catch (error) { setIssue(problem(error)); }
  };

  const applyEdit = async () => {
    if (!edit || !online || editing) return;
    setEditing(true);
    setIssue('');
    try {
      await rpc(edit.kind === 'rename' ? { kind: 'rename', chatId: edit.chat.id, title } : { kind: 'delete', chatId: edit.chat.id });
      if (edit.kind === 'delete') {
        const deletedId = edit.chat.id;
        setItemsByChat(({ [deletedId]: _, ...rest }) => rest);
        setStreamsByChat(({ [deletedId]: _, ...rest }) => rest);
        revisions.current.delete(deletedId);
        for (const file of draftsRef.current[deletedId] ?? []) {
          releaseBotDraft(file);
          void attachmentCall({ kind: 'abort', id: file.id }).catch(() => { /* Expired drafts are removed by the host. */ });
        }
        setDraftFiles(({ [deletedId]: _, ...rest }) => rest);
        if (active.current === deletedId) open();
      }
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
    if (action.kind === 'prompt') { void submit(action.query, undefined, id, true); return; }
    const result = await runRow(id, () => run('bot.runQuickAction', { messageId: id, actionId: action.id, window }));
    setChoice(result?.botReceipt?.status === 'choose_window' ? { id, action, windows: result.botReceipt.windows } : undefined);
  };

  const inChat = visible && !alerts;

  useEffect(() => {
    if (!inChat && (drawerOpenRef.current || drawerPresent)) {
      drawerAnim.current?.stop();
      drawerAnim.current = undefined;
      drawerOpenRef.current = false;
      drawerProgress.setValue(0);
      setDrawer(false);
      setDrawerPresent(false);
    }
  }, [inChat, drawerPresent, drawerProgress]);

  if (support === 'legacy') return <BotSheet {...{ companion, visible, anchor, onClose, onNavigate }} upgradeHint />;
  const name = history.find(chat => chat.id === chatId)?.title ?? 'Magpie 管家';
  const showStopButton = Boolean(chatId && runningRun);
  const canSend = online && support === 'ready' && !sending && Boolean(draft.trim() || files.length);
  const hasBgStream = streamingChats.size > 0 && (!chatId || !streamingChats.has(chatId));
  const headSubtitle = !online
    ? 'Mac 暂未连接 · 点击切换对话'
    : hasBgStream
      ? '其他对话生成中 · 点击切换'
      : chatId
        ? history.length > 1 ? `Magpie 管家 · ${history.length} 个对话` : 'Magpie 管家 · 对话历史'
        : '点击查看历史对话与提醒';

  // Chatbox-style lockstep push geometry: sidebar right edge and scaled main left edge stay flush at every frame.
  const mainTargetScale = 0.95;
  const mainTargetShift = drawerWidth - (windowWidth * (1 - mainTargetScale)) / 2;
  const drawerTranslateX = drawerProgress.interpolate({ inputRange: [0, 1], outputRange: [-drawerWidth, 0] });
  const drawerOpacity = drawerProgress.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0.45, 1, 1] });
  const mainTranslateX = drawerProgress.interpolate({ inputRange: [0, 1], outputRange: [0, mainTargetShift] });
  const mainScale = drawerProgress.interpolate({ inputRange: [0, 1], outputRange: [1, mainTargetScale] });
  const surfaceTranslateY = progress.interpolate({ inputRange: [0, 1], outputRange: [18, 0] });
  const latestTranslateY = unseenProgress.interpolate({ inputRange: [0, 1], outputRange: [14, 0] });

  const markCopied = (id: string) => {
    setCopied(id);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(current => current === id ? undefined : current), 1800);
  };

  return <>
    <Animated.View pointerEvents={inChat ? 'auto' : 'none'}
      accessibilityElementsHidden={!inChat} importantForAccessibility={inChat ? 'auto' : 'no-hide-descendants'}
      style={[
        styles.overlay,
        {
          backgroundColor: p.surface,
          opacity: progress,
          transform: [{ translateY: surfaceTranslateY }],
          zIndex: inChat ? 21 : 19,
        },
      ]}>

      {drawerPresent && (
        <Animated.View
          accessibilityViewIsModal={drawer}
          accessibilityElementsHidden={!drawer}
          importantForAccessibility={drawer ? 'auto' : 'no-hide-descendants'}
          {...drawerPan.panHandlers}
          style={[
            styles.drawerPanel,
            {
              width: drawerWidth,
              backgroundColor: p.surface,
              opacity: drawerOpacity,
              transform: [{ translateX: drawerTranslateX }],
              paddingTop: insets.top + 2,
              paddingLeft: insets.left,
              paddingBottom: Math.max(insets.bottom, Platform.OS === 'ios' ? keyboardHeight + 12 : 12),
            },
          ]}
        >
          <View style={[styles.drawerHead, { borderColor: p.border }]}>
            <Label size={18} weight="bold" style={[styles.flex, { paddingLeft: 4 }]}>对话历史</Label>
            <ChatIcon icon="plus" label="新建对话" accent onPress={() => { selected.current = true; open(); closeDrawer(); }} />
          </View>
          <ScrollView contentContainerStyle={styles.history} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="管家提醒"
              testID="bot-open-alerts"
              onPress={() => { closeDrawer(); setAlerts(true); }}
              style={({ pressed }) => [
                styles.drawerNavItem,
                { backgroundColor: p.soft, borderColor: p.border, opacity: pressed ? 0.72 : 1 },
              ]}
            >
              <View style={[styles.drawerNavIcon, { backgroundColor: p.primarySoft }]}>
                <Icon name="alert" size={15} color={p.primary} />
              </View>
              <Label size={14.5} weight="medium" style={styles.flex}>管家提醒</Label>
              <Icon name="chevron-right" size={15} color={p.muted} />
            </Pressable>

            {extensions === 'ready' ? <TextInput testID="bot-history-search" accessibilityLabel="搜索会话和消息"
              value={query} onChangeText={value => { searchGeneration.current++; setQuery(value); }}
              maxLength={80} returnKeyType="search" onSubmitEditing={() => void searchHistory()}
              placeholder="搜索会话和消息" placeholderTextColor={p.muted}
              style={[styles.searchBox, { color: p.text, backgroundColor: p.soft, borderColor: p.border }]} />
              : extensions === 'legacy' ? <Label tone="muted" size={12}>更新 Mac 插件以使用历史搜索和附件。</Label>
                : extensions === 'error' ? <Label tone="warning" size={12}>暂时无法读取搜索和附件功能，重新打开管家后再试。</Label> : null}

            {extensions === 'ready' && query.trim() ? <>
              {searchIssue ? <Label tone="warning" size={13}>{searchIssue}</Label> : null}
              {searchBusy && !matches ? <Label tone="muted" size={13}>正在搜索…</Label> : null}
              {!searchBusy && matches && !matches.hits.length ? <Label tone="muted" size={13}>没有匹配的会话或消息。</Label> : null}
              {matches?.hits.map(hit => <Pressable key={hit.chatId + ':' + (hit.messageId ?? 'title')}
                accessibilityRole="button" accessibilityLabel={hit.title + '，' + hit.match} testID="bot-history-hit"
                style={[styles.historyItem, { backgroundColor: p.bg, borderColor: p.border }]}
                onPress={() => { Keyboard.dismiss(); selected.current = true; open(hit.chatId, hit.messageId); closeDrawer(); }}>
                <Label weight="bold" numberOfLines={1}>{hit.title}</Label>
                <Label size={13} tone="muted" numberOfLines={3}>{hit.before}<Label weight="bold" tone="primary" size={13}>{hit.match}</Label>{hit.after}</Label>
              </Pressable>)}
              {matches?.cursor ? <Button label="更多结果" variant="secondary" disabled={searchBusy}
                onPress={() => void searchHistory(matches.cursor)} /> : null}
            </> : null}

            {(!query.trim() || extensions !== 'ready') && history.length > 0 && (
              <Label size={12} tone="muted" weight="medium" style={styles.drawerSectionLabel}>
                最近对话（{history.length}）
              </Label>
            )}

            {(!query.trim() || extensions !== 'ready') && history.map((chat, idx) => {
              const isLive = streamingChats.has(chat.id);
              const isSelected = chat.id === chatId;
              return (
                <StaggeredItem key={chat.id} index={idx}>
                  <View
                    style={[
                      styles.historyItem,
                      {
                        backgroundColor: isSelected ? p.primarySoft : p.bg,
                        borderColor: isSelected ? p.primary : p.border,
                      },
                    ]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      testID={`bot-chat-${chat.id}`}
                      onPress={() => { selected.current = true; open(chat.id); closeDrawer(); }}
                      style={({ pressed }) => [styles.historyMain, { opacity: pressed ? 0.72 : 1 }]}
                    >
                      <View style={styles.historyTitleRow}>
                        <Label weight={isSelected ? 'bold' : 'medium'} size={14.5} numberOfLines={2} style={styles.flex}>{chat.title}</Label>
                        {isLive && (
                          <View style={styles.liveTag}>
                            <PulseDot color={p.primary} active size={6} />
                            <BadgePill label="生成中" tone="primary" />
                          </View>
                        )}
                      </View>
                      <Label tone="muted" size={12}>{beijingTime(Date.parse(chat.updatedAt)).slice(0, 10)}</Label>
                    </Pressable>
                    <View style={styles.historyActions}>
                      <BotActionPill
                        icon="pen"
                        label="改名"
                        compact
                        disabled={!online}
                        onPress={() => { closeDrawer(); setTitle(chat.title); setEdit({ kind: 'rename', chat }); }}
                      />
                      <BotActionPill
                        icon="trash"
                        label="删除"
                        compact
                        tone="danger"
                        disabled={!online || isLive}
                        onPress={() => { closeDrawer(); setEdit({ kind: 'delete', chat }); }}
                      />
                    </View>
                  </View>
                </StaggeredItem>
              );
            })}
          </ScrollView>
        </Animated.View>
      )}

      <Animated.View
        accessibilityViewIsModal={inChat && !drawer}
        style={[
          styles.mainCanvas,
          drawerPresent && (isDark ? styles.mainShiftedShadowDark : styles.mainShiftedShadow),
          {
            transform: [{ translateX: mainTranslateX }, { scale: mainScale }],
          },
        ]}
      >
        <View
          accessibilityElementsHidden={drawer}
          importantForAccessibility={drawer ? 'no-hide-descendants' : 'auto'}
          style={[
            styles.mainClip,
            { backgroundColor: p.bg },
            drawerPresent && styles.mainShiftedClip,
          ]}
        >
          <View style={[
            styles.headBar,
            {
              backgroundColor: p.surface,
              borderBottomColor: p.border,
              paddingTop: insets.top + 2,
              paddingLeft: insets.left,
              paddingRight: insets.right,
            },
            !isDark && styles.headShadow,
          ]}>
            <View style={styles.headInner}>
              <ChatIcon icon="chevron-right" label="返回业务页" testID="bot-close" reverse onPress={() => { Keyboard.dismiss(); onClose(); }} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="对话历史"
                testID="bot-history"
                onPress={openDrawer}
                style={({ pressed }) => [styles.titleButton, { opacity: pressed ? 0.68 : 1 }]}
              >
                <View style={styles.titleRow}>
                  <Label style={styles.titleText} weight="bold" size={16} numberOfLines={1}>{name}</Label>
                  <AnimatedChevron expanded={drawer} size={14} color={p.muted} />
                </View>
                <View style={styles.subtitleRow}>
                  {hasBgStream && <PulseDot color={p.primary} active size={6} />}
                  <Label size={11.5} tone={!online ? 'warning' : hasBgStream ? 'primary' : 'muted'} numberOfLines={1}>
                    {headSubtitle}
                  </Label>
                </View>
              </Pressable>
              <View style={styles.headRight}>
                <ChatIcon icon="activity" label="模型指纹巡检" testID="bot-fingerprint" disabled={!online}
                  onPress={() => { Keyboard.dismiss(); setFingerprints({}); }} />
                <ChatIcon icon="sliders" label="管家设置" testID="bot-open-settings" disabled={!bot} onPress={() => { Keyboard.dismiss(); setSettings(true); }} />
                <ChatIcon icon="plus" label="新建对话" testID="bot-new-chat" accent onPress={() => { Keyboard.dismiss(); selected.current = true; open(); }} />
              </View>
            </View>
          </View>

          <KeyboardAvoidingView style={[styles.main, { paddingLeft: insets.left, paddingRight: insets.right }]} behavior="padding">
            <View style={styles.flex}>
              {data.length ? <FlatList ref={viewport} testID="bot-stream" inverted data={data} keyExtractor={item => item.message.id}
                style={styles.flex} contentContainerStyle={styles.messages} keyboardShouldPersistTaps="handled" removeClippedSubviews={false}
                initialNumToRender={readingHit ? 20 : 10}
                maintainVisibleContentPosition={readingHit ? undefined : { minIndexForVisible: 0, autoscrollToTopThreshold: 52 }}
                onScrollToIndexFailed={event => {
                  viewport.current?.scrollToOffset({ offset: event.averageItemLength * event.index, animated: false });
                  if (locatedRef.current && event.highestMeasuredFrameIndex < event.index && scrollRetries.current++ < 2) {
                    const target = locatedRef.current;
                    setTimeout(() => {
                      if (locatedRef.current === target && event.index < 20) viewport.current?.scrollToIndex({ index: event.index, animated: false, viewPosition: 0.5 });
                    }, 100);
                  }
                }}
                onContentSizeChange={() => {
                  if (readingHit) revealTarget();
                  else if (restore.current !== undefined) {
                    viewport.current?.scrollToOffset({ offset: restore.current, animated: false });
                    restore.current = undefined;
                  } else if (atLatest.current) viewport.current?.scrollToOffset({ offset: 0, animated: false });
                }}
                onScroll={e => {
                  const y = Math.max(0, e.nativeEvent.contentOffset.y);
                  if (chatId) offsets.current.set(chatId, y);
                  atLatest.current = !readingHit && y < 52;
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
                  const isStreaming = item.run?.state === 'running';
                  const liveSlice = isStreaming && stream?.id === id ? stream : undefined;
                  const streamedText = liveSlice?.text;
                  const reading = streamedText !== undefined ? { ...item.message, text: streamedText } : item.message;
                  const complete = item.run?.state !== 'running' && item.run?.state !== 'waiting';
                  const versions = item.versions ?? [];
                  const version = versions.indexOf(id);
                  const liveThinking = liveSlice?.thinking ?? item.run?.thinking;
                  const liveThinkingMs = liveSlice?.thinkingMs ?? item.run?.thinkingMs;
                  const hasRealAnswer = streamedText !== undefined
                    ? Boolean(streamedText.trim())
                    : !isBotPlaceholderText(reading) && Boolean(reading.text?.trim());
                  const thinkingNode = item.run && (liveThinking || item.run.steps.length > 0 || isStreaming || item.run.state === 'waiting') ? (
                    <ThinkingBlock
                      thinking={liveThinking}
                      thinkingMs={liveThinkingMs}
                      steps={item.run.steps}
                      state={item.run.state}
                      hasAnswer={hasRealAnswer}
                    />
                  ) : null;

                  const showCopy = reading.role === 'assistant' && complete && Boolean(reading.text && !isBotPlaceholderText(reading));
                  const showRegen = !readingHit && reading.role === 'assistant' && complete && Boolean(chatId && item.run?.canRegenerate && id === lastAnswer);
                  const showVersions = !readingHit && reading.role === 'assistant' && complete && Boolean(chatId && id === lastAnswer && versions.length > 1);
                  const showFollowUp = !readingHit && id === lastAnswer && item.run?.state === 'done' && item.run.canRegenerate;
                  const followUpText = botFollowUpText(reading);
                  const showFooter = showCopy || showRegen || showVersions || showFollowUp;

                  const highlighted = located?.messageId === id && readingHit;
                  return <View style={[styles.reply, highlighted && { borderWidth: 1, borderColor: p.primary, borderRadius: 14, padding: 6 }]}>
                    {highlighted ? <Label size={12} tone="primary" weight="medium">搜索命中</Label> : null}
                    <BotMessageView
                      message={reading}
                      canRun={online}
                      pending={rowBusy === id}
                      streaming={isStreaming}
                      showAvatar={reading.role === 'assistant'}
                      thinkingSlot={thinkingNode}
                      quick={(action, window) => void quick(id, action, window)}
                      choose={choice?.id === id ? choice : undefined}
                      cancelChoice={() => setChoice(undefined)}
                      confirm={(approvalId, decision) => void runRow(id, () => run('bot.confirmAction', { approvalId, decision }))}
                    />
                    {chatId && item.attachments?.length ? <View style={styles.sentFiles}>
                      {item.attachments.map(file => <BotActionPill key={file.id} icon="folder" label={file.name}
                        disabled={!online} testID="bot-message-file" onPress={() => setSelectedFile({ chatId, messageId: id, file })} />)}
                    </View> : null}
                    {showFooter && (
                      <CardEntrance animKey={`footer:${id}`} variant="fade" delay={45} style={styles.replyFooter}>
                        {(showCopy || showRegen || showVersions) && (
                          <View style={[styles.utilityRow, styles.wrap]}>
                            {showCopy && (
                              <BotActionPill
                                icon={copied === id ? 'check' : 'copy'}
                                label={copied === id ? '已复制' : '复制'}
                                tone={copied === id ? 'success' : 'neutral'}
                                testID="bot-copy"
                                onPress={() => {
                                  void setStringAsync(reading.text!).then(() => markCopied(id), () => setIssue('没有复制成功，请重试。'));
                                }}
                              />
                            )}
                            {showRegen && (
                              <BotActionPill
                                icon="refresh"
                                label="重新生成"
                                testID="bot-regenerate"
                                disabled={!online || !!runningRun}
                                onPress={() => void operation({ kind: 'regenerate', chatId: chatId!, messageId: id })}
                              />
                            )}
                            {showVersions && (
                              <View style={[styles.versionGroup, { backgroundColor: p.surface, borderColor: p.border }]}>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="上一版"
                                  accessibilityState={{ disabled: !online || version < 1 || !!runningRun }}
                                  testID="bot-previous-version"
                                  disabled={!online || version < 1 || !!runningRun}
                                  hitSlop={6}
                                  onPress={() => void operation({ kind: 'version', chatId: chatId!, messageId: id, versionId: versions[version - 1]! })}
                                  style={({ pressed }) => [styles.versionBtn, { opacity: (!online || version < 1 || !!runningRun) ? 0.4 : pressed ? 0.65 : 1 }]}
                                >
                                  <Label size={13} weight="medium" tone="muted">上一版</Label>
                                </Pressable>
                                <Label tone="muted" size={12} weight="medium" style={styles.versionCounter}>{version + 1} / {versions.length}</Label>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="下一版"
                                  accessibilityState={{ disabled: !online || version >= versions.length - 1 || !!runningRun }}
                                  testID="bot-next-version"
                                  disabled={!online || version >= versions.length - 1 || !!runningRun}
                                  hitSlop={6}
                                  onPress={() => void operation({ kind: 'version', chatId: chatId!, messageId: id, versionId: versions[version + 1]! })}
                                  style={({ pressed }) => [styles.versionBtn, { opacity: (!online || version >= versions.length - 1 || !!runningRun) ? 0.4 : pressed ? 0.65 : 1 }]}
                                >
                                  <Label size={13} weight="medium" tone="muted">下一版</Label>
                                </Pressable>
                              </View>
                            )}
                          </View>
                        )}
                        {showFollowUp && (
                          <View style={styles.suggestionsRow}>
                            <FollowUpPill
                              label={followUpText}
                              disabled={!online || sending}
                              onPress={() => void submit(followUpText, undefined, id, true)}
                            />
                          </View>
                        )}
                      </CardEntrance>
                    )}
                  </View>;
                }} /> : (
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.welcome}>
                  <CardEntrance animKey="bot-welcome-hero" variant="bubble" style={styles.hero}>
                    <BotAvatar size={84} />
                    <Label size={21} weight="bold" style={styles.heroTitle}>你好，我是 Magpie 管家</Label>
                    <Label size={13} tone="muted" style={styles.heroSub}>额度、路由与号池问题随时问我</Label>
                  </CardEntrance>
                  <CardEntrance animKey="bot-welcome-prompts" variant="card" delay={60}>
                    <View style={[styles.promptGroup, { backgroundColor: p.surface, borderColor: p.border }]}>
                      {examples.map((example, idx) => {
                        const disabled = !online || support !== 'ready' || !bot?.config.primaryModel;
                        return (
                          <Pressable
                            key={example.text}
                            accessibilityRole="button"
                            accessibilityLabel={example.text}
                            accessibilityState={{ disabled }}
                            disabled={disabled}
                            onPress={() => void submit(example.text)}
                            style={({ pressed }) => [
                              styles.promptItem,
                              idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border },
                              { opacity: disabled ? 0.45 : pressed ? 0.72 : 1 },
                            ]}
                          >
                            <View style={[styles.promptIcon, { backgroundColor: p.primarySoft }]}>
                              <Icon name={example.icon} size={15} color={p.primary} />
                            </View>
                            <Label size={15} weight="medium" style={styles.promptText}>{example.text}</Label>
                            <Icon name="chevron-right" size={16} color={p.muted} />
                          </Pressable>
                        );
                      })}
                    </View>
                  </CardEntrance>
                </ScrollView>
              )}
              <Animated.View
                pointerEvents={unseen ? 'auto' : 'none'}
                style={[
                  styles.latest,
                  !isDark && styles.latestShadow,
                  { opacity: unseenProgress, transform: [{ translateY: latestTranslateY }] },
                ]}
              >
                <Chip label="回到最新消息" icon="chevron-down" testID="bot-latest" onPress={latest} />
              </Animated.View>
            </View>

            <View style={[styles.composer, { borderColor: p.border, backgroundColor: p.surface, paddingBottom: keyboardOpen ? 8 : Math.max(insets.bottom, 10) }]}>
              <View style={styles.composerInner}>
                {issue ? <View accessibilityLiveRegion="polite"><Label size={13} tone="danger">{issue}</Label></View> : null}
                {activeRun?.run?.state === 'waiting' && <Label size={12.5} tone="warning">卡片等待确认，也可直接发新问题跳过</Label>}
                <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetRow}>
                  {presets.map(preset => (
                    <PresetPill
                      key={preset.id}
                      icon={preset.icon}
                      label={preset.label}
                      testID={`bot-preset-${preset.id}`}
                      disabled={!online || support !== 'ready' || sending}
                      onPress={() => void submit(preset.label, preset.id)}
                    />
                  ))}
                </ScrollView>
                {attachmentStatus ? <View accessibilityLiveRegion="polite"><Label size={12} tone="muted">{attachmentStatus}</Label></View> : null}
                {files.length > 0 && <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.draftFileRow}>
                  {files.map(file => <BotActionPill key={file.id} icon="trash" label={'移除 ' + file.name}
                    disabled={sending} onPress={() => removeFile(file)} />)}
                </ScrollView>}
                {bot?.config.primaryModel ? <View style={styles.inputRow}>
                  {extensions === 'ready' && <ChatIcon icon="folder" label="添加附件" testID="bot-attach" disabled={!online || sending}
                    onPress={() => void pickFiles()} />}
                  <TextInput
                    accessibilityLabel="向管家提问"
                    testID="bot-input"
                    multiline
                    value={draft}
                    onChangeText={value => setDrafts(current => ({ ...current, [draftKey]: value }))}
                    placeholder={showStopButton ? '可切换对话继续提问…' : '向管家提问'}
                    placeholderTextColor={p.muted}
                    maxLength={1600}
                    style={[styles.input, { color: p.text, borderColor: p.border, backgroundColor: p.soft }]}
                  />
                  {showStopButton ? (
                    <Button label="停止" variant="secondary" testID="bot-stop" disabled={!online}
                      onPress={() => void operation({ kind: 'stop', chatId: chatId!, messageId: runningRun!.message.id })} />
                  ) : (
                    <Button label="发送" icon="arrow-right" testID="bot-send" disabled={!canSend}
                      onPress={() => void submit(draft, undefined, undefined, false, files)} />
                  )}
                </View> : bot ? <Button label="选择模型" icon="brain" variant="secondary" testID="bot-pick-model" onPress={() => setSettings(true)} /> : null}
              </View>
            </View>
          </KeyboardAvoidingView>

          {drawerPresent && (
            <Animated.View
              pointerEvents={drawer ? 'auto' : 'none'}
              {...drawerPan.panHandlers}
              style={[
                styles.drawerScrim,
                {
                  opacity: drawerProgress,
                  backgroundColor: isDark ? 'rgba(0, 0, 0, 0.36)' : 'rgba(18, 27, 45, 0.14)',
                },
              ]}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                accessibilityRole="button"
                accessibilityLabel="关闭对话历史"
                onPress={() => closeDrawer()}
              />
            </Animated.View>
          )}
        </View>
      </Animated.View>
    </Animated.View>

    <BotSheet companion={companion} visible={visible && alerts} anchor={anchor} onClose={() => setAlerts(false)} onNavigate={onNavigate}
      alertsOnly onOpenReport={runId => { setAlerts(false); setFingerprints({ runId }); }}
      onAsk={(text, id) => void submit(text, undefined, id, true)} />

    {inChat && selectedFile && <BotAttachmentSheet item={selectedFile} call={attachmentCall} online={online} onClose={() => setSelectedFile(undefined)} />}

    {visible && fingerprints && <ModelTraceSheet key={fingerprints.runId} companion={companion} initialRun={fingerprints.runId} onClose={() => setFingerprints(undefined)} />}
    {inChat && settings && bot && <BotSettingsSheet state={bot} run={run} online={online} onClose={() => setSettings(false)} />}

    {inChat && edit && <Sheet title={edit.kind === 'rename' ? '修改对话名称' : '删除对话？'} onClose={() => { if (!editing) setEdit(undefined); }}>
      {edit.kind === 'rename' ? <Field label="对话名称" value={title} onChangeText={setTitle} /> : <Label tone="muted">删除「{edit.chat.title}」的问答记录。</Label>}
      {issue ? <Label tone="danger">{issue}</Label> : null}
      <Button label={edit.kind === 'rename' ? '保存' : '确认删除'} variant={edit.kind === 'rename' ? 'primary' : 'danger'}
        disabled={editing || !online || edit.kind === 'rename' && (!title.trim() || title.trim().length > 80)} onPress={() => void applyEdit()} />
    </Sheet>}
  </>;
}

function BotActionPill({
  icon,
  label,
  onPress,
  disabled,
  testID,
  tone = 'neutral',
  compact = false,
}: {
  icon: IconName;
  label: string;
  onPress(): void;
  disabled?: boolean;
  testID?: string;
  tone?: 'neutral' | 'success' | 'danger';
  compact?: boolean;
}) {
  const p = usePalette();
  const fg = tone === 'success' ? p.success : tone === 'danger' ? p.danger : p.muted;
  const bg = tone === 'success' ? p.successSoft : tone === 'danger' ? p.dangerSoft : p.surface;
  const borderColor = tone === 'neutral' ? p.border : 'transparent';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      hitSlop={Platform.OS === 'android' ? { top: 7, bottom: 7, left: 6, right: 6 } : { top: 5, bottom: 5, left: 4, right: 4 }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionPill,
        compact && styles.actionPillCompact,
        { backgroundColor: bg, borderColor, opacity: disabled ? 0.42 : pressed ? 0.7 : 1 },
      ]}
    >
      <Icon name={icon} size={compact ? 13 : 14} color={fg} strokeWidth={2} />
      <Label size={compact ? 12.5 : 13} weight="medium" style={{ color: fg, lineHeight: 18 }}>{label}</Label>
    </Pressable>
  );
}

function FollowUpPill({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress(): void }) {
  const p = usePalette();
  const isDark = p.bg === '#0D1523';
  const { scaleStyle, onPressIn, onPressOut } = usePressScale(0.975);
  return (
    <Animated.View style={[styles.followUpWrap, scaleStyle]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
        onPress={onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={({ pressed }) => [
          styles.followUpBtn,
          {
            backgroundColor: p.surface,
            borderColor: p.border,
            opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
          },
          !isDark && styles.followUpShadow,
        ]}
      >
        <Icon name="sparkles" size={15} color={disabled ? p.muted : p.primary} strokeWidth={2} />
        <Label size={14} weight="medium" style={styles.followUpText}>{label}</Label>
        <Icon name="chevron-right" size={15} color={p.muted} strokeWidth={2.1} />
      </Pressable>
    </Animated.View>
  );
}

function PresetPill({ icon, label, disabled, testID, onPress }: {
  icon: IconName; label: string; disabled?: boolean; testID?: string; onPress(): void;
}) {
  const p = usePalette();
  const { scaleStyle, onPressIn, onPressOut } = usePressScale(0.96);
  return (
    <Animated.View style={scaleStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        testID={testID}
        hitSlop={Platform.OS === 'android' ? { top: 6, bottom: 6, left: 3, right: 3 } : { top: 4, bottom: 4, left: 2, right: 2 }}
        onPress={onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={({ pressed }) => [
          styles.presetBtn,
          {
            backgroundColor: p.surface,
            borderColor: p.border,
            opacity: disabled ? 0.45 : pressed ? 0.76 : 1,
          },
        ]}
      >
        <Icon name={icon} size={15} color={disabled ? p.muted : p.primary} strokeWidth={2} />
        <Label size={13.5} weight="medium" style={{ color: disabled ? p.muted : p.text, lineHeight: 19 }}>{label}</Label>
      </Pressable>
    </Animated.View>
  );
}

function ChatIcon({ icon, label, onPress, testID, disabled, reverse, accent }: {
  icon: IconName; label: string; onPress(): void; testID?: string; disabled?: boolean; reverse?: boolean; accent?: boolean;
}) {
  const p = usePalette();
  const bg = disabled ? p.soft : accent ? p.primarySoft : p.soft;
  const fg = disabled ? p.muted : accent ? p.primary : p.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [styles.iconBtn, { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.72 : 1 }]}
    >
      <View style={reverse && styles.reverse}><Icon name={icon} size={18} color={fg} strokeWidth={2.05} /></View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden' },
  mainCanvas: { flex: 1, zIndex: 2 },
  mainShiftedShadow: Platform.select({
    ios: { shadowColor: '#0D1928', shadowOffset: { width: -6, height: 0 }, shadowOpacity: 0.14, shadowRadius: 18 },
    android: { elevation: 12, borderRadius: 26 },
    default: {},
  }),
  mainShiftedShadowDark: Platform.select({
    ios: { shadowColor: '#000000', shadowOffset: { width: -6, height: 0 }, shadowOpacity: 0.45, shadowRadius: 20 },
    android: { elevation: 14, borderRadius: 26 },
    default: {},
  }),
  mainClip: { flex: 1 },
  mainShiftedClip: { borderRadius: 26, overflow: 'hidden' },
  drawerPanel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
  },
  drawerScrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 30,
  },
  main: { flex: 1, width: '100%' },
  flex: { flex: 1, minWidth: 0 },
  headBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headShadow: Platform.select({
    ios: { shadowColor: '#121B2D', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 6 },
    android: { elevation: 2 },
    default: {},
  }),
  headInner: {
    width: '100%',
    maxWidth: 650,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 54,
  },
  titleButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 40,
    justifyContent: 'center',
    gap: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  titleText: {
    flexShrink: 1,
    letterSpacing: -0.2,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  headRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  drawerHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 54,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  drawerNavItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
  },
  drawerNavIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerSectionLabel: {
    paddingHorizontal: 4,
    paddingTop: 6,
  },
  history: { gap: 8, padding: 12 },
  searchBox: { minHeight: tap, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, fontSize: 14 },
  draftFileRow: { gap: 5 },
  sentFiles: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 5 },
  historyItem: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  historyMain: { gap: 3 },
  historyTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  historyActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  liveTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reverse: { transform: [{ rotate: '180deg' }] },
  welcome: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 20, gap: 18, width: '100%', maxWidth: 650, alignSelf: 'center' },
  hero: { alignItems: 'center', gap: 8 },
  heroTitle: { textAlign: 'center', marginTop: 4 },
  heroSub: { textAlign: 'center' },
  promptGroup: { borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  promptItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  promptIcon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  promptText: { flex: 1, lineHeight: 21 },
  messages: { paddingHorizontal: 16, paddingVertical: 14, gap: 16, width: '100%', maxWidth: 650, alignSelf: 'center' },
  reply: { gap: 6 },
  replyFooter: { paddingLeft: 2, gap: 8, marginTop: 2 },
  utilityRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexWrap: 'wrap' },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5.5,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionPillCompact: {
    minHeight: 30,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 9,
  },
  versionGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 4,
  },
  versionBtn: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  versionCounter: { paddingHorizontal: 4 },
  suggestionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  followUpWrap: { maxWidth: '100%' },
  followUpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: 1,
    maxWidth: '100%',
  },
  followUpShadow: Platform.select({
    ios: { shadowColor: '#121B2D', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 6 },
    android: { elevation: 1 },
    default: {},
  }),
  followUpText: { lineHeight: 20, flexShrink: 1 },
  composer: { paddingHorizontal: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  composerInner: { width: '100%', maxWidth: 650, alignSelf: 'center', gap: 8 },
  presetRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 },
  presetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12.5,
    paddingVertical: 7,
    borderRadius: 18,
    borderWidth: 1,
  },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  input: { flex: 1, minHeight: tap, maxHeight: 130, borderWidth: 1, borderRadius: 16, fontSize: 16, paddingHorizontal: 14, paddingVertical: 10 },
  latest: { position: 'absolute', bottom: 10, alignSelf: 'center' },
  latestShadow: Platform.select({
    ios: { shadowColor: '#121B2D', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.1, shadowRadius: 8 },
    android: { elevation: 3 },
    default: {},
  }),
});
