import { createHash } from 'node:crypto';
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmdirSync, symlinkSync, unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomicWrite } from '../packages/plugin/src/atomic';
import { loopbackGateway } from '../packages/plugin/src/host/access';
import { lockBridge } from '../packages/plugin/src/lock';
import { bridgeOptions, fullPluginName, macosAgentLabel, macosProfileFile, pluginRegistry, readMacosProfile } from '../packages/plugin/src/macosProfile';
import type { MacosProfile, PluginRegistration } from '../packages/plugin/src/macosProfile';

class InstallError extends Error {}
const defaultStore = dirname(macosProfileFile);
const overrideNames = [
  'MAGPIE_MOBILE_ONLY_PROVIDER', 'MAGPIE_MOBILE_ADMIN_KEY', 'MAGPIE_MOBILE_RELAY_PROXY',
  'MAGPIE_MOBILE_WEB_URL', 'MAGPIE_WEB_KEY', 'MAGPIE_MOBILE_QUOTA_PUSH_URL',
  'MAGPIE_MOBILE_APK_URL', 'MAGPIE_MOBILE_APP_VERSION', 'MAGPIE_MOBILE_IOS_PUBLIC_URL', 'MAGPIE_MOBILE_TF_CONTACT',
];

function optional<T>(read: () => T): T | undefined {
  try { return read(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

function pluginName(folder: string): string | undefined {
  const manifest = optional(() => JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { name?: string });
  return manifest?.name;
}

function matchesPackage(spec: string, name: string) {
  return isAbsolute(spec) ? pluginName(spec) === name
    : [name, 'npm:' + name].some(entry => spec === entry || spec.startsWith(entry + '@'));
}

function setEntry(entry: string, target: string | undefined) {
  if (!target) {
    optional(() => unlinkSync(entry));
    return;
  }
  const folder = mkdtempSync(join(dirname(entry), '.link-'));
  const staged = join(folder, 'current');
  try {
    symlinkSync(target, staged, 'dir');
    renameSync(staged, entry);
  } finally {
    optional(() => unlinkSync(staged));
    rmdirSync(folder);
  }
}

function listenPid(port: number) {
  const output = Bun.spawnSync(['/usr/sbin/lsof', '-t', '-nP', '-iTCP:' + port, '-sTCP:LISTEN'], { stderr: 'ignore' });
  return output.stdout.toString().trim();
}

function agentPid() {
  const result = Bun.spawnSync(['/bin/launchctl', 'print', 'gui/' + process.getuid?.() + '/' + macosAgentLabel], { stderr: 'ignore' });
  return /^\s*pid = (\d+)$/m.exec(result.stdout.toString())?.[1];
}

type BindingStatus = { connected: boolean; transport: { mode: string }; devices: { mobileId: string }[] };
const deviceIDs = (value: BindingStatus) => value.devices.map(({ mobileId }) => mobileId).sort();

async function status(port: number): Promise<BindingStatus> {
  const origin = 'http://127.0.0.1:' + port;
  const page = await fetch(origin, { proxy: false, signal: AbortSignal.timeout(1500), redirect: 'error' });
  const session = /name="bridge-session" content="([^"]+)"/.exec(await page.text())?.[1];
  if (!page.ok || !session) throw new InstallError('绑定端口被其他服务占用');
  const reply = await fetch(origin + '/api/status', {
    headers: { 'X-Magpie-Bridge': session }, proxy: false, signal: AbortSignal.timeout(1500), redirect: 'error',
  });
  const current = await reply.json() as BindingStatus;
  if (!reply.ok || !Array.isArray(current.devices) || typeof current.connected !== 'boolean' ||
    typeof current.transport?.mode !== 'string') throw new InstallError('绑定端口被其他服务占用');
  return current;
}

function dataFingerprint(configDir: string) {
  return ['mobile-bridge-state.json', 'mobile-transport.json'].map(name =>
    optional(() => createHash('sha256').update(readFileSync(join(configDir, name))).digest('hex')));
}

function wait(check: () => boolean | Promise<boolean>, timeout: number, failure: string) {
  return (async () => {
    const until = Date.now() + timeout;
    do {
      if (await check()) return;
      await Bun.sleep(400);
    } while (Date.now() < until);
    throw new InstallError(failure);
  })();
}

function verifyLegacyEnvironment(pid: string, origin: string, executable: string) {
  if (!/^\d+$/.test(pid)) throw new InstallError('原绑定服务暂未运行，请先打开 Magpie 的移动端操控');
  const processInfo = Bun.spawnSync(['/bin/ps', 'eww', '-p', pid, '-o', 'command='], { stderr: 'ignore' });
  if (processInfo.exitCode !== 0) throw new InstallError('无法核对原绑定服务的运行配置');
  const environment = processInfo.stdout.toString();
  const configured = (name: string) => new RegExp('(?:^|\\s)' + name + '=([^\\s]+)').exec(environment)?.[1];
  const missing = overrideNames.filter(name => {
    const previous = configured(name);
    return previous && previous !== Bun.spawnSync(['/bin/launchctl', 'getenv', name], { stderr: 'ignore' }).stdout.toString().trim();
  });
  const oldOrigin = configured('MAGPIE_ADDR');
  const oldExecutable = configured('MAGPIE_EXE');
  if (oldOrigin && loopbackGateway(oldOrigin) !== origin) missing.push('MAGPIE_ADDR');
  if (oldExecutable && optional(() => realpathSync(oldExecutable)) !== executable) missing.push('MAGPIE_EXE');
  if (missing.length) throw new InstallError('后台进程无法安全继承以下配置，请先在当前用户的后台服务环境中设置相同值：' + missing.join('、'));
}

async function install(source: string, binary: string) {
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  const configDir = optional(() => realpathSync(join(configHome, 'magpie')));
  if (!configDir) throw new InstallError('请先打开 Magpie，再运行安装');
  const executable = realpathSync(binary);
  const gateway = optional(() => JSON.parse(readFileSync(join(configDir, 'gateway.json'), 'utf8'))) as { addr?: string } | undefined;
  if (!gateway?.addr) throw new InstallError('请先启动 Magpie 网关');
  const origin = loopbackGateway(gateway.addr);
  const hello = await fetch(origin + '/api/hello', { proxy: false, signal: AbortSignal.timeout(2500), redirect: 'error' })
    .then(response => response.ok ? response.json() : undefined).catch(() => undefined) as { name?: string } | undefined;
  if (hello?.name !== 'magpie') throw new InstallError('请先启动 Magpie 网关');

  const store = process.env.MAGPIE_MOBILE_INSTALL_STORE || defaultStore;
  if (!isAbsolute(store)) throw new InstallError('本地插件存放路径必须是绝对路径');
  mkdirSync(join(store, 'releases'), { recursive: true, mode: 0o700 });
  const canonicalStore = realpathSync(store);
  const pluginEntry = join(canonicalStore, 'current');
  const registryPath = join(configDir, 'plugins.json');
  const readRegistry = () => {
    const raw = optional(() => readFileSync(registryPath, 'utf8'));
    return { raw, registry: pluginRegistry.parse(JSON.parse(raw ?? '{"plugins":[]}')) };
  };

  const lock = lockBridge(defaultStore, '.local-install.lock');
  if (!lock) throw new InstallError('已有 Magpie Mobile 安装正在进行');
  try {
    const previousProfile = readMacosProfile();
    if (previousProfile && (previousProfile.configDir !== configDir || previousProfile.pluginEntry !== pluginEntry)) {
      throw new InstallError('当前用户已为另一个 Magpie 配置启用后台桥接');
    }
    const { registry } = readRegistry();
    if (registry.plugins.some(({ spec, off }) => !off && matchesPackage(spec, 'magpie-plugin-mobile'))) {
      throw new InstallError('这套 Magpie 配置正在使用社区版，请用独立配置安装全功能版');
    }
    const matching = registry.plugins.filter(({ spec }) => matchesPackage(spec, fullPluginName));
    if (matching.length > 1 || matching[0]?.off) throw new InstallError('请保留一条已启用的全功能版插件记录');
    const previous = matching[0];
    if (registry.plugins.some(record => record.spec === pluginEntry && record !== previous)) {
      throw new InstallError('固定入口已被其他插件占用');
    }
    const old = optional(() => lstatSync(pluginEntry));
    if (old && !old.isSymbolicLink()) throw new InstallError('固定入口已被其他文件占用');
    const previousTarget = old ? readlinkSync(pluginEntry) : undefined;
    if (old && pluginName(pluginEntry) !== fullPluginName) throw new InstallError('固定入口已有其他插件');
    if (pluginName(source) !== fullPluginName) throw new InstallError('安装包缺少全功能插件');
    const freshPort = process.env.XDG_CONFIG_HOME && process.env.MAGPIE_MOBILE_INSTALL_PORT
      ? bridgeOptions.shape.port.parse(Number(process.env.MAGPIE_MOBILE_INSTALL_PORT))
      : undefined;
    const port = bridgeOptions.parse(previous?.options ?? {}).port ?? (previous ? 45673 : freshPort ?? 45673);
    const previousPid = listenPid(port);
    if (!previous && previousPid) throw new InstallError('绑定端口已被其他服务占用');
    const baseline = previousPid ? await status(port) : undefined;
    if (previous && !previousProfile) verifyLegacyEnvironment(previousPid, origin, executable);

    let selected = previous;
    const update = (next: PluginRegistration | undefined) => {
      const snapshot = readRegistry();
      const records = snapshot.registry.plugins;
      const idx = selected ? records.findIndex(record => isDeepStrictEqual(record, selected)) : -1;
      if (selected && idx < 0) throw new InstallError('全功能插件的配置在安装期间发生变化');
      if (next && records.some((record, index) => record.spec === next.spec && index !== idx)) {
        throw new InstallError('全功能插件入口已有另一条记录');
      }
      if (idx < 0) {
        if (next) records.push(next);
      } else records.splice(idx, 1, ...(next ? [next] : []));
      if (optional(() => readFileSync(registryPath, 'utf8')) !== snapshot.raw) {
        throw new InstallError('Magpie 插件列表在安装期间发生变化，请重试');
      }
      atomicWrite(registryPath, JSON.stringify(snapshot.registry, null, 2) + '\n');
      selected = next;
    };

    const release = join(mkdtempSync(join(canonicalStore, 'releases', 'release-')), 'package');
    cpSync(source, release, { recursive: true, errorOnExist: true, force: false });
    const expectedPage = readFileSync(join(release, 'src/page/page.js'));
    const nextProfile: MacosProfile = { v: 1, configDir, pluginEntry, executable };
    let entrySwitched = false;
    let profileSwitched = false;
    let registryChanged = false;
    try {
      if (previous && !previousProfile) {
        update({ ...previous, off: true });
        registryChanged = true;
        await wait(() => !listenPid(port), 20_000, '原插件宿主尚未释放绑定端口');
      }
      const savedData = previous ? dataFingerprint(configDir) : undefined;
      setEntry(pluginEntry, release);
      entrySwitched = true;
      atomicWrite(macosProfileFile, JSON.stringify(nextProfile) + '\n');
      profileSwitched = true;
      if (previous) {
        const next = { ...previous, spec: pluginEntry };
        if (!isDeepStrictEqual(next, selected)) {
          update(next);
          registryChanged = true;
        }
      } else {
        const add = Bun.spawn([executable, 'plugin', 'add', pluginEntry], {
          env: process.env, stdout: 'ignore', stderr: 'ignore', stdin: 'ignore',
        });
        const timeout = setTimeout(() => add.kill(), 12_000);
        const exit = await add.exited.finally(() => clearTimeout(timeout));
        selected = readRegistry().registry.plugins.find(record => record.spec === pluginEntry);
        registryChanged = Boolean(selected);
        if (exit !== 0 || !selected || selected.off) throw new InstallError('Magpie 未能登记全功能插件');
        if (freshPort) update({ ...selected, options: { ...bridgeOptions.parse(selected.options ?? {}), port } });
      }
      await wait(async () => {
        const pid = listenPid(port);
        if (!pid || pid === previousPid || pid !== agentPid()) return false;
        try {
          const current = await status(port);
          const page = await fetch('http://127.0.0.1:' + port + '/page.js', {
            proxy: false, signal: AbortSignal.timeout(1500), redirect: 'error',
          });
          if (!page.ok || !expectedPage.equals(Buffer.from(await page.arrayBuffer()))) return false;
          return !baseline || (baseline.transport.mode === current.transport.mode &&
            isDeepStrictEqual(deviceIDs(baseline), deviceIDs(current)) && (!baseline.connected || current.connected));
        } catch { return false; }
      }, 45_000, '后台桥接未能通过页面、中继和设备检查');
      if (savedData && JSON.stringify(savedData) !== JSON.stringify(dataFingerprint(configDir))) {
        throw new InstallError('安装期间配对或中继设置发生变化，请重试');
      }
      console.log(previous ? '升级完成，原有设备配对已保留。' : '安装完成，请在 Magpie 侧栏打开「移动端操控」。');
    } catch (error) {
      try {
        if (entrySwitched) setEntry(pluginEntry, previousTarget);
        if (profileSwitched) {
          if (previousProfile) atomicWrite(macosProfileFile, JSON.stringify(previousProfile) + '\n');
          else optional(() => unlinkSync(macosProfileFile));
        }
        if (registryChanged) update(previous);
        if (baseline) await wait(async () => {
          try {
            const restored = await status(port);
            return restored.transport.mode === baseline.transport.mode && (!baseline.connected || restored.connected) &&
              isDeepStrictEqual(deviceIDs(baseline), deviceIDs(restored));
          } catch { return false; }
        }, 22_000, '原绑定服务恢复超时');
      } catch {
        const reason = error instanceof InstallError ? error.message : '安装未完成';
        throw new InstallError(reason + '。原绑定服务尚未通过恢复检查，请打开 Magpie 检查插件状态');
      }
      throw error;
    }
  } finally { lock(); }
}

try {
  const [, , source, binary] = process.argv;
  if (!source || !binary) throw new InstallError('安装包缺少运行参数');
  await install(source, binary);
} catch (error) {
  console.error(error instanceof InstallError ? error.message : '安装未完成，请检查 Magpie 配置和后台运行权限');
  process.exitCode = 1;
}
