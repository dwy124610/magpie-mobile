import { useEffect, useMemo, useRef, useState } from 'react';
import { parsePairUri } from '@magpie-mobile/protocol';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useCameraPermissions } from 'expo-camera';
import { ClipboardPasteButton, getStringAsync, isPasteButtonAvailable } from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyIllustration } from './charts';
import { Icon } from './icons';
import { PairCamera } from './PairCamera';
import { describeRelay } from './transportPresentation';
import { BadgePill, Button, Card, Field, Label, usePalette } from './ui';

export function PairScreen({ initialLink, onBind, onCancel, onArena }: {
  initialLink: string; onBind: (uri: string) => Promise<void>; onCancel?: () => void; onArena?: () => void;
}) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [link, setLink] = useState(initialLink);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const readingCode = useRef(false);
  useEffect(() => { if (initialLink) setLink(initialLink); }, [initialLink]);
  const relayKind = useMemo(() => {
    try { return describeRelay(parsePairUri(link).relay).kind; }
    catch { return undefined; }
  }, [link]);

  async function bind(uri: string) {
    if (busy.current || !uri.trim()) return;
    busy.current = true;
    closeScanner();
    setWorking(true);
    setError('');
    try { await onBind(uri); setLink(''); }
    catch (err) { setError(err instanceof Error ? err.message : '没有完成绑定，请刷新电脑上的二维码再试'); }
    finally { setWorking(false); busy.current = false; }
  }
  async function scan() {
    if (permission?.granted || (permission?.canAskAgain !== false && (await requestPermission()).granted)) {
      readingCode.current = true;
      setError(''); setScanning(true);
    } else setError('相机尚未授权。你也可以粘贴配对链接完成绑定。');
  }
  function closeScanner() {
    readingCode.current = false;
    setScanning(false);
  }
  function acceptScannedLink(data: string) {
    if (!readingCode.current) return;
    try { parsePairUri(data); }
    catch {
      setError('请扫描电脑上「移动端操控」中的配对码。');
      return;
    }
    closeScanner();
    setLink(data.trim());
    setError('');
  }
  function acceptPastedLink(text: string) {
    if (busy.current) return;
    const value = text.trim();
    if (value.startsWith('magpie-mobile://pair?')) { setLink(value); setError(''); }
    else setError('剪贴板里没有 Magpie 配对链接');
  }
  async function paste() {
    try { acceptPastedLink(await getStringAsync()); }
    catch { setError('无法读取剪贴板，可以将链接直接贴到输入框。'); }
  }
  return <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.root}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.container, { paddingBottom: insets.bottom + 24 }]}>
      <View style={styles.hero}>
        <EmptyIllustration kind="pair" />
        <BadgePill icon="shield" label="AES-256-GCM 端到端加密" tone="success" style={{ alignSelf: 'center' }} />
        {relayKind && <View testID="pair-relay-kind" accessibilityLiveRegion="polite">
          <Label tone="primary">{relayKind === 'official' ? '将通过官方中继连接' : relayKind === 'lan' ? '将通过局域网连接' : '将通过自建中继连接'}</Label>
        </View>}
        <Label size={26} weight="bold" style={styles.center}>连接你的电脑</Label>
        <Label tone="muted" size={14} style={styles.center}>在电脑的 Magpie 侧边栏打开「移动端操控」，扫描配对二维码即可实时掌控。</Label>
      </View>
      <View style={styles.stepsRow}>
        {[
          { icon: 'laptop' as const, title: '打开侧边栏', desc: '移动端操控' },
          { icon: 'qr' as const, title: '扫一次性码', desc: '有效期以电脑为准' },
          { icon: 'shield' as const, title: '加密同步', desc: '仅本人可见' },
        ].map(step => (
          <View key={step.title} style={[styles.stepItem, { backgroundColor: p.surface, borderColor: p.border }]}>
            <View style={[styles.stepIcon, { backgroundColor: p.primarySoft }]}>
              <Icon name={step.icon} size={15} color={p.primary} />
            </View>
            <Label size={12} weight="bold">{step.title}</Label>
            <Label size={11} tone="muted">{step.desc}</Label>
          </View>
        ))}
      </View>
      <Card>
        {scanning ? <>
          <View style={[styles.camera, { borderColor: p.border }]}>
            <PairCamera onRead={acceptScannedLink}
              onError={() => { closeScanner(); setError('无法打开相机，请粘贴配对链接'); }} />
            <View pointerEvents="none" style={styles.scanFrame} />
          </View>
          {error ? <Label tone="danger" style={styles.message}>{error}</Label> : null}
          <Button label="关闭相机" variant="ghost" onPress={() => { closeScanner(); setError(''); }} />
        </> : <Button icon="qr" label="扫描配对二维码" disabled={working} onPress={() => void scan().catch(() => setError('无法打开相机，请粘贴配对链接'))} testID="pair-camera" />}
        {permission?.canAskAgain === false && !permission.granted ? <Button label="打开相机权限设置" variant="ghost" onPress={() => void Linking.openSettings()} /> : null}
      </Card>
      <Card>
        <View style={styles.cardHeader}>
          <View style={[styles.stepIcon, { backgroundColor: p.soft }]}>
            <Icon name="key" size={15} color={p.primary} />
          </View>
          <Label size={15} weight="bold">粘贴配对链接</Label>
        </View>
        <Field label="配对链接" value={link} onChangeText={setLink} placeholder="magpie-mobile://pair?…" secureTextEntry testID="pair-link" />
        {error && !scanning ? <Label tone="danger" style={styles.message}>{error}</Label> : null}
        <View style={styles.actions}>
          <View style={{ flex: 1 }} pointerEvents={working ? 'none' : 'auto'}>
            {isPasteButtonAvailable
              ? <ClipboardPasteButton acceptedContentTypes={['plain-text', 'url']} style={styles.pasteControl}
                backgroundColor={p.primarySoft} foregroundColor={p.primary} cornerStyle="medium" testID="pair-paste"
                onPress={data => { if (data.type === 'text') acceptPastedLink(data.text); }} />
              : <Button label="从剪贴板粘贴" variant="secondary" onPress={() => void paste()} disabled={working} testID="pair-paste" />}
          </View>
          <View style={{ flex: 1 }}><Button icon="check" label={working ? '正在绑定…' : '确认绑定'} onPress={() => void bind(link)} disabled={!link.trim() || working} testID="pair-submit" /></View>
        </View>
      </Card>
      {onCancel ? <Button label="返回" variant="ghost" onPress={onCancel} disabled={working} /> : null}
      {onArena ? <Button icon="sparkles" label="打开晋级场" variant="ghost" onPress={onArena} disabled={working} testID="pair-open-arena" /> : null}
    </ScrollView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  container: { paddingHorizontal: 16, paddingTop: 22, alignSelf: 'center', width: '100%', maxWidth: 530, gap: 14 },
  hero: { alignItems: 'center', gap: 8, marginBottom: 4 },
  center: { textAlign: 'center' },
  stepsRow: { flexDirection: 'row', gap: 8 },
  stepItem: { flex: 1, borderWidth: 1, borderRadius: 12, padding: 10, alignItems: 'center', gap: 4 },
  stepIcon: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  camera: { height: 234, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 12 },
  scanFrame: { width: 156, height: 156, borderWidth: 2, borderColor: '#FFFFFF', borderRadius: 16 },
  actions: { flexDirection: 'row', gap: 8 },
  pasteControl: { width: '100%', height: 44 },
  message: { paddingVertical: 3 },
});
