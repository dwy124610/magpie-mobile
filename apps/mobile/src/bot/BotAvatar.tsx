import { memo } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { usePalette } from '../ui';

const avatarSource = require('../../assets/bot-avatar.png');

export const BotAvatar = memo(function BotAvatar({ size = 28, halo = false }: { size?: number; halo?: boolean }) {
  const p = usePalette();
  const radius = size / 2;
  const img = (
    <View style={[styles.frame, { width: size, height: size, borderRadius: radius, borderColor: p.primarySoft, backgroundColor: '#102447' }]}>
      <Image source={avatarSource} style={{ width: size, height: size, borderRadius: radius }} resizeMode="cover" accessible={false} />
    </View>
  );
  if (!halo) return img;
  const outer = size + 12;
  return (
    <View style={[styles.halo, { width: outer, height: outer, borderRadius: outer / 2, backgroundColor: p.primarySoft }]}>
      {img}
    </View>
  );
});

const styles = StyleSheet.create({
  halo: { alignItems: 'center', justifyContent: 'center' },
  frame: { overflow: 'hidden', borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
