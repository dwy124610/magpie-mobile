import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { getStringAsync } from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Field, Label, usePalette } from './ui';

export function PairScreen({ initialLink, onBind, onCancel }: { initialLink: string; onBind: (uri: string) => Promise<void>; onCancel?: () => void }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [link, setLink] = useState(initialLink);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  useEffect(() => { if (initialLink) setLink(initialLink); }, [initialLink]);

  async function bind(uri: string) {
    if (busy.current || !uri.trim()) return;
    busy.current = true;
    setScanning(false);
    setWorking(true);
    setError('');
    try { await onBind(uri); setLink(''); }
    catch (err) { setError(err instanceof Error ? err.message : '没有完成绑定，请刷新 Mac 上的二维码再试'); }
    finally { setWorking(false); busy.current = false; }
  }
  async function scan() {
    if (permission?.granted || (permission?.canAskAgain !== false && (await requestPermission()).granted)) {
      setError(''); setScanning(true);
    } else setError('相机尚未授权。你也可以粘贴配对链接完成绑定。');
  }
  async function paste() {
    try {
      const value = (await getStringAsync()).trim();
      if (value.startsWith('magpie-mobile://pair?')) { setLink(value); setError(''); }
      else setError('剪贴板里没有 Magpie 配对链接');
    } catch { setError('无法读取剪贴板，可以将链接直接贴到输入框。'); }
  }
  return <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.root}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.container, { paddingBottom: insets.bottom + 24 }]}>
      <View style={styles.intro}>
        <Label tone="primary" size={14} weight="bold">MAGPIE</Label>
        <Label size={28} weight="bold">连接你的 Mac</Label>
        <Label tone="muted" size={15}>在电脑的 Magpie 侧边栏打开「移动端绑定」，扫描配对二维码。</Label>
      </View>
      <Card>
        {scanning ? <>
          <View style={[styles.camera, { borderColor: p.border }]}>
            <CameraView barcodeScannerSettings={{ barcodeTypes: ['qr'] }} facing="back" style={StyleSheet.absoluteFill}
              onMountError={() => { setScanning(false); setError('无法打开相机，请粘贴配对链接'); }}
              onBarcodeScanned={({ data }) => void bind(data)} />
            <View pointerEvents="none" style={styles.scanFrame} />
          </View>
          <Button label="关闭相机" variant="ghost" onPress={() => setScanning(false)} />
        </> : <Button label="扫描配对二维码" disabled={working} onPress={() => void scan().catch(() => setError('无法打开相机，请粘贴配对链接'))} testID="pair-camera" />}
        {permission?.canAskAgain === false && !permission.granted ? <Button label="打开相机权限设置" variant="ghost" onPress={() => void Linking.openSettings()} /> : null}
      </Card>
      <Card>
        <Label size={16} weight="bold">粘贴配对链接</Label>
        <Field label="配对链接" value={link} onChangeText={setLink} placeholder="magpie-mobile://pair?…" secureTextEntry testID="pair-link" />
        {error ? <Label tone="danger" style={styles.message}>{error}</Label> : null}
        <View style={styles.actions}>
          <View style={{ flex: 1 }}><Button label="从剪贴板粘贴" variant="secondary" onPress={() => void paste()} disabled={working} testID="pair-paste" /></View>
          <View style={{ flex: 1 }}><Button label={working ? '正在绑定…' : '绑定 Mac'} onPress={() => void bind(link)} disabled={!link.trim() || working} testID="pair-submit" /></View>
        </View>
      </Card>
      {onCancel ? <Button label="返回" variant="ghost" onPress={onCancel} disabled={working} /> : null}
    </ScrollView>
  </KeyboardAvoidingView>;
}
const styles = StyleSheet.create({
  root: { flex: 1 }, container: { paddingHorizontal: 16, paddingTop: 34, alignSelf: 'center', width: '100%', maxWidth: 530, gap: 14 },
  intro: { gap: 8, marginBottom: 10 }, camera: { height: 234, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 12 },
  scanFrame: { width: 156, height: 156, borderWidth: 2, borderColor: '#FFFFFF', borderRadius: 14 },
  actions: { flexDirection: 'row', gap: 8 }, message: { paddingVertical: 3 },
});
