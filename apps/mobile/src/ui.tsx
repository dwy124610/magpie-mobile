import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  useColorScheme, useWindowDimensions,
} from 'react-native';
import type { KeyboardTypeOptions, StyleProp, TextStyle, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const light = {
  bg: '#F4F7FA', surface: '#FFFFFF', soft: '#EEF3F8', border: '#DCE4EF', text: '#121B2D', muted: '#52647D',
  primary: '#2159E5', onPrimary: '#FFFFFF', primarySoft: '#DAE8FE', success: '#077B59', successSoft: '#D8F9EB',
  warning: '#925204', warningSoft: '#FFF3D2', danger: '#C22D36', dangerSoft: '#FDE8EB', track: '#DFE6EF',
};
const dark: typeof light = {
  bg: '#0D1523', surface: '#151F2F', soft: '#1D2B3F', border: '#30425A', text: '#F0F5FD', muted: '#AEBCD0',
  primary: '#8CB3FF', onPrimary: '#0F2143', primarySoft: '#203B64', success: '#62DBAC', successSoft: '#153B34',
  warning: '#FFD478', warningSoft: '#44351C', danger: '#FFA0A6', dangerSoft: '#462936', track: '#243449',
};
export const usePalette = () => useColorScheme() === 'dark' ? dark : light;
export type Palette = typeof light;
type Tone = 'text' | 'muted' | 'primary' | 'success' | 'warning' | 'danger';

export function Label({ children, tone = 'text', size = 14, weight = 'normal', style, numberOfLines }: {
  children: ReactNode; tone?: Tone; size?: number; weight?: 'normal' | 'medium' | 'bold'; style?: StyleProp<TextStyle>; numberOfLines?: number;
}) {
  const p = usePalette();
  return <Text numberOfLines={numberOfLines} style={[{ color: p[tone], fontSize: size, fontWeight: weight === 'bold' ? '700' : weight === 'medium' ? '600' : '400' }, style]}>{children}</Text>;
}
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  return <View style={[styles.card, { backgroundColor: p.surface, borderColor: p.border }, style]}>{children}</View>;
}
export function Section({ title, action }: { title: string; action?: ReactNode }) {
  return <View style={styles.section}><Label weight="bold" size={17}>{title}</Label>{action}</View>;
}
interface Clickable { label: string; onPress?: () => void; disabled?: boolean; testID?: string }
export function Button({ label, onPress, variant = 'primary', disabled, testID }: Clickable & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost' }) {
  const p = usePalette();
  const color = variant === 'primary' ? p.onPrimary : variant === 'danger' ? p.danger : p.primary;
  const border = variant === 'primary' ? p.primary : variant === 'danger' ? p.danger : variant === 'ghost' ? 'transparent' : p.border;
  const background = variant === 'primary' ? p.primary : variant === 'ghost' ? 'transparent' : p.surface;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} testID={testID}
    style={({ pressed }) => [styles.button, { borderColor: border, backgroundColor: background, opacity: disabled ? 0.5 : pressed ? 0.75 : 1 }]}>
    <Label weight="medium" style={{ color, textAlign: 'center' }}>{label}</Label>
  </Pressable>;
}
export function Chip({ label, onPress, onLongPress, selected, tone = 'neutral', disabled, testID }: Clickable & {
  onLongPress?: () => void; selected?: boolean; tone?: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
}) {
  const p = usePalette();
  const foreground = selected ? p.onPrimary : tone === 'neutral' ? p.muted : p[tone];
  const background = selected ? p.primary : tone === 'neutral' ? p.surface : p[`${tone}Soft`];
  const pill = <View style={[styles.chip, { borderColor: tone === 'neutral' && !selected ? p.border : background, backgroundColor: background }]}>
    <Label weight="medium" size={12} style={{ color: foreground }}>{label}</Label>
  </View>;
  if (!onPress && !onLongPress) return pill;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
    onPress={onPress} onLongPress={onLongPress} disabled={disabled} style={({ pressed }) => ({ justifyContent: 'center', minHeight: 44, opacity: disabled ? 0.45 : pressed ? 0.75 : 1 })}>{pill}</Pressable>;
}
export function Segmented({ values, selected, onChange }: { values: readonly string[]; selected: string; onChange: (value: string) => void }) {
  const p = usePalette();
  return <View accessibilityRole="tablist" style={[styles.segment, { backgroundColor: p.track }]}>
    {values.map((value) => <Pressable key={value} accessibilityRole="tab" accessibilityLabel={value} accessibilityState={{ selected: selected === value }}
      onPress={() => onChange(value)} style={({ pressed }) => [styles.segmentItem, { backgroundColor: selected === value ? p.surface : 'transparent', opacity: pressed ? 0.7 : 1 }]}>
      <Label size={13} tone={selected === value ? 'text' : 'muted'} weight={selected === value ? 'medium' : 'normal'}>{value}</Label>
    </Pressable>)}
  </View>;
}
export function Field({ label, value, onChangeText, placeholder, secureTextEntry, multiline, keyboardType, testID }: {
  label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; secureTextEntry?: boolean;
  multiline?: boolean; keyboardType?: KeyboardTypeOptions; testID?: string;
}) {
  const p = usePalette();
  return <View style={{ gap: 5 }}>
    <Label size={13} weight="medium">{label}</Label>
    <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder}
      placeholderTextColor={p.muted} secureTextEntry={secureTextEntry} multiline={multiline} keyboardType={keyboardType}
      autoCorrect={false} autoCapitalize="none" style={[styles.input, { color: p.text, borderColor: p.border, backgroundColor: p.soft }, multiline && { minHeight: 82, textAlignVertical: 'top' }]} />
  </View>;
}
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return <Modal transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
    <KeyboardAvoidingView behavior="padding" style={styles.modal}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭抽屉" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: '#0D192866' }]} />
      <View accessibilityViewIsModal style={[styles.sheet, { maxHeight: height - insets.top - 24, backgroundColor: p.surface, paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={[styles.handle, { backgroundColor: p.track }]} />
        <View style={styles.sheetTitle}><Label size={18} weight="bold">{title}</Label><Chip label="完成" onPress={onClose} /></View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>{children}</ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}
const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 9 },
  section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 32 },
  button: { minHeight: 44, paddingHorizontal: 13, paddingVertical: 8, borderWidth: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  chip: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 20, minHeight: 26, paddingVertical: 4, paddingHorizontal: 10, justifyContent: 'center' },
  segment: { borderRadius: 24, padding: 3, flexDirection: 'row' },
  segmentItem: { flex: 1, minHeight: 39, justifyContent: 'center', alignItems: 'center', borderRadius: 20 },
  input: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, minHeight: 44, fontSize: 15 },
  modal: { flex: 1, justifyContent: 'flex-end' },
  sheet: { flexShrink: 1, paddingTop: 9, borderTopLeftRadius: 23, borderTopRightRadius: 23, overflow: 'hidden' },
  handle: { width: 40, height: 4, borderRadius: 3, alignSelf: 'center' },
  sheetTitle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, minHeight: 50 },
  sheetContent: { paddingHorizontal: 16, paddingBottom: 12, gap: 10 },
});
