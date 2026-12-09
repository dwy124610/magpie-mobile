import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bridgeOptions, fullPluginName, readMacosProfile, readPluginRegistry } from '../packages/plugin/src/macosProfile';
import type { startStandalone } from '../packages/plugin/src/index';

let service: { key: string; stop: () => Promise<void> } | undefined;
let stopping = false;

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stopping = true; });

async function run() {
  let reported = false;
  try {
    while (!stopping) {
      let next: {
        key: string;
        entry: string;
        args: Parameters<typeof startStandalone>;
      } | undefined;
      try {
        const profile = readMacosProfile();
        const plugin = profile && readPluginRegistry(profile.configDir).plugins.find(record => record.spec === profile.pluginEntry);
        if (profile && plugin && !plugin.off) {
          const root = realpathSync(profile.pluginEntry);
          const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; main?: string };
          if (manifest.name !== fullPluginName || manifest.main !== './src/index.js') throw new Error('Invalid plugin package');
          const options = bridgeOptions.parse(plugin.options ?? {});
          next = {
            key: JSON.stringify([profile, root, options]),
            entry: join(root, 'src/host/index.js'),
            args: [profile.configDir, options, profile.executable],
          };
        }
        if (service && service.key !== next?.key) return;
        if (!service && next) {
          const plugin = await import(pathToFileURL(next.entry).href) as { startStandalone: typeof startStandalone };
          const stop = await plugin.startStandalone(...next.args);
          if (stop) service = { key: next.key, stop };
        }
        reported = false;
      } catch {
        if (service) throw new Error('无法验证 Magpie Mobile 后台桥接配置');
        if (!reported) console.error('Magpie Mobile：后台桥接未启动，请检查插件配置和监听端口');
        reported = true;
      }
      await Bun.sleep(500);
    }
  } finally { await service?.stop(); }
}

try { await run(); }
catch {
  console.error('Magpie Mobile：后台桥接已停止，macOS 将重新拉起服务');
  process.exitCode = 1;
}
