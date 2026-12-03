import { getRandomValues } from 'expo-crypto';
import type { RandomBytes } from '@magpie-mobile/protocol';

export const nativeRandom: RandomBytes = size => getRandomValues(new Uint8Array(size));
