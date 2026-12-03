import { describe, expect, test } from 'bun:test';
import { agentFilterCounts, filterAgents, summarizeExtraSlots } from './overviewHelpers';
import type { Agent } from './overviewHelpers';

const makeAgent = (id: string, installed: boolean, connected: boolean): Agent => ({
  id, name: id, installed, connected, currentModel: 'p/m', supportedEfforts: ['low', 'high'],
  serviceTier: 'off', supportedServiceTiers: [], extraSlots: [], availableModels: ['p/m'], requiresRestart: false,
});

describe('overviewHelpers', () => {
  const agents: Agent[] = [
    makeAgent('claude', true, true),
    makeAgent('codex', true, true),
    makeAgent('cursor', true, false),
    makeAgent('droid', false, false),
  ];

  test('defaults cleanly to connected-only filtering and accurate counts', () => {
    expect(agentFilterCounts(agents)).toEqual({ connected: 2, installed: 3, unconnected: 1, all: 4 });
    expect(filterAgents(agents, 'connected').map(a => a.id)).toEqual(['claude', 'codex']);
    expect(filterAgents(agents, 'installed').map(a => a.id)).toEqual(['claude', 'codex', 'cursor']);
    expect(filterAgents(agents, 'unconnected').map(a => a.id)).toEqual(['cursor']);
    expect(filterAgents(agents, 'all').map(a => a.id)).toEqual(['claude', 'codex', 'cursor', 'droid']);
  });

  test('counts customized vs inherited extra slots', () => {
    expect(summarizeExtraSlots([
      { slotId: 'subagent', label: '子代理', currentModel: 'same', allowSameAsMain: true, supportedEfforts: [] },
      { slotId: 'opus', label: 'Opus', currentModel: 'anthropic/claude-opus', allowSameAsMain: true, supportedEfforts: ['high'] },
      { slotId: 'quiet', label: '轻量', currentModel: '', allowSameAsMain: false, supportedEfforts: [] },
    ])).toEqual({ total: 3, customCount: 1 });
  });
});
