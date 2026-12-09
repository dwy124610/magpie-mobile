import { useEffect, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { setStringAsync } from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import { EncodingType, writeAsStringAsync } from 'expo-file-system/legacy';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { arenaRequestSchema } from '@magpie-mobile/protocol';
import type { Companion } from './companion';
import { Button, Label, usePalette } from './ui';

const origin = 'https://arena.dwy520ryj.xin';
const query = '?magpie-mobile=1';
const source = { uri: origin + '/' + query };
const invite = /^https:\/\/arena\.dwy520ryj\.xin\/#room=[0-9A-F]{12}$/;
const uuid = /^[0-9a-f-]{36}$/i;

function isArenaPage(value: string, allowOrigin: boolean) {
  try {
    const url = new URL(value);
    return url.origin === origin && !url.username && !url.password && url.pathname === '/' &&
      (url.search === query || (allowOrigin && !url.search));
  } catch { return false; }
}

export function ArenaSurface({ companion, macId, visible, standalone, onBack }: {
  companion: Companion; macId?: string; visible: boolean; standalone: boolean; onBack: () => void;
}) {
  const p = usePalette();
  const web = useRef<WebView<unknown>>(null);
  const document = useRef(0);
  const [failure, setFailure] = useState(false);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => handler.remove();
  }, [onBack, visible]);

  async function receive(data: string, url: string) {
    // Android's modern WebView reports the message's origin rather than its document URL.
    if (!isArenaPage(url, Platform.OS === 'android') || data.length > 6_000_000) return;
    const current = document.current;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (message?.version !== 1 || typeof message.id !== 'string' || !uuid.test(message.id)) return;
    const respond = (result: unknown) => {
      if (current === document.current) {
        const json = JSON.stringify({ id: message.id, result });
        web.current?.injectJavaScript('window.dispatchEvent(new CustomEvent("magpieArenaReply", {detail:' + json + '})); true;');
      }
    };
    // Keep model requests bound to the selected host; parked pages cannot start new actions.
    if (message.type === 'request') {
      const request = arenaRequestSchema.safeParse({ ...message.request, id: message.id, version: 1 });
      if (!request.success) return;
      const fail = (status: number, error: string) => respond({ status, data: JSON.stringify({ error }) });
      if (!visible) return fail(503, '返回竞技场后继续。');
      if (!macId) return fail(503, '绑定 Mac 后即可使用真实模型。');
      if (companion.store.getState().status !== 'online') return fail(503, 'Mac 暂未连接。你可以继续使用演示 Bot。');
      try {
        const result = await companion.runArena(macId, request.data);
        if (result) respond(result);
        else fail(426, '请更新 Mac 上的 Magpie Mobile 插件。');
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'BAD_REQUEST') fail(426, '请更新 Mac 上的 Magpie Mobile 插件。');
        else fail(503, 'Mac 连接暂不可用，请重试。');
      }
      return;
    }
    if (!visible) return;
    try {
      if (message.type === 'copy' && typeof message.url === 'string' && invite.test(message.url)) {
        respond({ ok: await setStringAsync(message.url) });
      } else if (message.type === 'poster' && typeof message.png === 'string' &&
        message.png.startsWith('iVBORw0KGgo') && /^[a-z0-9+/]+={0,2}$/i.test(message.png)) {
        if (!await isAvailableAsync()) { respond({ ok: false }); return; }
        const file = new File(Paths.cache, '竞技场战绩-' + message.id + '.png');
        try {
          await writeAsStringAsync(file.uri, message.png, { encoding: EncodingType.Base64 });
          await shareAsync(file.uri, { mimeType: 'image/png', dialogTitle: '保存战绩海报' });
          respond({ ok: true });
        } finally { if (file.exists) file.delete(); }
      }
    } catch { respond({ ok: false }); }
  }

  const reload = () => {
    document.current++;
    setGeneration(value => value + 1);
    setFailure(false);
  };
  return <View style={[styles.root, { backgroundColor: p.bg }]}>
    {standalone && <View style={styles.back}><Button icon="chevron-left" label="返回绑定" variant="ghost" onPress={onBack} /></View>}
    {failure ? <View style={styles.center} accessibilityLiveRegion="polite">
      <Label>竞技场加载失败</Label>
      <Button icon="refresh" label="重试" onPress={reload} />
    </View> : <WebView<unknown> key={generation} ref={web} testID="arena-webview" source={source}
      originWhitelist={['*']} onShouldStartLoadWithRequest={event => isArenaPage(event.url, false)}
      onMessage={event => { void receive(event.nativeEvent.data, event.nativeEvent.url); }}
      onLoadStart={() => { document.current++; }}
      onError={() => setFailure(true)} onHttpError={event => {
        if (isArenaPage(event.nativeEvent.url, false)) setFailure(true);
      }}
      onContentProcessDidTerminate={reload} onRenderProcessGone={reload}
      javaScriptCanOpenWindowsAutomatically={false} mixedContentMode="never"
      allowsLinkPreview={false} allowFileAccess={false} setSupportMultipleWindows={false}
      startInLoadingState renderLoading={() => <View style={[styles.loading, { backgroundColor: p.bg }]}><Label>正在打开竞技场…</Label></View>}
      style={{ backgroundColor: p.bg }} />}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  back: { alignItems: 'flex-start', paddingHorizontal: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
