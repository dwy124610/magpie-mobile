import { expect, test } from 'bun:test';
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
