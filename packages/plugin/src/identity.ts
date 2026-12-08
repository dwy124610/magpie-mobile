import { chmodSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { bytes32, macIdForKey, randomSecret, signingPublicKey, timestamp, transportId } from '@magpie-mobile/protocol';
import { atomicWrite } from './atomic';

const paired = z.strictObject({ mobileId: transportId, deviceName: z.string().max(80), mobilePubKey: bytes32,
  authHash: bytes32, pairedAt: timestamp, shareSubscriptions: z.boolean().optional(), quotaNotifications: z.boolean().optional() });
const disk = z.strictObject({ v: z.literal(1), macId: transportId, signingKey: bytes32, exchangeKey: bytes32,
  bindingTransport: z.string().max(530).optional(), pairedMobiles: z.array(paired).max(100) });
export type DEVICE = z.infer<typeof paired>;
export type Identity = z.infer<typeof disk>;

export class IdentityStore {
  readonly path: string;
  private record: Identity;
  constructor(folder: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.path = join(folder, 'mobile-bridge-state.json');
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile()) throw new Error('Expected a regular bridge state file');
      if ((stat.mode & 0o777) !== 0o600) chmodSync(this.path, 0o600);
      this.record = disk.parse(JSON.parse(readFileSync(this.path, 'utf8')));
      if (this.record.macId !== macIdForKey(signingPublicKey(this.record.signingKey))) throw new Error('Invalid bridge identity');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const signingKey = randomSecret();
      this.record = { v: 1, macId: macIdForKey(signingPublicKey(signingKey)), signingKey,
        exchangeKey: randomSecret(), pairedMobiles: [] };
      this.write(this.record);
    }
  }
  get current(): Readonly<Identity> { return this.record; }
  add(device: DEVICE) { this.write({ ...this.record, pairedMobiles: [...this.record.pairedMobiles, device] }); }
  remove(mobileId: string) { this.write({ ...this.record, pairedMobiles: this.record.pairedMobiles.filter((device) => device.mobileId !== mobileId) }); }
  setSubscriptionAccess(mobileId: string, update: { shareSubscriptions: boolean; quotaNotifications: boolean }) {
    if (!this.record.pairedMobiles.some(device => device.mobileId === mobileId)) return false;
    this.write({ ...this.record, pairedMobiles: this.record.pairedMobiles.map(device =>
      device.mobileId === mobileId ? { ...device, ...update } : device) });
    return true;
  }
  useTransport(bindingTransport: string) {
    if (this.record.bindingTransport === bindingTransport) return;
    this.write({ ...this.record, bindingTransport, pairedMobiles: this.record.bindingTransport ? [] : this.record.pairedMobiles });
  }
  private write(record: Identity) {
    disk.parse(record);
    atomicWrite(this.path, `${JSON.stringify(record)}\n`);
    this.record = record;
  }
}
