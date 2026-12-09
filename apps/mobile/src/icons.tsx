import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';

export type IconName =
  | 'dashboard'
  | 'activity'
  | 'gauge'
  | 'layers'
  | 'laptop'
  | 'smartphone'
  | 'shield'
  | 'wifi'
  | 'wifi-off'
  | 'check'
  | 'check-circle'
  | 'alert'
  | 'clock'
  | 'zap'
  | 'scan'
  | 'trophy'
  | 'sparkles'
  | 'flame'
  | 'cpu'
  | 'brain'
  | 'git-branch'
  | 'folder'
  | 'mail'
  | 'key'
  | 'refresh'
  | 'calendar'
  | 'ticket'
  | 'sliders'
  | 'pen'
  | 'plus'
  | 'trash'
  | 'search'
  | 'filter'
  | 'chevron-down'
  | 'chevron-left'
  | 'chevron-right'
  | 'list'
  | 'grid'
  | 'qr'
  | 'unlink'
  | 'bookmark'
  | 'coins'
  | 'hash'
  | 'arrow-right'
  | 'terminal'
  | 'user'
  | 'users'
  | 'scale'
  | 'bar-chart'
  | 'pie-chart'
  | 'copy';

export const Icon = memo(function Icon({ name, size = 18, color = '#52647D', strokeWidth = 1.85 }: {
  name: IconName; size?: number; color?: string; strokeWidth?: number;
}) {
  const props = { stroke: color, strokeWidth, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      {name === 'dashboard' && <>
        <Rect x="3" y="3" width="7.5" height="7.5" rx="1.8" {...props} />
        <Rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8" {...props} />
        <Rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8" {...props} />
        <Rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8" {...props} />
      </>}
      {name === 'scan' && <>
        <Path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M7 12h10m-8-4v8m6-8v8" {...props} />
      </>}
      {name === 'trophy' && <>
        <Path d="M8 3h8v5a4 4 0 0 1-8 0V3zM8 5H4v2a4 4 0 0 0 4 4m8-6h4v2a4 4 0 0 1-4 4M12 12v6m-4 3h8m-6-3h4v3" {...props} />
      </>}
      {name === 'activity' && <Polyline points="22 12 18 12 15 20 9 4 6 12 2 12" {...props} />}
      {name === 'gauge' && <>
        <Path d="M12 14l4-4" {...props} />
        <Path d="M3.34 19a10 10 0 1 1 17.32 0" {...props} />
        <Circle cx="12" cy="14" r="1.5" fill={color} />
      </>}
      {name === 'layers' && <>
        <Path d="M12 2L2 7l10 5 10-5-10-5z" {...props} />
        <Path d="M2 12l10 5 10-5" {...props} />
        <Path d="M2 17l10 5 10-5" {...props} />
      </>}
      {name === 'laptop' && <>
        <Rect x="3" y="4" width="18" height="12" rx="2" {...props} />
        <Line x1="2" y1="20" x2="22" y2="20" {...props} />
      </>}
      {name === 'smartphone' && <>
        <Rect x="6" y="2" width="12" height="20" rx="2.5" {...props} />
        <Line x1="12" y1="18" x2="12.01" y2="18" {...props} />
      </>}
      {name === 'shield' && <>
        <Path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" {...props} />
        <Path d="m9 12 2 2 4-4" {...props} />
      </>}
      {name === 'wifi' && <>
        <Path d="M5 12.55a11 11 0 0 1 14.08 0" {...props} />
        <Path d="M1.42 9a16 16 0 0 1 21.16 0" {...props} />
        <Path d="M8.53 16.11a6 6 0 0 1 6.95 0" {...props} />
        <Circle cx="12" cy="19.5" r="1" fill={color} />
      </>}
      {name === 'wifi-off' && <>
        <Line x1="2" y1="2" x2="22" y2="22" {...props} />
        <Path d="M8.5 16.5a5 5 0 0 1 7 0" {...props} />
        <Path d="M2 8.82a15 15 0 0 1 4.17-2.65" {...props} />
        <Path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76" {...props} />
        <Circle cx="12" cy="19.5" r="1" fill={color} />
      </>}
      {name === 'check' && <Polyline points="20 6 9 17 4 12" {...props} />}
      {name === 'check-circle' && <>
        <Circle cx="12" cy="12" r="9.5" {...props} />
        <Path d="m8.5 12.5 2.5 2.5 4.8-5.5" {...props} />
      </>}
      {name === 'alert' && <>
        <Path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" {...props} />
        <Line x1="12" y1="9" x2="12" y2="13.5" {...props} />
        <Circle cx="12" cy="17" r="0.9" fill={color} />
      </>}
      {name === 'clock' && <>
        <Circle cx="12" cy="12" r="9.5" {...props} />
        <Polyline points="12 7 12 12 15.5 14" {...props} />
      </>}
      {name === 'zap' && <Path d="M13 2 3 14h8l-1 8 10-12h-8l1-8z" {...props} />}
      {name === 'sparkles' && <>
        <Path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z" {...props} />
        <Path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" {...props} />
      </>}
      {name === 'flame' && <Path d="M12 22c4.2 0 7-2.8 7-7 0-4.2-3.5-7.6-5.5-10.5-.5 2.5-2.2 4-3.5 4.5.3-1.8-.3-3.6-1.5-5C6.5 6.8 5 10.5 5 15c0 4.2 2.8 7 7 7z" {...props} />}
      {name === 'cpu' && <>
        <Rect x="5.5" y="5.5" width="13" height="13" rx="2.2" {...props} />
        <Rect x="9" y="9" width="6" height="6" rx="1" {...props} />
        <Line x1="9" y1="2" x2="9" y2="5.5" {...props} />
        <Line x1="15" y1="2" x2="15" y2="5.5" {...props} />
        <Line x1="9" y1="18.5" x2="9" y2="22" {...props} />
        <Line x1="15" y1="18.5" x2="15" y2="22" {...props} />
        <Line x1="2" y1="9" x2="5.5" y2="9" {...props} />
        <Line x1="2" y1="15" x2="5.5" y2="15" {...props} />
        <Line x1="18.5" y1="9" x2="22" y2="9" {...props} />
        <Line x1="18.5" y1="15" x2="22" y2="15" {...props} />
      </>}
      {name === 'brain' && <>
        <Path d="M9.5 4a3.5 3.5 0 0 0-3.3 4.6A3.2 3.2 0 0 0 5 14.5a3.5 3.5 0 0 0 4.5 4.9V4z" {...props} />
        <Path d="M14.5 4a3.5 3.5 0 0 1 3.3 4.6A3.2 3.2 0 0 1 19 14.5a3.5 3.5 0 0 1-4.5 4.9V4z" {...props} />
        <Line x1="12" y1="4" x2="12" y2="20" {...props} />
      </>}
      {name === 'git-branch' && <>
        <Circle cx="6" cy="6" r="2.5" {...props} />
        <Circle cx="6" cy="18" r="2.5" {...props} />
        <Circle cx="18" cy="9" r="2.5" {...props} />
        <Line x1="6" y1="8.5" x2="6" y2="15.5" {...props} />
        <Path d="M18 11.5c0 4-3 6.5-9.5 6.5" {...props} />
      </>}
      {name === 'folder' && <Path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" {...props} />}
      {name === 'mail' && <>
        <Rect x="3" y="5" width="18" height="14" rx="2.2" {...props} />
        <Polyline points="4 7 12 13 20 7" {...props} />
      </>}
      {name === 'key' && <>
        <Circle cx="7.5" cy="14.5" r="4" {...props} />
        <Path d="m10.5 11.5 9-9" {...props} />
        <Path d="m16 6 2.5 2.5" {...props} />
        <Path d="m18.5 3.5 2 2" {...props} />
      </>}
      {name === 'refresh' && <>
        <Path d="M21 12a9 9 0 0 1-15.36 6.36L3 16" {...props} />
        <Path d="M3 12a9 9 0 0 1 15.36-6.36L21 8" {...props} />
        <Polyline points="21 3 21 8 16 8" {...props} />
        <Polyline points="3 21 3 16 8 16" {...props} />
      </>}
      {name === 'calendar' && <>
        <Rect x="3" y="4.5" width="18" height="16.5" rx="2.2" {...props} />
        <Line x1="8" y1="2.5" x2="8" y2="6.5" {...props} />
        <Line x1="16" y1="2.5" x2="16" y2="6.5" {...props} />
        <Line x1="3" y1="9.5" x2="21" y2="9.5" {...props} />
        <Path d="m9.5 15 1.7 1.7 3.8-3.8" {...props} />
      </>}
      {name === 'ticket' && <>
        <Path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2.2a2 2 0 0 0 0 3.6V16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2.2a2 2 0 0 0 0-3.6V8z" {...props} />
        <Line x1="12" y1="6" x2="12" y2="18" strokeDasharray="2.5 2.5" {...props} />
      </>}
      {name === 'sliders' && <>
        <Line x1="4" y1="6" x2="20" y2="6" {...props} />
        <Line x1="4" y1="12" x2="20" y2="12" {...props} />
        <Line x1="4" y1="18" x2="20" y2="18" {...props} />
        <Circle cx="9" cy="6" r="2" fill={color} />
        <Circle cx="15" cy="12" r="2" fill={color} />
        <Circle cx="10" cy="18" r="2" fill={color} />
      </>}
      {name === 'pen' && <>
        <Path d="M12 20h9" {...props} />
        <Path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" {...props} />
      </>}
      {name === 'plus' && <>
        <Line x1="12" y1="5" x2="12" y2="19" {...props} />
        <Line x1="5" y1="12" x2="19" y2="12" {...props} />
      </>}
      {name === 'trash' && <>
        <Polyline points="3 6 5 6 21 6" {...props} />
        <Path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" {...props} />
        <Path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" {...props} />
      </>}
      {name === 'search' && <>
        <Circle cx="11" cy="11" r="7" {...props} />
        <Line x1="20" y1="20" x2="16.2" y2="16.2" {...props} />
      </>}
      {name === 'filter' && <Path d="M3 5h18l-6.8 7.6v5.2L9.8 20v-7.4L3 5z" {...props} />}
      {name === 'chevron-down' && <Polyline points="6 9 12 15 18 9" {...props} />}
      {name === 'chevron-right' && <Polyline points="9 6 15 12 9 18" {...props} />}
      {name === 'chevron-left' && <Polyline points="15 6 9 12 15 18" {...props} />}
      {name === 'list' && <>
        <Line x1="8" y1="6" x2="21" y2="6" {...props} />
        <Line x1="8" y1="12" x2="21" y2="12" {...props} />
        <Line x1="8" y1="18" x2="21" y2="18" {...props} />
        <Circle cx="4" cy="6" r="1" fill={color} />
        <Circle cx="4" cy="12" r="1" fill={color} />
        <Circle cx="4" cy="18" r="1" fill={color} />
      </>}
      {name === 'grid' && <>
        <Rect x="3" y="4" width="18" height="6.5" rx="1.5" {...props} />
        <Rect x="3" y="13.5" width="18" height="6.5" rx="1.5" {...props} />
      </>}
      {name === 'qr' && <>
        <Rect x="3" y="3" width="7" height="7" rx="1.4" {...props} />
        <Rect x="14" y="3" width="7" height="7" rx="1.4" {...props} />
        <Rect x="3" y="14" width="7" height="7" rx="1.4" {...props} />
        <Path d="M14 14h3v3h-3zM20 14v3h-3M14 20h6" {...props} />
      </>}
      {name === 'unlink' && <>
        <Path d="M10 13a5 5 0 0 0 7.54.54l2-2a5 5 0 0 0-7.07-7.07l-1.5 1.5" {...props} />
        <Path d="M14 11a5 5 0 0 0-7.54-.54l-2 2a5 5 0 0 0 7.07 7.07l1.5-1.5" {...props} />
        <Line x1="3" y1="3" x2="21" y2="21" {...props} />
      </>}
      {name === 'bookmark' && <Path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z" {...props} />}
      {name === 'coins' && <>
        <Circle cx="10" cy="10" r="6" {...props} />
        <Path d="M15.6 10.6a6 6 0 1 1-5 5" {...props} />
      </>}
      {name === 'hash' && <>
        <Line x1="4" y1="9" x2="20" y2="9" {...props} />
        <Line x1="4" y1="15" x2="20" y2="15" {...props} />
        <Line x1="10" y1="3" x2="8" y2="21" {...props} />
        <Line x1="16" y1="3" x2="14" y2="21" {...props} />
      </>}
      {name === 'arrow-right' && <>
        <Line x1="4" y1="12" x2="20" y2="12" {...props} />
        <Polyline points="14 6 20 12 14 18" {...props} />
      </>}
      {name === 'terminal' && <>
        <Rect x="3" y="4" width="18" height="16" rx="2.4" {...props} />
        <Polyline points="7.5 10 10.5 12.5 7.5 15" {...props} />
        <Line x1="12.5" y1="15" x2="16.5" y2="15" {...props} />
      </>}
      {name === 'user' && <>
        <Circle cx="12" cy="8" r="3.8" {...props} />
        <Path d="M5 20a7 7 0 0 1 14 0" {...props} />
      </>}
      {name === 'users' && <>
        <Circle cx="9" cy="6.5" r="3.5" {...props} />
        <Path d="M2.5 21v-2a5.5 5.5 0 0 1 5.5-5.5h2a5.5 5.5 0 0 1 5.5 5.5v2" {...props} />
        <Path d="M16 3a3.5 3.5 0 0 1 0 7M21.5 21v-2a5.5 5.5 0 0 0-3.8-5.2" {...props} />
      </>}
      {name === 'scale' && <>
        <Line x1="12" y1="3" x2="12" y2="20" {...props} />
        <Line x1="6" y1="20" x2="18" y2="20" {...props} />
        <Line x1="5" y1="7" x2="19" y2="7" {...props} />
        <Path d="M5 7 3 13h4L5 7zM19 7l-2 6h4l-2-6z" {...props} />
      </>}
      {name === 'bar-chart' && <>
        <Line x1="4" y1="20" x2="20" y2="20" {...props} />
        <Rect x="5.5" y="12" width="3" height="8" rx="1" {...props} />
        <Rect x="10.5" y="6" width="3" height="14" rx="1" {...props} />
        <Rect x="15.5" y="9.5" width="3" height="10.5" rx="1" {...props} />
      </>}
      {name === 'pie-chart' && <>
        <Circle cx="12" cy="12" r="9" {...props} />
        <Path d="M12 3v9h9" {...props} />
      </>}
      {name === 'copy' && <>
        <Rect x="9" y="9" width="11" height="11" rx="2" {...props} />
        <Path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" {...props} />
      </>}
    </Svg>
  );
});

const BRAND_STYLES: Array<{ match: RegExp; bg: string; fg: string; glyph?: string; icon?: IconName }> = [
  { match: /claude|anthropic/i, bg: '#D97757', fg: '#FFFFFF', glyph: 'C' },
  { match: /codex|openai|chatgpt/i, bg: '#10A37F', fg: '#FFFFFF', icon: 'terminal' },
  { match: /opencode/i, bg: '#4F46E5', fg: '#FFFFFF', glyph: 'OC' },
  { match: /antigravity|^agy$/i, bg: '#2563EB', fg: '#FFFFFF', icon: 'sparkles' },
  { match: /gemini|google|vertex/i, bg: '#1D4ED8', fg: '#FFFFFF', icon: 'sparkles' },
  { match: /commandcode|command code/i, bg: '#7C3AED', fg: '#FFFFFF', glyph: 'CC' },
  { match: /deepseek|^dsh$/i, bg: '#0284C7', fg: '#FFFFFF', glyph: 'DS' },
  { match: /cursor/i, bg: '#0F172A', fg: '#FFFFFF', glyph: 'Cu' },
  { match: /cline/i, bg: '#0D9488', fg: '#FFFFFF', glyph: 'Cl' },
  { match: /droid/i, bg: '#D97706', fg: '#FFFFFF', glyph: 'Dr' },
  { match: /grok|xai/i, bg: '#334155', fg: '#FFFFFF', glyph: 'X' },
  { match: /openrouter/i, bg: '#6366F1', fg: '#FFFFFF', icon: 'git-branch' },
  { match: /glm|zhipu|bigmodel/i, bg: '#0891B2', fg: '#FFFFFF', glyph: 'G' },
  { match: /kimi|moonshot/i, bg: '#0EA5E9', fg: '#FFFFFF', glyph: 'K' },
  { match: /qwen|dashscope/i, bg: '#6D28D9', fg: '#FFFFFF', glyph: 'Q' },
  { match: /minimax/i, bg: '#DB2777', fg: '#FFFFFF', glyph: 'M' },
  { match: /^pi$|^omp$/i, bg: '#9333EA', fg: '#FFFFFF', glyph: 'π' },
  { match: /key|api/i, bg: '#B45309', fg: '#FFFFFF', icon: 'key' },
];

const FALLBACK_COLORS = ['#2563EB', '#0D9488', '#7C3AED', '#D97706', '#059669', '#DB2777', '#4F46E5', '#0284C7'];

function hashIndex(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  return Math.abs(hash) % FALLBACK_COLORS.length;
}

export function brandColor(id: string, label = ''): string {
  const probe = `${id} ${label}`;
  return BRAND_STYLES.find(item => item.match.test(probe))?.bg ?? FALLBACK_COLORS[hashIndex(probe)]!;
}

export const BrandBadge = memo(function BrandBadge({ id, label, kind = 'provider', size = 34 }: {
  id: string; label?: string; kind?: 'agent' | 'provider' | 'account' | 'key'; size?: number;
}) {
  const probe = `${id} ${label ?? ''}`.trim();
  const matched: { bg: string; fg: string; glyph?: string; icon?: IconName } | undefined = kind === 'key'
    ? { bg: '#B45309', fg: '#FFFFFF', icon: 'key' }
    : kind === 'account'
      ? { bg: '#2159E5', fg: '#FFFFFF', icon: 'mail' }
      : BRAND_STYLES.find(item => item.match.test(probe));
  const bg = matched?.bg ?? FALLBACK_COLORS[hashIndex(probe || 'm')]!;
  const fg = matched?.fg ?? '#FFFFFF';
  const radius = Math.round(size * 0.3);
  const monogram = matched?.glyph ?? (label || id || '?').trim().slice(0, 2).toUpperCase();
  return (
    <View accessible={false} style={[styles.badge, { width: size, height: size, borderRadius: radius, backgroundColor: bg }]}>
      {matched?.icon ? (
        <Icon name={matched.icon} size={Math.round(size * 0.54)} color={fg} strokeWidth={2} />
      ) : (
        <Text style={[styles.glyph, { color: fg, fontSize: monogram.length > 1 ? Math.round(size * 0.36) : Math.round(size * 0.46) }]}>
          {monogram}
        </Text>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  badge: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  glyph: { fontWeight: '700', letterSpacing: -0.4 },
});
