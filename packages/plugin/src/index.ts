import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers';
import { bindingTransport, MobileBridge } from './bridge';
import { loopbackGateway, readMobileAdminKey } from './host/access';
import { createSubscriptionReader } from './host/subscriptions';
import { SubscriptionPush } from './subscriptionPush';
import { createMagpieHost } from './host';
import { HostError } from './hostContract';
import { IdentityStore } from './identity';
import { lockBridge } from './lock';
import { usesLaunchAgent } from './macosProfile';
import type { BridgeOptions } from './macosProfile';
import { serveBindingPage } from './page';
import { quotaAnalysisScript } from './quotaAnalysis';
import { TransportSettings } from './transport';
import { createRelayAgentCatalog } from './relayAgents';
import { createRelayDeployment } from './relayDeploy';
import { RelaySetup } from './relaySetup';
import { createArenaCaller } from './arena';
import { createModelTraceCaller, latestModelTraceAlert, readModelTraceReports } from './modelTrace';
import { modelTraceReportLink } from './modelTraceLocal';

interface Gateway {
  addr?: string;
  pid?: number;
  version?: string;
}

const later = (fn: () => void, delay: number) => (setTimeout(fn, delay) as unknown as NodeJS.Timeout).unref();

function readGateway(configDir: string): Gateway | undefined {
  try { return JSON.parse(readFileSync(join(configDir, 'gateway.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

function readLiveGateway(configDir: string): Gateway {
  try {
    const gateway = readGateway(configDir);
    if (gateway?.pid && Number.isSafeInteger(gateway.pid) && gateway.pid > 0 && typeof gateway.addr === 'string') {
      process.kill(gateway.pid, 0);
      return gateway;
    }
  } catch { /* Report a transient gateway failure to the caller. */ }
  throw new HostError('UNAVAILABLE', '本机 Magpie 网关暂不可用');
}

async function serveBridge(configDir: string, options: BridgeOptions, gateway: () => Gateway, executable?: string) {
  const release = lockBridge(configDir);
  if (!release) return;
  try {
    const gatewayOrigin = () => {
      const current = gateway();
      return loopbackGateway(process.env.MAGPIE_ADDR || current.addr || '127.0.0.1:3425');
    };
    const proxyAddress = process.env.MAGPIE_MOBILE_RELAY_PROXY?.trim();
    const relayProxy = proxyAddress ? new URL(proxyAddress) : undefined;
    if (relayProxy && (!['http:', 'https:'].includes(relayProxy.protocol) || relayProxy.pathname !== '/' ||
      relayProxy.username || relayProxy.password || relayProxy.search || relayProxy.hash)) {
      throw new Error('Invalid relay proxy');
    }
    const port = Number(options.port ?? 45673);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid binding page port');
    const allowedProvider = (process.env.MAGPIE_MOBILE_ONLY_PROVIDER || options.allowedProvider)?.trim() || undefined;
    const disk = new IdentityStore(configDir);
    const transport = new TransportSettings(configDir, options.relayUrl);
    const savedScope = disk.current.bindingTransport;
    if (executable && savedScope && disk.current.pairedMobiles.length && savedScope !== bindingTransport(transport.resolve())) {
      throw new HostError('CONFLICT', '后台桥接的连接方式与原配对不一致，请检查中继设置');
    }
    const hostOptions = { configDir, get gatewayUrl() { return gatewayOrigin(); }, allowedProvider, pinSalt: disk.current.exchangeKey,
      exe: executable ?? process.env.MAGPIE_EXE, adminKey: await readMobileAdminKey(configDir, process.env.MAGPIE_MOBILE_ADMIN_KEY),
      webUrl: process.env.MAGPIE_MOBILE_WEB_URL, webKey: process.env.MAGPIE_MOBILE_WEB_URL ? process.env.MAGPIE_WEB_KEY : undefined };
    const host = createMagpieHost(hostOptions);
    let subscriptionSource: { origin: string; read: ReturnType<typeof createSubscriptionReader> } | undefined;
    const subscriptionReader = () => {
      const origin = gatewayOrigin();
      if (subscriptionSource?.origin !== origin) {
        subscriptionSource = { origin, read: createSubscriptionReader(origin, disk.current.exchangeKey, allowedProvider) };
      }
      return subscriptionSource.read;
    };
    const subscriptions = () => subscriptionReader()();
    const pushEndpoint = process.env.MAGPIE_MOBILE_QUOTA_PUSH_URL;
    const modelTracePushEndpoint = options.modelTracePushUrl?.trim() || pushEndpoint;
    const push = pushEndpoint ? new SubscriptionPush(join(configDir, 'mobile-quota-push.json'), disk.current.macId, pushEndpoint,
      mobileId => disk.current.pairedMobiles.some(device => device.mobileId === mobileId && device.shareSubscriptions && device.quotaNotifications),
      subscriptions) : undefined;
    const inspectionReports = !allowedProvider ? {
      read: (after: number) => readModelTraceReports(configDir, after),
      link: (runId: string) => modelTraceReportLink(configDir, runId),
    } : undefined;
    const fingerprintPush = modelTracePushEndpoint && inspectionReports
      ? new SubscriptionPush(join(configDir, 'mobile-modeltrace-push.json'), disk.current.macId, modelTracePushEndpoint,
        mobileId => disk.current.pairedMobiles.some(device => device.mobileId === mobileId),
        undefined, async after => {
          await bridge.syncInspectionReports();
          const page = await inspectionReports.read(after);
          if (page) return { findings: page.reports.map(report => ({ id: report.runId, at: report.finishedAt, sequence: report.sequence })),
            nextAfter: page.nextAfter };
          const legacy = await latestModelTraceAlert(configDir);
          return { findings: legacy ? [legacy] : [], nextAfter: null };
        }) : undefined;
    const relaySetup = new RelaySetup(createRelayAgentCatalog(hostOptions, () => host.bot?.models() ?? []),
      createRelayDeployment(relayProxy?.origin), gatewayOrigin);
    const bridge: MobileBridge = new MobileBridge(transport, {
      macId: disk.current.macId, hostname: hostname().slice(0, 128) || 'Mac',
      get magpieVersion() { return gateway().version || 'Magpie'; },
      get gatewayPort() {
        const url = new URL(gatewayOrigin());
        return Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
      },
    }, disk, host, relayProxy?.origin, createArenaCaller(configDir, disk.current.exchangeKey, allowedProvider), subscriptions, push,
    createModelTraceCaller(configDir, allowedProvider), fingerprintPush, inspectionReports);
    // An open native frame can keep the previous page script after an update.
    const [pageScript, quotaScript] = await Promise.all([
      readFile(new URL('../page/page.js', import.meta.url)), quotaAnalysisScript().then(script => script.arrayBuffer()),
    ]);
    const sessionSecret = createHmac('sha256', disk.current.exchangeKey)
      .update('magpie-mobile-bridge-page-session-v1\0').update(pageScript).update(Buffer.from(quotaScript)).digest('base64url');
    const page = serveBindingPage(port, bridge, sessionSecret, {
      apkUrl: process.env.MAGPIE_MOBILE_APK_URL || options.apkUrl,
      appVersion: process.env.MAGPIE_MOBILE_APP_VERSION || options.appVersion,
      iosPublicUrl: process.env.MAGPIE_MOBILE_IOS_PUBLIC_URL || options.iosPublicUrl,
      tfContact: process.env.MAGPIE_MOBILE_TF_CONTACT || options.tfContact,
    }, relaySetup, {
      async subscriptions() {
        const include = await host.desktopSubscriptionFilter(gateway().version);
        return subscriptionReader()(include);
      },
      usage: host.readUsage, accounts: () => host.desktopQuotas(gateway().version),
      windowUsage: allowedProvider ? undefined : host.desktopQuotaUsage,
    });
    let stopping: Promise<void> | undefined;
    const stop = () => {
      if (stopping) return stopping;
      relaySetup.shutdown();
      bridge.stop();
      stopping = Promise.resolve(page.stop(true)).finally(release);
      return stopping;
    };
    const onExit = () => { void stop().catch(() => console.error('Magpie Mobile：绑定服务关闭失败')); };
    process.once('exit', onExit);
    bridge.start();
    return async () => {
      process.removeListener('exit', onExit);
      await stop();
    };
  } catch (error) { release(); throw error; }
}

export function startStandalone(configDir: string, options: BridgeOptions, executable: string) {
  return serveBridge(configDir, options, () => readLiveGateway(configDir), executable);
}

async function start(configDir: string, options: BridgeOptions, attempts = 20): Promise<void> {
  try {
    if (usesLaunchAgent(configDir)) return;
    const gateway = readGateway(configDir);
    // A one-shot Magpie command must not take the gateway process's bridge lock.
    const running = gateway?.pid === process.ppid && await serveBridge(configDir, options, () => gateway);
    if (!running && attempts > 0) later(() => void start(configDir, options, attempts - 1), 500);
  } catch {
    console.error('Magpie Mobile：绑定服务未启动，请检查本机端口与插件选项');
  }
}

export default {
  id: 'magpie-plugin-mobile',
  async server(input: { directory?: string }, options: BridgeOptions = {}) {
    later(() => void start(input.directory || process.cwd(), options), 0);
    return {};
  },
};
