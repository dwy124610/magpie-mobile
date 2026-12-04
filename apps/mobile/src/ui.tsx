import { memo, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  Animated, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  useColorScheme, useWindowDimensions,
} from 'react-native';
import type { KeyboardTypeOptions, StyleProp, TextStyle, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from './icons';
import type { IconName } from './icons';
import { useReduceMotion, useSlideProgress } from './motion';

const light = {
  bg: '#F4F7FA', surface: '#FFFFFF', soft: '#EEF3F8', border: '#DCE4EF', text: '#121B2D', muted: '#52647D',
  primary: '#2159E5', onPrimary: '#FFFFFF', primarySoft: '#DAE8FE', success: '#077B59', successSoft: '#D8F9EB',
  warning: '#925204', warningSoft: '#FFF3D2', danger: '#C22D36', dangerSoft: '#FDE8EB', track: '#DFE6EF',
  chart: ['#2159E5', '#7C3AED', '#059669', '#D97706', '#0EA5E9', '#DB2777'] as readonly string[],
};
const dark: typeof light = {
  bg: '#0D1523', surface: '#151F2F', soft: '#1D2B3F', border: '#30425A', text: '#F0F5FD', muted: '#AEBCD0',
  primary: '#8CB3FF', onPrimary: '#0F2143', primarySoft: '#203B64', success: '#62DBAC', successSoft: '#153B34',
  warning: '#FFD478', warningSoft: '#44351C', danger: '#FFA0A6', dangerSoft: '#462936', track: '#243449',
  chart: ['#60A5FA', '#A78BFA', '#34D399', '#FBBF24', '#38BDF8', '#F472B6'] as readonly string[],
};
export const usePalette = () => useColorScheme() === 'dark' ? dark : light;
export type Palette = typeof light;
export type Tone = 'text' | 'muted' | 'primary' | 'success' | 'warning' | 'danger';

export function Label({ children, tone = 'text', size = 14, weight = 'normal', style, numberOfLines }: {
  children: ReactNode; tone?: Tone; size?: number; weight?: 'normal' | 'medium' | 'bold'; style?: StyleProp<TextStyle>; numberOfLines?: number;
}) {
  const p = usePalette();
  return <Text numberOfLines={numberOfLines} style={[{ color: p[tone], fontSize: size, fontWeight: weight === 'bold' ? '700' : weight === 'medium' ? '600' : '400' }, style]}>{children}</Text>;
}

export function Card({ children, style, renderToHardwareTextureAndroid }: { children: ReactNode; style?: StyleProp<ViewStyle>; renderToHardwareTextureAndroid?: boolean }) {
  const p = usePalette();
  const isDark = p.bg === dark.bg;
  return (
    <View renderToHardwareTextureAndroid={renderToHardwareTextureAndroid} style={[styles.card, { backgroundColor: p.surface, borderColor: p.border }, !isDark && styles.cardShadow, style]}>
      {children}
    </View>
  );
}

export function Section({ title, subtitle, icon, action }: {
  title: string; subtitle?: string; icon?: IconName; action?: ReactNode;
}) {
  const p = usePalette();
  return (
    <View style={styles.section}>
      <View style={styles.sectionLeft}>
        {icon && (
          <View style={[styles.sectionIcon, { backgroundColor: p.primarySoft }]}>
            <Icon name={icon} size={14} color={p.primary} />
          </View>
        )}
        <View style={styles.sectionCopy}>
          <Label weight="bold" size={16}>{title}</Label>
          {!!subtitle && <Label size={12} tone="muted">{subtitle}</Label>}
        </View>
      </View>
      {action}
    </View>
  );
}

export function StatTile({ icon, label, value, sub, tone = 'primary', right, style }: {
  icon: IconName; label: string; value: string; sub?: string; tone?: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
  right?: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  const p = usePalette();
  const accent = tone === 'neutral' ? p.muted : p[tone];
  const bg = tone === 'neutral' ? p.soft : p[`${tone}Soft`];
  const isDark = p.bg === dark.bg;
  return (
    <View style={[styles.statTile, { backgroundColor: p.surface, borderColor: p.border }, !isDark && styles.cardShadow, style]}>
      <View style={styles.statTop}>
        <View style={[styles.statIcon, { backgroundColor: bg }]}>
          <Icon name={icon} size={14} color={accent} />
        </View>
        <Label size={12} tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>{label}</Label>
      </View>
      <View style={styles.statBottom}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Label size={18} weight="bold" numberOfLines={1} tone={tone === 'neutral' ? 'text' : tone}>{value}</Label>
          {!!sub && <Label size={12} tone="muted" numberOfLines={1}>{sub}</Label>}
        </View>
        {right}
      </View>
    </View>
  );
}

export const BadgePill = memo(function BadgePill({ label, icon, tone = 'neutral', surfaceBg, style }: {
  label: string; icon?: IconName; tone?: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
  surfaceBg?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const p = usePalette();
  const fg = tone === 'neutral' ? p.muted : p[tone];
  const bg = surfaceBg ? p.surface : tone === 'neutral' ? p.soft : p[`${tone}Soft`];
  const border = surfaceBg ? (tone === 'neutral' ? p.border : p[tone]) : 'transparent';
  return (
    <View style={[styles.badgePill, { backgroundColor: bg, borderColor: border, borderWidth: surfaceBg ? StyleSheet.hairlineWidth : 0 }, style]}>
      {icon && <Icon name={icon} size={12} color={fg} strokeWidth={2} />}
      <Label size={12} weight="medium" numberOfLines={1} style={{ color: fg, flexShrink: 1 }}>{label}</Label>
    </View>
  );
});

interface Clickable { label: string; icon?: IconName; onPress?: () => void; disabled?: boolean; testID?: string }
export function Button({ label, icon, onPress, variant = 'primary', disabled, testID }: Clickable & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost' }) {
  const p = usePalette();
  const color = variant === 'primary' ? p.onPrimary : variant === 'danger' ? p.danger : p.primary;
  const border = variant === 'primary' ? p.primary : variant === 'danger' ? p.danger : variant === 'ghost' ? 'transparent' : p.border;
  const background = variant === 'primary' ? p.primary : variant === 'ghost' ? 'transparent' : p.surface;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} testID={testID}
      style={({ pressed }) => [styles.button, { borderColor: border, backgroundColor: background, opacity: disabled ? 0.5 : pressed ? 0.75 : 1 }]}>
      {icon && <Icon name={icon} size={15} color={color} />}
      <Label weight="medium" style={{ color, textAlign: 'center' }}>{label}</Label>
    </Pressable>
  );
}

export function Chip({ label, displayLabel, icon, onPress, onLongPress, selected, tone = 'neutral', disabled, testID }: Clickable & {
  displayLabel?: string; onLongPress?: () => void; selected?: boolean; tone?: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
}) {
  const p = usePalette();
  const foreground = selected ? p.onPrimary : tone === 'neutral' ? p.muted : p[tone];
  const background = selected ? p.primary : tone === 'neutral' ? p.surface : p[`${tone}Soft`];
  const pill = (
    <View style={[styles.chip, { borderColor: tone === 'neutral' && !selected ? p.border : background, backgroundColor: background }]}>
      {icon && <Icon name={icon} size={14} color={foreground} strokeWidth={2} />}
      <Label weight="medium" size={13} style={{ color: foreground, lineHeight: 18 }}>{displayLabel ?? label}</Label>
    </View>
  );
  if (!onPress && !onLongPress) return pill;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
      hitSlop={Platform.OS === 'android' ? { top: 7, bottom: 7, left: 6, right: 6 } : { top: 5, bottom: 5, left: 4, right: 4 }}
      onPress={onPress} onLongPress={onLongPress} disabled={disabled}
      style={({ pressed }) => ({
        alignSelf: 'flex-start',
        opacity: disabled ? 0.45 : pressed ? 0.72 : 1,
      })}>
      {pill}
    </Pressable>
  );
}

export function Segmented({ values, selected, onChange }: { values: readonly string[]; selected: string; onChange: (value: string) => void }) {
  const p = usePalette();
  return (
    <View accessibilityRole="tablist" style={[styles.segment, { backgroundColor: p.track }]}>
      {values.map((value) => (
        <Pressable key={value} accessibilityRole="tab" accessibilityLabel={value} accessibilityState={{ selected: selected === value }}
          onPress={() => onChange(value)}
          style={({ pressed }) => [styles.segmentItem, { backgroundColor: selected === value ? p.surface : 'transparent', opacity: pressed ? 0.7 : 1 }]}>
          <Label size={13} tone={selected === value ? 'text' : 'muted'} weight={selected === value ? 'medium' : 'normal'}>{value}</Label>
        </Pressable>
      ))}
    </View>
  );
}

export function Field({ label, value, onChangeText, placeholder, secureTextEntry, multiline, keyboardType, testID }: {
  label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; secureTextEntry?: boolean;
  multiline?: boolean; keyboardType?: KeyboardTypeOptions; testID?: string;
}) {
  const p = usePalette();
  return (
    <View style={{ gap: 5 }}>
      <Label size={13} weight="medium">{label}</Label>
      <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder}
        placeholderTextColor={p.muted} secureTextEntry={secureTextEntry} multiline={multiline} keyboardType={keyboardType}
        autoCorrect={false} autoCapitalize="none"
        style={[styles.input, { color: p.text, borderColor: p.border, backgroundColor: p.soft }, multiline && { minHeight: 82, textAlignVertical: 'top' }]} />
    </View>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const progress = useSlideProgress(true);
  const reduced = useReduceMotion();
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    if (reduced) return onClose();
    closing.current = true;
    Animated.timing(progress, { toValue: 0, duration: 220, useNativeDriver: true, isInteraction: false }).start(({ finished }) => {
      closing.current = false;
      if (finished) { onClose(); progress.setValue(1); }
    });
  };
  return (
    <Modal transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={styles.modal}>
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: progress, backgroundColor: '#0D192866' }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭抽屉" onPress={close} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View accessibilityViewIsModal style={[styles.sheet, { opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }],
          maxHeight: height - insets.top - 24, backgroundColor: p.surface, paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View style={[styles.handle, { backgroundColor: p.track }]} />
          <View style={styles.sheetTitle}><Label size={18} weight="bold">{title}</Label><Chip label="完成" onPress={close} /></View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>{children}</ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 15, padding: 14, gap: 10 },
  cardShadow: Platform.select({
    ios: { shadowColor: '#121B2D', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.05, shadowRadius: 8 },
    android: { elevation: 1 },
    default: {},
  }),
  section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 34 },
  sectionLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  sectionIcon: { width: 26, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  sectionCopy: { gap: 1, flexShrink: 1 },
  statTile: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 14, padding: 12, gap: 7 },
  statTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statIcon: { width: 24, height: 24, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  statBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  badgePill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 12, alignSelf: 'flex-start', maxWidth: '100%' },
  button: { flexDirection: 'row', gap: 6, minHeight: Platform.OS === 'android' ? 48 : 44, paddingHorizontal: 13, paddingVertical: 8, borderWidth: 1, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5.5, alignSelf: 'flex-start', borderWidth: 1, borderRadius: 18, minHeight: 34, paddingVertical: 6, paddingHorizontal: 12, justifyContent: 'center' },
  segment: { borderRadius: 24, padding: 3, flexDirection: 'row' },
  segmentItem: { flex: 1, minHeight: 38, justifyContent: 'center', alignItems: 'center', borderRadius: 20 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 9, minHeight: Platform.OS === 'android' ? 48 : 44, fontSize: 15 },
  modal: { flex: 1, justifyContent: 'flex-end' },
  sheet: { flexShrink: 1, paddingTop: 9, borderTopLeftRadius: 23, borderTopRightRadius: 23, overflow: 'hidden' },
  handle: { width: 40, height: 4, borderRadius: 3, alignSelf: 'center' },
  sheetTitle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, minHeight: 50 },
  sheetContent: { paddingHorizontal: 16, paddingBottom: 12, gap: 10 },
});
