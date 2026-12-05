import type { ReactNode } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Platform, StyleSheet, UIManager, View, useAnimatedValue } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Icon } from './icons';

export const EASE_OUT_EXPO = Easing.bezier(0.22, 1, 0.36, 1);
export const EASE_IN_OUT = Easing.bezier(0.4, 0, 0.2, 1);

const MAX_SEEN_ENTRANCES = 400;
const seenEntranceKeys = new Set<string>();
function rememberEntrance(key: string) {
  seenEntranceKeys.add(key);
  if (seenEntranceKeys.size > MAX_SEEN_ENTRANCES) {
    const oldest = seenEntranceKeys.values().next().value;
    if (oldest !== undefined) seenEntranceKeys.delete(oldest);
  }
}

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// Keep the first frame still until the native accessibility preference is known.
let cachedReduced = true;
const reducedListeners = new Set<() => void>();
let reducedSubscription: ReturnType<typeof AccessibilityInfo.addEventListener> | undefined;
function updateReduced(value: boolean) {
  if (value === cachedReduced) return;
  cachedReduced = value;
  for (const listener of reducedListeners) listener();
}
function subscribeReduced(listener: () => void) {
  reducedListeners.add(listener);
  if (reducedListeners.size === 1) {
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', updateReduced);
    reducedSubscription = sub;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (reducedSubscription === sub) updateReduced(value);
    }).catch(() => {});
  }
  return () => {
    reducedListeners.delete(listener);
    if (!reducedListeners.size) {
      reducedSubscription?.remove();
      reducedSubscription = undefined;
    }
  };
}

export function useReduceMotion() {
  return useSyncExternalStore(subscribeReduced, () => cachedReduced);
}

export function useSlideProgress(visible: boolean) {
  const reduced = useReduceMotion();
  const progress = useRef(new Animated.Value(visible && reduced ? 1 : 0)).current;
  useEffect(() => {
    const toValue = visible ? 1 : 0;
    if (reduced) { progress.setValue(toValue); return; }
    const animation = Animated.timing(progress, { toValue, duration: 220, easing: Easing.out(Easing.cubic),
      useNativeDriver: true, isInteraction: false });
    animation.start();
    return () => animation.stop();
  }, [progress, reduced, visible]);
  return progress;
}

export function PageTransition({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const progress = useSlideProgress(true);
  const usePageEffect = Platform.OS === 'ios' ? useLayoutEffect : useEffect;
  usePageEffect(() => {
    if (Platform.OS === 'ios' && !cachedReduced) progress.setValue(0);
    return () => { if (!cachedReduced) progress.setValue(0); };
  }, [progress]);
  // A prepared iOS page can become visible before its native animation reconnects.
  return <Animated.View style={[style, Platform.OS === 'ios' && cachedReduced ? { opacity: 1, transform: [{ translateY: 0 }] } : {
    opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.75, 1] }),
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }],
  }]}>{children}</Animated.View>;
}

export function animateExpand(reduced = cachedReduced) {
  if (reduced) return;
  LayoutAnimation.configureNext({
    duration: 240,
    create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
    update: { type: LayoutAnimation.Types.easeInEaseOut },
    delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
  });
}

export function AnimatedChevron({ expanded, size = 16, color }: { expanded: boolean; size?: number; color: string }) {
  const reduced = useReduceMotion();
  const progress = useAnimatedValue(expanded ? 1 : 0);
  const previous = useRef(expanded);
  useEffect(() => {
    const changed = previous.current !== expanded;
    previous.current = expanded;
    if (reduced) { progress.setValue(expanded ? 1 : 0); return; }
    if (!changed) return;
    const animation = Animated.timing(progress, {
      toValue: expanded ? 1 : 0, duration: 220, easing: Easing.out(Easing.cubic),
      useNativeDriver: true, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [expanded, progress, reduced]);
  const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon name="chevron-down" size={size} color={color} />
    </Animated.View>
  );
}

export function CollapsibleSection({ expanded, children, style }: {
  expanded: boolean; children: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReduceMotion();
  const anim = useRef(new Animated.Value(expanded ? 1 : 0)).current;
  const previous = useRef(expanded);
  useEffect(() => {
    const opening = expanded && !previous.current;
    previous.current = expanded;
    if (!opening || reduced) { anim.setValue(expanded ? 1 : 0); return; }
    anim.setValue(0);
    const animation = Animated.timing(anim, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [expanded, anim, reduced]);

  if (!expanded) return null;
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] });
  return (
    <Animated.View style={[style, { opacity: anim, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

export function StaggeredItem({ index, children, style }: {
  index: number; children: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReduceMotion();
  const anim = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  const entered = useRef(false);
  useEffect(() => {
    // Returning to a prepared tab reconnects its effects with the rows already expanded.
    const firstEntry = !entered.current;
    entered.current = true;
    if (!firstEntry || reduced) { anim.setValue(1); return; }
    const delay = Math.min(index * 5, 30);
    const timer = Animated.timing(anim, {
      toValue: 1,
      duration: 210,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    });
    timer.start();
    return () => timer.stop();
  }, [anim, index, reduced]);

  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  return (
    <Animated.View style={[style, { opacity: anim, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

export function CardEntrance({
  animKey,
  variant = 'card',
  delay = 0,
  children,
  style,
}: {
  animKey: string;
  variant?: 'card' | 'bubble' | 'fade';
  delay?: number;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReduceMotion();
  const shouldAnimate = useRef(!reduced && !seenEntranceKeys.has(animKey)).current;
  const anim = useRef(new Animated.Value(shouldAnimate ? 0 : 1)).current;

  useEffect(() => {
    if (!shouldAnimate) {
      anim.setValue(1);
      return;
    }
    if (reduced) {
      rememberEntrance(animKey);
      anim.setValue(1);
      return;
    }
    rememberEntrance(animKey);
    const duration = variant === 'card' ? 280 : variant === 'bubble' ? 230 : 210;
    const animation = Animated.timing(anim, {
      toValue: 1,
      duration,
      delay,
      easing: EASE_OUT_EXPO,
      useNativeDriver: true,
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [anim, animKey, delay, reduced, shouldAnimate, variant]);

  if (!shouldAnimate) return <View style={style}>{children}</View>;

  const translateY = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [variant === 'card' ? 12 : variant === 'bubble' ? 10 : 6, 0],
  });
  const transforms: Array<Record<string, Animated.AnimatedInterpolation<number>>> = [{ translateY }];
  if (variant !== 'fade') {
    transforms.push({
      scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }),
    });
  }

  return (
    <Animated.View style={[style, { opacity: anim, transform: transforms }]}>
      {children}
    </Animated.View>
  );
}

export function usePressScale(activeScale = 0.97) {
  const reduced = useReduceMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const onPressIn = useCallback(() => {
    if (reduced) return;
    Animated.spring(scale, {
      toValue: activeScale,
      speed: 42,
      bounciness: 2,
      useNativeDriver: true,
      isInteraction: false,
    }).start();
  }, [activeScale, reduced, scale]);
  const onPressOut = useCallback(() => {
    if (reduced) return;
    Animated.spring(scale, {
      toValue: 1,
      speed: 32,
      bounciness: 5,
      useNativeDriver: true,
      isInteraction: false,
    }).start();
  }, [reduced, scale]);
  return { scaleStyle: { transform: [{ scale }] }, onPressIn, onPressOut };
}

export function PulseDot({ color, active = true, size = 8 }: { color: string; active?: boolean; size?: number }) {
  const reduced = useReduceMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!active || reduced) { pulse.setValue(0); return; }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 1200, easing: Easing.out(Easing.quad), useNativeDriver: true, isInteraction: false }),
        Animated.timing(pulse, { toValue: 0, duration: 400, useNativeDriver: true, isInteraction: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, pulse, reduced]);

  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.1] });
  const opacity = pulse.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.55, 0.15, 0] });
  const wrap = size + 6;
  return (
    <View style={[styles.pulseWrap, { width: wrap, height: wrap }]}>
      {active && !reduced && (
        <Animated.View style={[styles.pulseRing, { width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity, transform: [{ scale }] }]} />
      )}
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </View>
  );
}

const styles = StyleSheet.create({
  pulseWrap: { alignItems: 'center', justifyContent: 'center' },
  pulseRing: { position: 'absolute' },
});
