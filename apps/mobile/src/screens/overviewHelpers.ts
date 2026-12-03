import type { AgentModelSlot, MagpieStateSnapshot } from '@magpie-mobile/protocol';

export type Agent = MagpieStateSnapshot['agents'][number];
export type AgentFilter = 'connected' | 'installed' | 'unconnected' | 'all';

export function isManagedAgent(agent: Agent): boolean {
  return agent.installed && agent.connected;
}

export function filterAgents(agents: readonly Agent[], filter: AgentFilter): Agent[] {
  switch (filter) {
    case 'connected': return agents.filter(agent => agent.installed && agent.connected);
    case 'installed': return agents.filter(agent => agent.installed);
    case 'unconnected': return agents.filter(agent => agent.installed && !agent.connected);
    case 'all': return [...agents];
  }
}

export function agentFilterCounts(agents: readonly Agent[]): Record<AgentFilter, number> {
  let connected = 0;
  let installed = 0;
  let unconnected = 0;
  for (const agent of agents) {
    if (agent.installed) {
      installed++;
      if (agent.connected) connected++;
      else unconnected++;
    }
  }
  return { connected, installed, unconnected, all: agents.length };
}

export function isCustomSlotModel(slot: AgentModelSlot): boolean {
  if (!slot.currentModel) return false;
  if (slot.allowSameAsMain && slot.currentModel === 'same') return false;
  return true;
}

export function summarizeExtraSlots(slots: readonly AgentModelSlot[]): { total: number; customCount: number } {
  const customCount = slots.filter(isCustomSlotModel).length;
  return { total: slots.length, customCount };
}
