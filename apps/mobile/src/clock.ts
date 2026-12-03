import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
let appStateSubscription: ReturnType<typeof AppState.addEventListener> | undefined;
const tick = () => { now = Date.now(); for (const listener of listeners) listener(); };
function updateTimer() {
  clearInterval(timer);
  timer = undefined;
  tick();
  if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') timer = setInterval(tick, 1_000);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    updateTimer();
    appStateSubscription = AppState.addEventListener('change', updateTimer);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      timer = undefined;
      appStateSubscription?.remove();
      appStateSubscription = undefined;
    }
  };
}

/** Only the label rerenders, and only when its displayed value changes. */
export function useClockValue<T extends string | boolean>(select: (now: number) => T): T {
  return useSyncExternalStore(subscribe, () => select(now));
}
