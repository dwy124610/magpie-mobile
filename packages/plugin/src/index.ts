import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers';
import { MobileBridge } from './bridge';
import { loopbackGateway } from './host/access';
import { createSubscriptionReader } from './host/subscriptions';
import { SubscriptionPush } from './subscriptionPush';
import { createMagpieHost } from './host';
import { IdentityStore } from './identity';
import { lockBridge } from './lock';
import { serveBindingPage } from './page';
import { TransportSettings } from './transport';
import { createRelayAgentCatalog } from './relayAgents';
import { createRelayDeployment } from './relayDeploy';
import { RelaySetup } from './relaySetup';
import { createArenaCaller } from './arena';
import { createModelTraceCaller, latestModelTraceAlert } from './modelTrace';

interface Options {
  relayUrl?: string;
  port?: number;
  allowedProvider?: string;
  modelTracePushUrl?: string;
  apkUrl?: string;
  appVersion?: string;
  iosPublicUrl?: string;
  tfContact?: string;
}
const later = (fn: () => void, delay: number) => (setTimeout(fn, delay) as unknown as NodeJS.Timeout).unref();

async function start(configDir: string, options: Options, attempts = 20): Promise<void> {
  try {
    let gateway: { addr?: string; pid?: number; version?: string } | undefined;
    try { gateway = JSON.parse(await readFile(join(configDir, 'gateway.json'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    // One-shot magpie commands also load the plugin, but must never take the bridge from the serving process.
    if (gateway?.pid !== process.ppid) {
      if (attempts > 0) later(() => void start(configDir, options, attempts - 1), 500);
      return;
    }
    const release = lockBridge(configDir);
    if (!release) {
      if (attempts > 0) later(() => void start(configDir, options, attempts - 1), 500);
      return;
    }
    try {
      const gatewayUrl = loopbackGateway(process.env.MAGPIE_ADDR || gateway.addr || '127.0.0.1:3425');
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
      const hostOptions = { configDir, gatewayUrl, allowedProvider, pinSalt: disk.current.exchangeKey,
        exe: process.env.MAGPIE_EXE, adminKey: process.env.MAGPIE_MOBILE_ADMIN_KEY,
        webUrl: process.env.MAGPIE_MOBILE_WEB_URL, webKey: process.env.MAGPIE_MOBILE_WEB_URL ? process.env.MAGPIE_WEB_KEY : undefined };
      const host = createMagpieHost(hostOptions);
      const subscriptions = createSubscriptionReader(gatewayUrl, disk.current.exchangeKey, allowedProvider);
      const pushEndpoint = process.env.MAGPIE_MOBILE_QUOTA_PUSH_URL;
      const modelTracePushEndpoint = options.modelTracePushUrl?.trim() || pushEndpoint;
      const push = pushEndpoint ? new SubscriptionPush(join(configDir, 'mobile-quota-push.json'), disk.current.macId, pushEndpoint,
        mobileId => disk.current.pairedMobiles.some(device => device.mobileId === mobileId && device.shareSubscriptions && device.quotaNotifications),
        subscriptions) : undefined;
      const fingerprintPush = modelTracePushEndpoint && !allowedProvider
        ? new SubscriptionPush(join(configDir, 'mobile-modeltrace-push.json'), disk.current.macId, modelTracePushEndpoint,
          mobileId => disk.current.pairedMobiles.some(device => device.mobileId === mobileId),
          undefined, () => latestModelTraceAlert(configDir)) : undefined;
      const relaySetup = new RelaySetup(createRelayAgentCatalog(hostOptions, () => host.bot?.models() ?? []),
        createRelayDeployment(relayProxy?.origin), gatewayUrl);
      const bridge = new MobileBridge(new TransportSettings(configDir, options.relayUrl), {
        macId: disk.current.macId, hostname: hostname().slice(0, 128) || 'Mac', magpieVersion: gateway.version || 'Magpie',
        gatewayPort: Number(new URL(gatewayUrl).port) || (gatewayUrl.startsWith('https:') ? 443 : 80),
      }, disk, host, relayProxy?.origin, createArenaCaller(configDir, disk.current.exchangeKey, allowedProvider), subscriptions, push, createModelTraceCaller(configDir, allowedProvider), fingerprintPush);
      // An open native frame can keep the previous page script after an update.
      const pageScript = await readFile(new URL('../page/page.js', import.meta.url));
      const sessionSecret = createHmac('sha256', disk.current.exchangeKey)
        .update('magpie-mobile-bridge-page-session-v1\0').update(pageScript).digest('base64url');
      const page = serveBindingPage(port, bridge, sessionSecret, {
        apkUrl: process.env.MAGPIE_MOBILE_APK_URL || options.apkUrl,
        appVersion: process.env.MAGPIE_MOBILE_APP_VERSION || options.appVersion,
        iosPublicUrl: process.env.MAGPIE_MOBILE_IOS_PUBLIC_URL || options.iosPublicUrl,
        tfContact: process.env.MAGPIE_MOBILE_TF_CONTACT || options.tfContact,
      }, relaySetup);
      process.once('exit', () => { relaySetup.shutdown(); void page.stop(true); bridge.stop(); release(); });
      bridge.start();
    } catch (error) { release(); throw error; }
  } catch {
    // Do not log upstream exception objects: they may hold raw vendor or config data.
    console.error('Magpie Mobile：绑定服务未启动，请检查本机端口与插件选项');
  }
}

export default {
  id: 'magpie-plugin-mobile',
  async server(input: { directory?: string }, options: Options = {}) {
    later(() => void start(input.directory || process.cwd(), options), 0);
    return {};
  },
};
