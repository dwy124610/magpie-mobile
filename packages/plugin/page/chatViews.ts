import { isSafeMarkdownUrl, parseMarkdown } from '../../protocol/src/botMarkdown';
import type { BlockNode, InlineNode } from '../../protocol/src/botMarkdown';
import type { BotAttachment } from '../../protocol/src/botAttachment';
import type { BotCard, BotMessage, BotMutation, BotQuickAction } from '../../protocol/src/bot';
import type { BotChatItem } from '../../protocol/src/botChat';
import { reportRunIdFromMessage } from '../../protocol/src/modelTrace';
import { replyFollowUps } from './chatFollowUps';

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function button(label: string, run: () => void, primary = false) {
  const element = node('button', primary ? 'primary' : 'secondary', label);
  element.type = 'button';
  element.addEventListener('click', run);
  return element;
}

function replyButton(label: string, mark: 'refresh' | 'chat', run: () => void) {
  const control = button('', run);
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('class', 'icon');
  icon.setAttribute('aria-hidden', 'true');
  const glyph = document.createElementNS(ns, 'use');
  glyph.setAttribute('href', '#icon-' + mark);
  icon.append(glyph);
  control.append(icon, node('span', '', label));
  return control;
}

export function dateLabel(value: string) {
  const date = new Date(value);
  const parts = [date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(part => String(part).padStart(2, '0'));
  return date.getFullYear() + '-' + parts[0] + '-' + parts[1] + ' ' + parts.slice(2).join(':');
}

function inlines(items: InlineNode[]): Node[] {
  return items.map(item => {
    switch (item.type) {
      case 'text': return document.createTextNode(item.value);
      case 'code': return node('code', '', item.value);
      case 'link': {
        const link = node('a');
        if (isSafeMarkdownUrl(item.url)) {
          link.href = item.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }
        link.append(...inlines(item.label));
        return link;
      }
      default: {
        const element = node({ bold: 'strong', italic: 'em', strike: 's' }[item.type] as 'strong' | 'em' | 's');
        element.append(...inlines(item.children));
        return element;
      }
    }
  });
}

function blocks(items: BlockNode[], copy: (value: string, target: HTMLButtonElement) => void): Node[] {
  return items.map(item => {
    switch (item.type) {
      case 'paragraph':
      case 'heading': {
        const element = node(item.type === 'paragraph' ? 'p' : item.level < 3 ? 'h3' : 'h4');
        element.append(...inlines(item.inlines));
        return element;
      }
      case 'code': {
        const code = node('section', 'chat-code');
        const header = node('header');
        const control = button('复制代码', () => copy(item.content, control));
        header.append(node('small', '', item.lang || '代码'), control);
        const body = node('pre');
        body.append(node('code', '', item.content));
        code.append(header, body);
        return code;
      }
      case 'blockquote': {
        const quote = node('blockquote');
        quote.append(...blocks(item.blocks, copy));
        return quote;
      }
      case 'list': {
        const list = item.ordered ? node('ol') : node('ul');
        if (list instanceof HTMLOListElement) list.start = item.start;
        for (const entry of item.items) {
          const element = node('li');
          element.append(...inlines(entry.inlines), ...blocks(entry.children, copy));
          list.append(element);
        }
        return list;
      }
      case 'table': {
        const container = node('div', 'chat-table');
        const table = node('table');
        const header = table.createTHead().insertRow();
        for (const cell of item.headers) {
          const element = node('th');
          element.scope = 'col';
          element.append(...inlines(cell));
          header.append(element);
        }
        const body = table.createTBody();
        for (const row of item.rows) {
          const tr = body.insertRow();
          for (const cell of row) tr.insertCell().append(...inlines(cell));
        }
        container.append(table);
        return container;
      }
      case 'hr': return node('hr');
    }
  });
}

export function facts(rows: Array<[label: string, value: string]>) {
  const list = node('dl');
  for (const [label, value] of rows) {
    const row = node('div');
    row.append(node('dt', '', label), node('dd', '', value));
    list.append(row);
  }
  return list;
}

type CardOperations = {
  busy?: boolean;
  quick(messageId: string, action: BotQuickAction): void;
  openReport(runId: string): void;
  confirm(approvalId: string, decision: 'confirm' | 'cancel'): void;
};
const mutationStatus: Record<BotMutation['status'], string> = {
  working: '正在办理', applied: '已办理', pending_confirm: '待确认', confirmed: '已确认', cancelled: '已取消',
  expired: '已到期', failed: '办理失败',
};

export function cardView(id: string, card: BotCard, operations: CardOperations) {
  const section = node('section', 'chat-card');
  section.dataset.card = card.cardType;
  if (card.cardType === 'alert') {
    const header = node('div', 'chat-alert-meta');
    const state = card.status === 'handled' ? '已处理' : card.status === 'recovered' ? '已恢复' : card.severity === 'info' ? '提示' : '待处理';
    header.append(node('strong', '', '巡检提醒'), node('span', 'chat-alert-state', state));
    header.dataset.tone = card.status !== 'active' ? 'success' : card.severity;
    section.append(header);
  }
  section.append(node('h3', '', card.title));
  const list = card.actions ? [...card.actions] : [];
  const actions = node('div', 'chat-message-actions');
  const actionButton = (action: BotQuickAction) => {
    const control = button(action.label, () => operations.quick(id, action));
    control.disabled = Boolean(operations.busy);
    return control;
  };
  switch (card.cardType) {
    case 'alert': {
      section.append(node('p', '', card.summary));
      if (card.until && card.status === 'active' && !card.metrics?.some(metric => metric.label === '预计恢复')) {
        section.append(node('small', '', '预计恢复 ' + dateLabel(card.until)));
      }
      if (card.metrics?.length) section.append(facts(card.metrics.map(({ label, value }) => [label, value])));
      break;
    }
    case 'insight':
      for (const [index, group] of card.sections.entries()) {
        const detail = node('details');
        detail.open = index === 0;
        detail.append(node('summary', '', group.heading),
          facts(group.rows.map(row => [row.label, row.value + (row.subtext ? ' · ' + row.subtext : '')])));
        section.append(detail);
      }
      break;
    case 'speed_rank': {
      section.append(node('small', '', card.testedAt ? '测于 ' + dateLabel(card.testedAt) : '暂无历史测速'));
      section.append(facts(card.items.map(item => [item.displayLabel + ' · ' + item.model,
        item.ok ? item.latencyMs + ' ms' + (item.fastest ? ' · 该模型最快' : '') : item.errorText ?? '未完成'])));
      break;
    }
    case 'advice':
      section.append(node('p', '', card.scoreSummary));
      for (const item of card.items) {
        section.append(facts([[item.problem, item.suggestion + ' · ' + item.benefit]]));
        if (item.applyAction) actions.append(actionButton(item.applyAction));
      }
      break;
    case 'mutation': {
      section.append(node('small', '', mutationStatus[card.status]));
      if (card.diffs.length) section.append(facts(card.diffs.map(diff => [diff.label, diff.before + ' → ' + diff.after])));
      if (card.errorText) section.append(node('p', 'chat-status', card.errorText));
      const approvalId = card.approvalId;
      if (card.status === 'pending_confirm' && approvalId && card.confirmLabel) {
        if (card.expiresAt) section.append(node('p', 'chat-status', '确认截止 ' + dateLabel(card.expiresAt)));
        const yes = button(card.confirmLabel, () => operations.confirm(approvalId, 'confirm'), true);
        const no = button('取消', () => operations.confirm(approvalId, 'cancel'));
        yes.disabled = no.disabled = Boolean(operations.busy);
        actions.append(yes, no);
      }
      break;
    }
  }
  for (const action of list) actions.append(actionButton(action));
  if (actions.childNodes.length) section.append(actions);
  return section;
}

export function messageCards(message: BotMessage, operations: CardOperations) {
  const cards: HTMLElement[] = [];
  if (message.card) {
    const busy = operations.busy || (message.card.cardType !== 'mutation' &&
      (message.status === 'working' || message.effect?.status === 'pending_confirm'));
    const card = cardView(message.id, message.card, { ...operations, busy });
    const runId = message.role === 'system_alert' && message.card.cardType === 'insight' && reportRunIdFromMessage(message.id);
    if (runId) card.append(button('查看本轮报告', () => operations.openReport(runId)));
    cards.push(card);
  }
  if (message.effect) cards.push(cardView(message.id, message.effect, operations));
  return cards;
}

type MessageOperations = CardOperations & {
  copy(value: string, target: HTMLButtonElement): void;
  file(messageId: string, file: BotAttachment): void;
  regenerate(messageId: string): void;
  followUp(messageId: string, text: string): void;
  version(messageId: string, versionId: string): void;
  thinkingOpen?: boolean;
  setThinking(open: boolean): void;
  latestReply: boolean;
  working: boolean;
  groupStart: boolean;
  showName: boolean;
};

const runLabels = { running: '正在办理', waiting: '等你确认', done: '已完成', failed: '未完成', stopped: '已停止' };
const stepLabels = { ...runLabels, planned: '待办理' };

export function messageView(item: BotChatItem, operations: MessageOperations) {
  const { message, run, versions } = item;
  const element = node('article', 'chat-message');
  element.dataset.messageId = message.id;
  element.dataset.role = message.role;
  element.tabIndex = -1;
  if (operations.groupStart) {
    const time = node('time', 'chat-time', dateLabel(message.createdAt));
    time.dateTime = message.createdAt;
    element.append(time);
  }
  const bubble = node('div', 'chat-bubble');
  element.append(bubble);
  const assistant = message.role !== 'user';
  const working = run?.state === 'running' || run?.state === 'waiting' || message.status === 'working';
  const isPlaceholder = working && /^(?:正在思考[…。]*|正在办理[…。]*)$/.test(message.text ?? '');
  const text = isPlaceholder ? '' : message.text;
  if (assistant && (operations.showName || message.fallbackUsed)) {
    bubble.append(node('small', 'chat-sender', 'Magpie 管家' + (message.fallbackUsed ? ' · 备用模型响应' : '')));
  }
  if (run?.thinking || run?.steps.length || working) {
    const thought = node('details', 'chat-thinking');
    thought.open = operations.thinkingOpen ?? (working && !text);
    const state = run ? runLabels[run.state] : '正在办理';
    const seconds = run?.thinkingMs !== undefined ? ' · ' + (run.thinkingMs / 1000).toFixed(1) + ' 秒' : '';
    const summary = node('summary', '', (run?.thinking ? '思考过程 · ' : '') + state + seconds);
    summary.addEventListener('click', () => operations.setThinking(!thought.open));
    thought.append(summary);
    if (run?.thinking) thought.append(node('p', '', run.thinking));
    if (run?.steps.length) {
      const steps = node('ul');
      for (const step of run.steps) steps.append(node('li', '', step.label + ' · ' + stepLabels[step.state] + (step.detail ? ' · ' + step.detail : '')));
      thought.append(steps);
    }
    bubble.append(thought);
  }
  if (run?.state === 'stopped' || run?.state === 'failed') bubble.append(node('p', 'chat-status', runLabels[run.state]));
  if (text) {
    if (assistant) {
      const markdown = node('div', 'chat-markdown');
      markdown.append(...blocks(parseMarkdown(text), operations.copy));
      bubble.append(markdown);
    } else bubble.append(node('div', 'chat-user-copy', text));
  }
  if (item.attachments?.length) {
    const files = node('div', 'chat-files');
    for (const file of item.attachments) files.append(button('附件 · ' + file.name, () => operations.file(message.id, file)));
    bubble.append(files);
  }
  bubble.append(...messageCards(message, operations));
  if (message.role === 'assistant') {
    const footer = node('div', 'chat-message-actions chat-reply-actions');
    if (text && !working) {
      const copy = button('复制', () => operations.copy(text, copy));
      footer.append(copy);
    }
    if (operations.latestReply && run?.canRegenerate) {
      const regenerate = replyButton('重新生成', 'refresh', () => operations.regenerate(message.id));
      regenerate.disabled = Boolean(operations.busy || operations.working);
      footer.append(regenerate);
      if (versions && versions.length > 1) {
        const index = versions.indexOf(message.id);
        const previous = button('上一版', () => operations.version(message.id, versions[index - 1]!));
        const next = button('下一版', () => operations.version(message.id, versions[index + 1]!));
        previous.disabled = Boolean(operations.working || operations.busy || index <= 0);
        next.disabled = Boolean(operations.working || operations.busy || index + 1 >= versions.length);
        footer.append(previous, node('small', '', (index + 1) + ' / ' + versions.length), next);
      }
    }
    if (operations.latestReply && message.status === 'done' && (!run || run.state === 'done')) {
      for (const query of replyFollowUps(message)) {
        const followUp = replyButton(query, 'chat', () => operations.followUp(message.id, query));
        followUp.classList.add('chat-follow-up');
        followUp.disabled = Boolean(operations.busy || operations.working);
        footer.append(followUp);
      }
    }
    if (footer.hasChildNodes()) element.append(footer);
  }
  return element;
}
