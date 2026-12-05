import { memo } from 'react';
import { Image } from 'react-native';

const avatarSource = require('../../assets/bot-avatar.png');

export const BotAvatar = memo(function BotAvatar({ size = 28 }: { size?: number }) {
  return (
    <Image source={avatarSource} style={{ width: size, height: size, borderRadius: size / 2 }} resizeMode="cover" accessible={false} />
  );
});
