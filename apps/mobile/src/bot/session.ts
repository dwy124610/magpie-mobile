import { BOT_HISTORY_LIMIT } from '@magpie-mobile/protocol';
import type { BotCursor, BotEvent, BotState } from '@magpie-mobile/protocol';

function applyCursor(current: BotState, cursor: BotCursor): BotState {
  return { ...current, revision: cursor.revision, readThrough: cursor.readThrough, summary: cursor.summary };
}

export function mergeBotState(current: BotState | null, incoming: BotState): BotState {
  return current && current.revision > incoming.revision ? current : incoming;
}

export function reduceBotEvent(current: BotState | null, event: BotEvent): BotState | null {
  if (!current || event.revision < current.revision) return current;
  const next = applyCursor(current, event);
  switch (event.kind) {
    case 'message.appended':
    case 'message.updated': {
      const messages = current.messages.filter(message => message.id !== event.message.id);
      messages.push(event.message);
      messages.sort((a, b) => a.order - b.order);
      return { ...next, messages: messages.slice(-BOT_HISTORY_LIMIT) };
    }
    case 'conversation.cleared':
      return { ...next, messages: current.messages.filter(message => !event.removedIds.includes(message.id)) };
    case 'config.updated':
      return { ...next, config: event.config };
    case 'read.updated':
      return next;
  }
}

export function mergeBotCursor(current: BotState | null, cursor: BotCursor): BotState | null {
  return current && cursor.revision >= current.revision ? applyCursor(current, cursor) : current;
}
