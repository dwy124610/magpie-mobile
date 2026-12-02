import type { ActionMethod, ActionParams } from '@magpie-mobile/protocol';
import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import type { ScreenProps } from '../screenProps';

/** Keep the snapshot authoritative and keep a failed form open for retry. */
export function useScreenAction(run: ScreenProps['run']) {
  const mounted = useRef(false);
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function execute<M extends ActionMethod>(title: string, method: M, params: ActionParams<M>) {
    if (locked.current || !mounted.current) return;
    locked.current = true;
    setPending(true);
    try {
      const result = await run(method, params);
      if (result.ok === false || (result.ok !== true && result.errorText)) {
        throw new Error('RPC rejected');
      }
      if (mounted.current) return result;
    } catch {
      // Don't echo host error text, which could include local configuration details.
      if (mounted.current) Alert.alert(title, 'Mac 未确认此操作，请检查连接或本机配置后重试。');
    } finally {
      locked.current = false;
      if (mounted.current) setPending(false);
    }
  }

  return { pending, execute };
}

export function shortProjectPath(value?: string) {
  if (!value || value.includes('://') || /[\r\n\t]/.test(value)) return '';
  return value.split(/[\\/]+/)
    .filter(part => part && part !== '.' && part !== '..' && part !== '~' && !/^[a-z]:$/i.test(part))
    .slice(-2).join('/');
}

export function compactCount(value: number) {
  for (const [scale, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']] as const) {
    if (value >= scale) return `${Number((value / scale).toFixed(1))}${suffix}`;
  }
  return String(value);
}

export function costLabel(value: number) {
  if (value > 0 && value < 0.0001) return '< $0.0001';
  return `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
}

export function durationLabel(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${Number((ms / 1000).toFixed(1))} s`;
}

export function dateTimeLabel(iso: string) {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
