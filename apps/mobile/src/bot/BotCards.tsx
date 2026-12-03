import { useState } from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import type { BotCard, BotMessage, BotMutation, BotQuickAction, BotWindow } from '@magpie-mobile/protocol';
import { Label, Button, BadgePill, Card, usePalette } from '../ui';
import { dateTimeLabel } from '../screens/screenHelpers';
import { useClockValue } from '../clock';

type RowProps = { label: string; value: string; secondary?: string };
function Row({ label, value, secondary }: RowProps) {
  const p = usePalette();
  return <View style={[styles.field, { borderColor: p.border }]}>
    <Label size={13} tone="muted">{label}</Label>
    <Label weight="medium">{value}</Label>
    {secondary ? <Label size={12} tone="muted">{secondary}</Label> : null}
  </View>;
}

const changeStatus: Record<BotMutation['status'], string> = {
  working: '正在办理', applied: '已办理', pending_confirm: '待确认', confirmed: '已确认', cancelled: '已取消',
  expired: '确认已到期', failed: '办理未完成',
};
type Callbacks = {
  canRun: boolean;
  pending: boolean;
  quick: (action: BotQuickAction, window?: string) => void;
  confirm: (id: string, decision: 'confirm' | 'cancel') => void;
  choose?: { action: BotQuickAction; windows: BotWindow[] };
  cancelChoice: () => void;
};

function Cooldown({ until }: { until: string }) {
  const text = useClockValue(now => {
    const seconds = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
    const minutes = Math.floor(seconds / 60);
    return seconds ? `剩余 ${minutes ? `${minutes} 分 ` : ''}${seconds % 60} 秒` : '已到预计恢复时间';
  });
  return <Label size={12} tone="warning">{text}</Label>;
}

function Mutation({ card, canRun, pending, confirm, quick }: Callbacks & { card: BotMutation }) {
  const approvalId = card.approvalId;
  return <View style={styles.stack}>
    <Label weight="bold" size={16}>{card.title}</Label>
    <Label tone={card.status === 'failed' ? 'danger' : card.status === 'applied' || card.status === 'confirmed' ? 'success' : 'muted'}>
      {changeStatus[card.status]}
    </Label>
    {card.diffs.map((diff, index) => <Row key={index} label={diff.label} value={`${diff.before} → ${diff.after}`} />)}
    {card.errorText ? <Label tone="danger">{card.errorText}</Label> : null}
    {card.status === 'pending_confirm' && approvalId && card.confirmLabel && (
      <>
        <Label size={12} tone="muted">{card.expiresAt ? `确认截止 ${dateTimeLabel(card.expiresAt)}` : ''}</Label>
        <View style={styles.actions}>
          <Button label={card.confirmLabel} variant="danger" testID="bot-confirm" disabled={!canRun || pending}
            onPress={() => confirm(approvalId, 'confirm')} />
          <Button label="取消" variant="secondary" testID="bot-cancel-confirm" disabled={!canRun || pending} onPress={() => confirm(approvalId, 'cancel')} />
        </View>
      </>
    )}
    {card.actions?.map(action => <Button key={action.id} label={action.label} variant="secondary" disabled={!canRun || pending} onPress={() => quick(action)} />)}
  </View>;
}

function CardContents({ card, ...callbacks }: Callbacks & { card: Exclude<BotCard, { cardType: 'mutation' }> }) {
  const [details, setDetails] = useState(false);
  let summary: ReactNode;
  let rest: ReactNode;
  let actions: BotQuickAction[] = [];
  const rendering = (item: BotQuickAction, priority: boolean) => <Button key={item.id} label={item.label} testID={`bot-action-${item.id}`}
    variant={item.kind === 'rpc' && item.tone === 'danger' ? 'danger' : priority ? 'primary' : 'secondary'}
    disabled={callbacks.pending || !callbacks.canRun && item.kind !== 'navigate'} onPress={() => callbacks.quick(item)} />;
  if (card.cardType === 'alert') {
    const text = { active: '', handled: '已处理', recovered: '已恢复' }[card.status];
    summary = <>
      <Label>{card.summary}</Label>
      {text ? <Label size={13} tone="success">{text}</Label> : null}
      {card.metrics?.[0] ? <Row {...card.metrics[0]} /> : null}
      {card.status === 'active' && card.until ? <Cooldown until={card.until} /> : null}
    </>;
    rest = card.metrics && card.metrics.length > 1 ? card.metrics.slice(1).map((metric, i) => <Row key={i} {...metric} />) : null;
    actions = card.actions;
  } else if (card.cardType === 'insight') {
    const [first, ...following] = card.sections;
    summary = first ? <View style={styles.stack}>
      <Label weight="medium">{first.heading}</Label>
      {first.rows.slice(0, 3).map((row, i) => <Row key={i} label={row.label} value={row.value} secondary={row.subtext} />)}
    </View> : null;
    rest = following.length || (first?.rows.length ?? 0) > 3 ? <>
      {first?.rows.slice(3).map((row, i) => <Row key={i} label={row.label} value={row.value} secondary={row.subtext} />)}
      {following.map((section, i) => <View style={styles.stack} key={i}>
        <Label weight="medium">{section.heading}</Label>
        {section.rows.map((row, j) => <Row key={j} label={row.label} value={row.value} secondary={row.subtext} />)}
      </View>)}
    </> : null;
    actions = card.actions ?? [];
  } else if (card.cardType === 'speed_rank') {
    const success = card.items.filter(item => item.ok);
    const failure = card.items.filter(item => !item.ok);
    const speed = (item: typeof card.items[number]) => <Row key={`${item.accountPin}:${item.model}`}
      label={item.displayLabel} value={item.ok ? `${item.latencyMs} ms${item.fastest ? ' · 该模型最快' : ''}` : item.errorText} secondary={item.model} />;
    summary = <>
      <Label size={13} tone="muted">{card.testedAt ? `测于 ${dateTimeLabel(card.testedAt)}` : '暂无历史测速。'}</Label>
      {success.slice(0, 3).map(speed)}
      {failure.length > 0 ? <Label weight="medium">{failure.length} 个账号测速未完成</Label> : null}
      {failure.length > 0 && !success.length ? speed(failure[0]!) : null}
    </>;
    const extraFailures = failure.slice(success.length ? 0 : 1);
    rest = success.length > 3 || extraFailures.length ? <>
      {success.slice(3).map(speed)}
      {extraFailures.length ? <Label weight="medium" tone="warning">未完成</Label> : null}
      {extraFailures.map(speed)}
    </> : null;
    actions = card.actions;
  } else {
    const [first, ...other] = card.items;
    summary = <>
      <Label>{card.scoreSummary}</Label>
      {first && <Row label={first.problem} value={first.suggestion} secondary={first.benefit} />}
    </>;
    rest = other.length ? other.map(item => <View key={item.id} style={styles.stack}>
      <Row label={item.problem} value={item.suggestion} secondary={item.benefit} />
      {item.applyAction ? rendering(item.applyAction, false) : null}
    </View>) : null;
    actions = [...(first?.applyAction ? [first.applyAction] : []), ...(card.actions ?? [])];
  }

  const [primary, ...other] = actions;
  return <View style={styles.stack}>
    <Label size={16} weight="bold" tone={card.cardType === 'alert' && card.status === 'active' && card.severity !== 'info' ? card.severity : 'text'}>{card.title}</Label>
    {summary}
    {primary && rendering(primary, true)}
    {(rest || other.length > 0) ? <Button label={details ? '收起详情' : card.cardType === 'alert' && other.length ? '详情与更多操作' : '查看详情'}
      variant="ghost" testID="bot-card-details" onPress={() => setDetails(current => !current)} /> : null}
    {details ? <>{rest}{other.map(action => rendering(action, false))}</> : null}
  </View>;
}

export function BotMessageView({ message, error, ...callbacks }: Callbacks & { message: BotMessage; error?: string }) {
  const p = usePalette();
  const card = message.card;
  return <Card style={message.role === 'user' ? { marginLeft: 30, backgroundColor: p.primarySoft, borderColor: p.primarySoft } : undefined}>
    <View style={styles.stack} testID={`bot-message-${message.id}`}>
      {message.text ? <Label tone={message.status === 'failed' ? 'danger' : 'text'}>{message.text}</Label> : null}
      {message.status === 'working' && !message.text && message.effect?.status !== 'working' && card?.cardType !== 'mutation' ?
        <Label tone="muted">正在办理…</Label> : null}
      {card?.cardType === 'mutation' ? <Mutation card={card} {...callbacks} /> : card ? <CardContents card={card} {...callbacks}
        pending={callbacks.pending || message.status === 'working' || message.effect?.status === 'pending_confirm'} /> : null}
      {message.effect ? <Mutation card={message.effect} {...callbacks} /> : null}
      {callbacks.choose ? <View style={styles.stack}>
        <Label weight="bold">选择要重置的窗口</Label>
        {callbacks.choose.windows.map(window => <Button key={window.id} label={window.label} variant="secondary" testID={`bot-window-${window.id}`}
          disabled={!callbacks.canRun || callbacks.pending} onPress={() => callbacks.quick(callbacks.choose!.action, window.id)} />)}
        <Button label="取消选择" variant="ghost" onPress={callbacks.cancelChoice} />
      </View> : null}
      {error ? <View accessibilityLiveRegion="polite"><Label tone="danger">{error}</Label></View> : null}
      {message.fallbackUsed && <BadgePill label="备用模型响应" tone="primary" />}
    </View>
  </Card>;
}

const styles = StyleSheet.create({
  stack: { gap: 7 },
  field: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 5, gap: 2 },
  actions: { flexDirection: 'row', gap: 7, flexWrap: 'wrap' },
});
