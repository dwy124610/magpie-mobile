import { requireNativeView } from 'expo';
import { StyleSheet } from 'react-native';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';
import type { PairCameraProps } from './PairCamera';

const Scanner = requireNativeView<ViewProps & {
  onScan: (event: NativeSyntheticEvent<{ data: string }>) => void;
  onCameraUnavailable: () => void;
}>('MagpieQr');

export function PairCamera({ onRead, onError }: PairCameraProps) {
  return <Scanner style={StyleSheet.absoluteFill} onScan={event => onRead(event.nativeEvent.data)} onCameraUnavailable={onError} />;
}
