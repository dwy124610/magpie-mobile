import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RELAY } from '@magpie-mobile/protocol';
import { TransportManager } from './transport';

test('transport defaults, legacy relay and masked KEY configuration round trip', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-config-'));
  const transport = new TransportManager(folder);
  try {
    expect(transport.address).toEqual({ connectRelay: DEFAULT_RELAY, pairRelay: DEFAULT_RELAY });
    expect(transport.summary().mode).toBe('official');
    expect(transport.draft({ mode: 'official', lanPort: 18787 }).changed).toBe(false);
    const saved = await transport.prepare(transport.draft({ mode: 'official', officialKey: 'mmk_test_local_config_only', lanPort: 18787 }));
    transport.commit(saved)();
    expect(statSync(transport.path).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(transport.summary())).not.toContain('mmk_test_local_config_only');
    expect(transport.summary().hasOfficialKey).toBe(true);
    const reloaded = new TransportManager(folder, { relayUrl: 'wss://legacy.example.com' });
    expect(reloaded.address.pairRelay).toBe(DEFAULT_RELAY);
    expect(reloaded.key).toBe(transport.key);
    expect(reloaded.draft({ mode: 'official', officialKey: '', lanPort: 18787 }).changed).toBe(false);
    const changed = reloaded.draft({ mode: 'official', officialKey: 'mmk_replacement_local_key', lanPort: 18787 });
    expect(changed.rebindRequired).toBe(false);
    expect(readFileSync(transport.path, 'utf8')).toContain('"mode":"official"');
    const legacy = new TransportManager(join(folder, 'legacy'), { relayUrl: 'wss://legacy.example.com/' });
    expect(legacy.summary().mode).toBe('vps');
    expect(legacy.address.pairRelay).toBe('wss://legacy.example.com');
  } finally { transport.stop(); rmSync(folder, { recursive: true, force: true }); }
});

test('LAN embeds a default unmetered relay, connects locally and advertises the selected address', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-lan-'));
  const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = reservation.port!;
  await reservation.stop(true);
  const transport = new TransportManager(folder, { lanHosts: () => ['192.168.20.4', '10.0.0.4'] });
  try {
    const draft = transport.draft({ mode: 'lan', lanHost: '192.168.20.4', lanPort: port });
    expect(draft.rebindRequired).toBe(true);
    expect(draft.connectRelay).toBe(`ws://127.0.0.1:${port}`);
    expect(draft.pairRelay).toBe(`ws://192.168.20.4:${port}`);
    transport.commit(await transport.prepare(draft))();
    const health = await fetch(`http://127.0.0.1:${port}/health`).then(response => response.json());
    expect(health).toEqual({ ok: true, service: 'magpie-mobile-relay' });
    expect(transport.summary().quota).toBeUndefined();
    expect(transport.draft({ mode: 'lan', lanHost: '192.168.20.4', lanPort: port }).changed).toBe(false);
    expect(transport.draft({ mode: 'lan', lanHost: '10.0.0.4', lanPort: port }).rebindRequired).toBe(true);
    expect(() => transport.draft({ mode: 'vps', vpsUrl: 'ws://public.example.com', lanPort: port })).toThrow();
    expect(() => transport.draft({ mode: 'vps', vpsUrl: 'wss://relay.example.com/path', lanPort: port })).toThrow();
  } finally { transport.stop(); rmSync(folder, { recursive: true, force: true }); }
});
