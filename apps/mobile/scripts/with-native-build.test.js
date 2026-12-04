import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeRelay } from '@magpie-mobile/protocol';
import withNativeBuild from './with-native-build.cjs';

test('Android prebuild starts the React host once after Expo initializes', async () => {
  const mod = withNativeBuild({}).mods.android.mainApplication;
  const apply = async contents => (await mod({ modRequest: {}, modResults: { contents } })).modResults.contents;
  const source = '    ApplicationLifecycleDispatcher.onApplicationCreate(this)';

  const generated = await apply(source);
  expect(generated).toBe(`${source}\n    reactHost.start()`);
  expect(await apply(generated)).toBe(generated);
  await expect(apply('    super.onCreate()')).rejects.toThrow('Expo Android application startup changed');
});

test('Android release networking reaches private HTTP/WS while pairing rejects public cleartext', async () => {
  const project = await mkdtemp(join(tmpdir(), 'magpie-network-'));
  try {
    const config = withNativeBuild({});
    await config.mods.android.dangerous({ modRequest: { platformProjectRoot: project }, modResults: {} });
    const releasePolicy = await readFile(join(project, 'app/src/main/res/xml/magpie_network_security.xml'), 'utf8');
    expect(releasePolicy).toContain('<base-config cleartextTrafficPermitted="true" />');
    const manifest = await config.mods.android.manifest({ modRequest: {}, modResults: {
      manifest: { application: [{ $: { 'android:name': '.MainApplication' } }] },
    } });
    expect(manifest.modResults.manifest.application[0].$['android:networkSecurityConfig']).toBe('@xml/magpie_network_security');
    expect(normalizeRelay('ws://192.168.1.8:18787')).toBe('ws://192.168.1.8:18787');
    expect(() => normalizeRelay('ws://example.com')).toThrow();
  } finally { await rm(project, { recursive: true, force: true }); }
});
