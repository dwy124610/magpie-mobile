import { bytes32, normalizeRelay, transportId } from '@magpie-mobile/protocol';

export interface Vault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type PairedMac = { macId: string; hostname: string; relay: string; alias?: string; magpieVersion?: string };
export type MacRecord = PairedMac & { mobileId: string; privateKey: string; macPublicKey: string; accessToken: string };
export type Selection = { macs: PairedMac[]; activeMacId: string | null };

export const VAULT_ERROR = '无法读取或保存配对记录，请重试。';
const indexKey = 'magpie-mobile.index.v1';
const recordKey = (macId: string) => `magpie-mobile.mac.v1.${macId}`;

export function metadata({ macId, hostname, relay, alias, magpieVersion }: MacRecord): PairedMac {
  return { macId, hostname, relay, ...(alias !== undefined ? { alias } : {}), ...(magpieVersion !== undefined ? { magpieVersion } : {}) };
}

const validLabel = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;

export class CompanionVault {
  constructor(private readonly vault: Vault) {}

  async load(): Promise<{ selection: Selection; activeRecord?: MacRecord }> {
    return this.io(async () => {
      const raw = await this.vault.get(indexKey);
      if (raw === null) return { selection: { macs: [], activeMacId: null } };
      const saved = JSON.parse(raw) as Record<string, unknown>;
      const savedActive = saved.activeMacId === null ? null : transportId.parse(saved.activeMacId);
      if (!Array.isArray(saved.macIds)) throw new Error(VAULT_ERROR);
      const macIds = saved.macIds.map((id: unknown) => transportId.parse(id));
      if (new Set(macIds).size !== macIds.length) throw new Error(VAULT_ERROR);
      const macs: PairedMac[] = [];
      let activeRecord: MacRecord | undefined;
      for (const macId of macIds) {
        const record = await this.get(macId);
        if (!record) continue;
        macs.push(metadata(record));
        if (!activeRecord || macId === savedActive) activeRecord = record;
      }
      const activeMacId = activeRecord?.macId ?? null;
      const selection = { macs, activeMacId };
      // Removing a record takes priority over updating the index. Repair an interrupted index write.
      if (macs.length !== macIds.length || activeMacId !== savedActive) await this.saveSelection(selection);
      return { selection, activeRecord };
    });
  }

  get(macId: string): Promise<MacRecord | null> {
    return this.io(async () => {
      const raw = await this.vault.get(recordKey(macId));
      if (raw === null) return null;
      const { macId: storedId, hostname, alias, magpieVersion, relay, mobileId, privateKey, macPublicKey, accessToken } =
        JSON.parse(raw) as Record<string, unknown>;
      if (storedId !== macId || !validLabel(hostname, 512) || (alias !== undefined && !validLabel(alias, 80)) ||
          (magpieVersion !== undefined && !validLabel(magpieVersion, 512)) || !validLabel(relay, 512)) throw new Error(VAULT_ERROR);
      return { macId, hostname, alias, magpieVersion, relay: normalizeRelay(relay), mobileId: transportId.parse(mobileId),
        privateKey: bytes32.parse(privateKey), macPublicKey: bytes32.parse(macPublicKey), accessToken: bytes32.parse(accessToken) };
    });
  }

  write(record: MacRecord): Promise<void> {
    return this.io(() => this.vault.set(recordKey(record.macId), JSON.stringify(record)));
  }

  remove(macId: string): Promise<void> {
    return this.io(() => this.vault.remove(recordKey(macId)));
  }

  saveSelection({ macs, activeMacId }: Selection): Promise<void> {
    return this.io(() => this.vault.set(indexKey, JSON.stringify({ macIds: macs.map((mac) => mac.macId), activeMacId })));
  }

  async bind(record: MacRecord, selection?: Selection): Promise<void> {
    if (!selection) return this.write(record);
    const previous = await this.get(record.macId);
    await this.write(record);
    try { await this.saveSelection(selection); }
    catch {
      if (previous) await this.write(previous); else await this.remove(record.macId);
      throw new Error(VAULT_ERROR);
    }
  }

  private async io<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch { throw new Error(VAULT_ERROR); }
  }
}
