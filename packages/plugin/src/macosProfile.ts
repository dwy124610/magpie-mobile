import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

export const macosProfileFile = join(homedir(), '.local/share/magpie-mobile/launch-agent.json');
export const macosAgentLabel = 'xin.dwy520ryj.magpiemobile.bridge';
export const fullPluginName = 'magpie-plugin-mobile-full';
export const bridgeOptions = z.object({
  relayUrl: z.string().optional(),
  port: z.number().int().min(1024).max(65535).optional(),
  allowedProvider: z.string().optional(),
  modelTracePushUrl: z.string().optional(),
  apkUrl: z.string().optional(),
  appVersion: z.string().optional(),
  iosPublicUrl: z.string().optional(),
  tfContact: z.string().optional(),
});
export type BridgeOptions = z.infer<typeof bridgeOptions>;

export const macosProfile = z.strictObject({
  v: z.literal(1),
  configDir: z.string().refine(isAbsolute),
  pluginEntry: z.string().refine(isAbsolute),
  executable: z.string().refine(isAbsolute),
});
export type MacosProfile = z.infer<typeof macosProfile>;

export function readMacosProfile(): MacosProfile | undefined {
  try {
    const stat = lstatSync(macosProfileFile);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) {
      throw new Error('后台桥接配置权限不正确');
    }
    return macosProfile.parse(JSON.parse(readFileSync(macosProfileFile, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

export function usesLaunchAgent(configDir: string): boolean {
  if (process.platform !== 'darwin') return false;
  const profile = readMacosProfile();
  return Boolean(profile && profile.configDir === realpathSync(configDir));
}

const pluginRegistration = z.looseObject({ spec: z.string(), off: z.boolean().optional(), options: z.unknown().optional() });
export const pluginRegistry = z.looseObject({ plugins: z.array(pluginRegistration) });
export type PluginRegistration = z.infer<typeof pluginRegistration>;

export function readPluginRegistry(configDir: string) {
  return pluginRegistry.parse(JSON.parse(readFileSync(join(configDir, 'plugins.json'), 'utf8')));
}
