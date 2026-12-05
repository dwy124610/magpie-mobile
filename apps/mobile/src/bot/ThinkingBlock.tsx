import { memo, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { BotChatRun } from '@magpie-mobile/protocol';
import { Icon } from '../icons';
import { AnimatedChevron, CollapsibleSection, PulseDot, animateExpand, useReduceMotion } from '../motion';
import { Label, usePalette } from '../ui';
import { MarkdownView } from './MarkdownView';

const STEP_STATUS_TEXT = {
  planned: '待处理',
  running: '进行中',
  waiting: '待确认',
  done: '已完成',
  failed: '未完成',
  stopped: '已停止',
} as const;

export const ThinkingBlock = memo(function ThinkingBlock({
  thinking,
  thinkingMs,
  steps,
  state,
  hasAnswer,
}: {
  thinking?: string;
  thinkingMs?: number;
  steps: BotChatRun['steps'];
  state: BotChatRun['state'];
  hasAnswer: boolean;
}) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const hasThinkingText = Boolean(thinking?.trim());
  const hasSteps = steps.length > 0;
  const active = state === 'running' && !hasAnswer;
  const waiting = state === 'waiting';

  // DeepSeek / Chatbox behavior: expanded while actively thinking before answer starts,
  // auto-collapses once final answer streams or for completed history, unless manually toggled.
  const [open, setOpen] = useState(active);
  const userToggled = useRef(false);
  const startedAt = useRef<number | undefined>(active ? Date.now() : undefined);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (active && startedAt.current === undefined) startedAt.current = Date.now();
    if (!userToggled.current) {
      if (active) {
        setOpen(prev => {
          if (!prev) animateExpand(reduced);
          return true;
        });
      } else if (hasAnswer || state !== 'running') {
        setOpen(prev => {
          if (prev) animateExpand(reduced);
          return false;
        });
      }
    }
  }, [active, hasAnswer, reduced, state]);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick(v => v + 1), 1000);
    return () => clearInterval(id);
  }, [active]);

  if (!hasThinkingText && !hasSteps && !active) return null;

  const liveMs = thinkingMs !== undefined
    ? thinkingMs
    : active && startedAt.current !== undefined
      ? Date.now() - startedAt.current
      : undefined;
  const seconds = liveMs !== undefined && liveMs > 0 ? Math.max(1, Math.round(liveMs / 1000)) : undefined;
  const runningStep = [...steps].reverse().find(step => step.state === 'running');
  const doneSteps = steps.filter(step => step.state === 'done').length;

  let title: string;
  if (active) {
    title = runningStep
      ? `${runningStep.label}…`
      : seconds !== undefined ? `正在深度思考（${seconds} 秒）…` : '正在深度思考…';
  } else if (waiting) {
    title = '等待确认卡片上的操作';
  } else if (state === 'stopped' && !hasAnswer) {
    title = '思考已停止';
  } else if (hasThinkingText) {
    title = seconds !== undefined ? `已深度思考（用时 ${seconds} 秒）` : '已深度思考';
  } else {
    title = `已完成排查（${doneSteps}/${steps.length} 步${seconds !== undefined ? ` · ${seconds} 秒` : ''}）`;
  }

  const canExpand = hasThinkingText || hasSteps;
  const toggle = () => {
    if (!canExpand) return;
    userToggled.current = true;
    animateExpand(reduced);
    setOpen(current => !current);
  };

  return (
    <View style={styles.root}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        testID="bot-task-steps"
        disabled={!canExpand}
        onPress={toggle}
        style={({ pressed }) => [
          styles.header,
          {
            backgroundColor: active ? p.primarySoft : p.soft,
            borderColor: active ? p.primary : p.border,
            opacity: pressed && canExpand ? 0.72 : 1,
          },
        ]}
      >
        <View style={styles.headerLeft}>
          {active ? (
            <PulseDot color={p.primary} active size={7} />
          ) : (
            <Icon
              name="brain"
              size={14}
              color={state === 'stopped' && !hasAnswer ? p.muted : waiting ? p.warning : p.primary}
            />
          )}
          <Label
            size={13}
            weight="medium"
            tone={active ? 'primary' : waiting ? 'warning' : 'muted'}
            numberOfLines={1}
            style={styles.title}
          >
            {title}
          </Label>
        </View>
        {canExpand && <AnimatedChevron expanded={open} size={14} color={active ? p.primary : p.muted} />}
      </Pressable>

      <CollapsibleSection expanded={open && canExpand} style={[styles.body, { borderLeftColor: p.border }]}>
        {hasSteps && (
          <View style={styles.stepsList}>
            {steps.map((step, index) => {
              const isRunning = step.state === 'running';
              const isDone = step.state === 'done';
              const isFailed = step.state === 'failed';
              const isWait = step.state === 'waiting';
              return (
                <View key={`${index}:${step.label}`} style={styles.stepRow}>
                  <View style={styles.stepDotSlot}>
                    {isRunning ? (
                      <PulseDot color={p.primary} active size={6} />
                    ) : isDone ? (
                      <Icon name="check" size={12} color={p.success} strokeWidth={2.3} />
                    ) : isFailed ? (
                      <Icon name="alert" size={12} color={p.danger} />
                    ) : (
                      <View style={[styles.stepDot, { backgroundColor: isWait ? p.warning : p.muted }]} />
                    )}
                  </View>
                  <Label
                    size={12.5}
                    tone={isFailed ? 'danger' : isRunning ? 'primary' : 'muted'}
                    style={styles.stepLabel}
                  >
                    {step.label}
                    {step.detail ? ` · ${step.detail}` : ''}
                  </Label>
                  {!isDone && !isRunning && (
                    <Label size={12} tone={isFailed ? 'danger' : isWait ? 'warning' : 'muted'}>
                      {STEP_STATUS_TEXT[step.state]}
                    </Label>
                  )}
                </View>
              );
            })}
          </View>
        )}
        {hasThinkingText && (
          <MarkdownView content={thinking!} compact streaming={active} tone="muted" />
        )}
      </CollapsibleSection>
    </View>
  );
});

const styles = StyleSheet.create({
  root: { gap: 8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minHeight: 36,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 },
  title: { flexShrink: 1 },
  body: {
    marginLeft: 9,
    paddingLeft: 12,
    borderLeftWidth: 2,
    gap: 8,
    paddingVertical: 2,
  },
  stepsList: { gap: 5 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepDotSlot: { width: 14, alignItems: 'center', justifyContent: 'center' },
  stepDot: { width: 5, height: 5, borderRadius: 2.5 },
  stepLabel: { flex: 1 },
});
