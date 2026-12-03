import { CameraView } from 'expo-camera';
import { StyleSheet } from 'react-native';

export type PairCameraProps = { onRead: (link: string) => void; onError: () => void };

export function PairCamera({ onRead, onError }: PairCameraProps) {
  return <CameraView facing="back" style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
    onMountError={onError} onBarcodeScanned={({ data }) => onRead(data)} />;
}
