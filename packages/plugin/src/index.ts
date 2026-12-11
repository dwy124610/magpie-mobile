import { createModelTraceSummaryReader } from './modelTraceSummary';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers';
import { MobileBridge } from './bridge';
import { loopbackGateway, requestJSON } from './host/access';
import { createSubscriptionReader } from './host/subscriptions';
import { SubscriptionPush } from './subscriptionPush';
import { createMarketplaceHost } from './host/marketplace';
import { IdentityStore } from './identity';
import { lockBridge } from './lock';
import { serveBindingPage } from './page';
import { quotaAnalysisScript } from './quotaAnalysis';
import { TransportSettings } from './transport';

interface Options {
  relayUrl?: string;
  port?: number;
  apkUrl?: string;
  appVersion?: string;
  iosPublicUrl?: string;
  tfContact?: string;
}
const later = (fn: () => void, delay: number) => (setTimeout(fn, delay) as unknown as NodeJS.Timeout).unref();

async function start(configDir: string, options: Options, attempts = 20): Promise<void> {
  try {
    const gatewayUrl = loopbackGateway(process.env.MAGPIE_ADDR || '127.0.0.1:3425');
    const gateway = await requestJSON({ gatewayUrl }, '/api/hello').catch(() => null) as { name?: string; version?: string } | null;
    if (gateway?.name !== 'magpie') {
      if (attempts > 0) later(() => void start(configDir, options, attempts - 1), 500);
      return;
    }
    // Start with separate pairing and connection records. Prior full-edition phones need a new invitation.
    const folder = join(configDir, 'mobile-marketplace');
    const release = lockBridge(folder);
    if (!release) {
      if (attempts > 0) later(() => void start(configDir, options, attempts - 1), 500);
      return;
    }
    try {
      const proxyAddress = process.env.MAGPIE_MOBILE_RELAY_PROXY?.trim();
      const relayProxy = proxyAddress ? new URL(proxyAddress) : undefined;
      if (relayProxy && (!['http:', 'https:'].includes(relayProxy.protocol) || relayProxy.pathname !== '/' ||
        relayProxy.username || relayProxy.password || relayProxy.search || relayProxy.hash)) {
        throw new Error('Invalid relay proxy');
      }
      const port = Number(options.port ?? 45673);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid binding page port');
      const disk = new IdentityStore(folder);
      const host = createMarketplaceHost(gatewayUrl);
      const subscriptions = createSubscriptionReader(gatewayUrl, disk.current.exchangeKey);
      const pushEndpoint = process.env.MAGPIE_MOBILE_QUOTA_PUSH_URL;
      const push = pushEndpoint ? new SubscriptionPush(join(folder, 'quota-push.json'), disk.current.macId, pushEndpoint,
        mobileId => disk.current.pairedMobiles.some(device => device.mobileId === mobileId && device.shareSubscriptions && device.quotaNotifications),
        subscriptions) : undefined;
      const bridge = new MobileBridge(new TransportSettings(folder, options.relayUrl), {
        macId: disk.current.macId, hostname: hostname().slice(0, 128) || 'Mac', magpieVersion: gateway.version || 'Magpie',
        gatewayPort: Number(new URL(gatewayUrl).port) || (gatewayUrl.startsWith('https:') ? 443 : 80),
      }, disk, host, relayProxy?.origin, subscriptions, push, createModelTraceSummaryReader(configDir));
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
      }, { subscriptions, usage: host.readUsage });
      process.once('exit', () => { void page.stop(true); bridge.stop(); release(); });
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
