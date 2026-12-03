import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Platform, StyleSheet, UIManager, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Icon } from './icons';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

let cachedReduced = false;

export function useReduceMotion() {
  const [reduced, setReduced] = useState(cachedReduced);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      cachedReduced = value;
      if (active) setReduced(value);
    }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      cachedReduced = value;
      setReduced(value);
    });
    return () => { active = false; sub.remove(); };
  }, []);
  return reduced;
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
  const progress = useRef(new Animated.Value(expanded ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) { progress.setValue(expanded ? 1 : 0); return; }
    Animated.timing(progress, {
      toValue: expanded ? 1 : 0,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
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
  useEffect(() => {
    if (!expanded) { anim.setValue(0); return; }
    if (reduced) { anim.setValue(1); return; }
    anim.setValue(0);
    Animated.timing(anim, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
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
  useEffect(() => {
    if (reduced) { anim.setValue(1); return; }
    const delay = Math.min(index * 40, 220);
    const timer = Animated.timing(anim, {
      toValue: 1,
      duration: 210,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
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

export function PulseDot({ color, active = true, size = 8 }: { color: string; active?: boolean; size?: number }) {
  const reduced = useReduceMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!active || reduced) { pulse.setValue(0); return; }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 1200, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 400, useNativeDriver: true }),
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
