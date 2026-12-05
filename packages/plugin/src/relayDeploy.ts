import { isIP } from 'node:net';
import { domainToASCII, fileURLToPath } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';
import { HostError } from './hostContract';
import { probeVps } from './transport';

function relayHost(value: string) {
  const input = value.trim().toLowerCase().normalize('NFC');
  const ip = input.startsWith('[') && input.endsWith(']') ? input.slice(1, -1) : input;
  if (!ip.includes('%') && isIP(ip)) return ip;
  if (/^[\p{L}\p{N}.-]+$/u.test(input)) {
    const domain = domainToASCII(input.replace(/\.$/, ''));
    const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    if (!isIP(domain) && domain.length <= 253 && domain.includes('.') && domain.split('.').every(part => label.test(part))) return domain;
  }
  throw new HostError('BAD_REQUEST', '请输入有效的 IP 地址或完整域名，省略协议、端口和路径');
}

const sshArgs = [
  '/usr/bin/ssh', '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes',
  '-oForwardAgent=no', '-oControlMaster=no', '-oControlPath=none', '-oConnectTimeout=5',
  '-oServerAliveInterval=4', '-oServerAliveCountMax=2', '-oLogLevel=ERROR',
];

export type RelayTarget = { sshHost: string; sshUser?: string; sshPort?: number; relayHost?: string };

function sshCommand(target: RelayTarget) {
  const { sshHost, sshUser, sshPort } = target;
  // OpenSSH expands config tokens using the destination. Accept only a literal host/alias and simple user.
  const literal = sshHost.replace(/^\[([^\]]+)\]$/, '$1');
  const host = /^[\p{L}\p{N}.-]+$/u.test(literal) && /[^\x00-\x7f]/.test(literal) ? relayHost(literal) : literal;
  if ((!(isIP(host) && !host.includes('%')) && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(host)) ||
      (sshUser !== undefined && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(sshUser))) {
    throw new HostError('BAD_REQUEST', 'SSH 目标请使用独立的主机、登录用户和端口字段');
  }
  return [...sshArgs, ...(sshUser ? ['-l', sshUser] : []), ...(sshPort ? ['-p', String(sshPort)] : []), '--', host];
}

function sshError(detail: string) {
  if (/host key verification failed|host identification has changed|no .*host key is known/i.test(detail)) {
    return 'SSH 主机尚未受信任或指纹已变更，请核实后在本机终端连接一次';
  }
  if (/permission denied|authentication failed/i.test(detail)) return 'SSH 登录失败，请检查本机密钥和该地址的 SSH 用户配置';
  if (/sudo:|password is required/i.test(detail)) return '安装需要 root 或已配置免密 sudo 的 SSH 用户';
  if (/could not resolve|name or service not known/i.test(detail)) return '无法解析域名，请检查 DNS';
  return '本机无法通过 SSH 连接服务器，请检查地址、网络和 SSH 端口';
}

export async function connectRelayTarget(target: RelayTarget, signal: AbortSignal) {
  const args = sshCommand(target);
  let address = target.relayHost;
  if (!address) {
    // Let OpenSSH resolve HostName (including an alias) without opening an SSH connection.
    const [exe, ...options] = args;
    const config = Bun.spawn([exe!, '-G', ...options], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 5_000, signal });
    const [code, output] = await Promise.all([config.exited, new Response(config.stdout).text()]);
    signal.throwIfAborted();
    address = code === 0 ? /^hostname (\S+)$/m.exec(output)?.[1] : undefined;
    if (!address) throw new HostError('BAD_REQUEST', '请提供手机连接使用的公网 IP 或域名');
  }
  const endpoint = relayHost(address);
  const child = Bun.spawn([...args, 'if [ "$(id -u)" != 0 ]; then sudo -n true; fi'], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', timeout: 8_000, signal,
  });
  const [code, detail] = await Promise.all([child.exited, readDiagnostic(child.stderr)]);
  signal.throwIfAborted();
  if (code !== 0) throw new HostError('UNAVAILABLE', sshError(detail));
  return endpoint;
}

async function* chunks(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally { reader.releaseLock(); }
}

async function readDiagnostic(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let detail = '';
  for await (const chunk of chunks(stream)) {
    detail = (detail + decoder.decode(chunk, { stream: true })).slice(-4096);
  }
  return detail + decoder.decode();
}

const steps: Record<string, string> = {
  environment: '已连接 SSH，正在检查 Linux 系统与安装权限',
  docker: '正在安装并启动 Docker',
  images: '正在获取中继运行环境与 TLS 代理镜像',
  start: '正在启动 Magpie 中继与 TLS 代理',
  existing: '发现同地址的 Magpie 中继，继续验证',
  deployed: '中继与 TLS 代理已启动',
};

const failures: Record<string, string> = {
  platform: '自动安装支持使用 systemd 的 Debian、Ubuntu 和 CentOS；其他系统请使用手动配置',
  docker: '无法安装或启动 Docker，请检查系统软件源及服务器权限',
  centos_docker: '此 CentOS 版本需要预装可运行的 Docker；仅 CentOS Stream 9/10 支持自动安装 Docker',
  docker_key: 'Docker 软件源的签名公钥指纹不匹配，安装已停止',
  ports: '服务器的 80 或 443 端口已被其他服务占用，请使用手动配置',
  conflict: '服务器上已有其他部署或安装正在进行，为避免覆盖已停止本次安装',
  upload: '服务器未完整接收中继文件，请检查 SSH 连接后重试',
  images: '无法拉取 Docker 镜像，请检查服务器到镜像仓库的网络',
  start: '中继或 TLS 代理启动失败，请检查服务器的 Docker 状态',
};

async function listenSteps(stream: ReadableStream<Uint8Array>, log: (text: string) => void) {
  const decoder = new TextDecoder();
  let rest = '';
  let failure: string | undefined;
  const reported = new Set<string>();
  for await (const chunk of chunks(stream)) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop()!.slice(-512);
    for (const line of lines) {
      const [tag, code] = line.trim().split(' ');
      if (!code) continue;
      if (tag === 'STEP' && Object.hasOwn(steps, code) && !reported.has(code)) {
        reported.add(code);
        log(steps[code]!);
      }
      if (tag === 'FAIL' && Object.hasOwn(failures, code)) failure = failures[code];
    }
  }
  return failure;
}

export async function relayBundle() {
  const bundled = Bun.file(new URL('../relay/relay.js', import.meta.url));
  if (await bundled.exists()) return bundled;
  const result = await Bun.build({
    entrypoints: [fileURLToPath(new URL('../../relay/src/cli.ts', import.meta.url))],
    target: 'bun', format: 'esm', env: 'disable',
  });
  if (!result.success || !result.outputs[0]) throw new HostError('UNAVAILABLE', '找不到插件的中继安装文件');
  return result.outputs[0];
}

export type DeployRelay = (target: RelayTarget, publicHost: string, signal: AbortSignal, log: (line: string) => void) =>
  Promise<Awaited<ReturnType<typeof probeVps>>>;

export function createRelayDeployment(proxy?: string): DeployRelay {
  return async (target, host, signal, log) => {
    log('正在连接服务器');
    // The package ships the same relay built from this repository, with no remote checkout or model-generated shell.
    const script = Bun.file(new URL('../relay/install.sh', import.meta.url));
    const payload = await relayBundle();
    const [source, installer] = await Promise.all([payload.arrayBuffer(), script.text()]);
    signal.throwIfAborted();
    const endpoint = isIP(host) === 6 ? `[${host}]` : host;
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    const args = [installer, '--', endpoint, isIP(host) ? 'ip' : 'domain', String(source.byteLength)].map(quote).join(' ');
    const remote = `if [ "$(id -u)" = 0 ]; then exec bash -c ${args}; else exec sudo -n bash -c ${args}; fi`;
    const child = Bun.spawn([...sshCommand(target), remote], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const stop = () => { try { child.stdin.end(); } catch { /* SSH already closed. */ } };
    signal.addEventListener('abort', stop, { once: true });
    const deadline = setTimeout(stop, 8 * 60_000);
    const hardStop = setTimeout(() => child.kill('SIGKILL'), 8 * 60_000 + 8_000);
    let forceStop: ReturnType<typeof setTimeout> | undefined;
    const killIfStuck = () => { forceStop = setTimeout(() => child.kill('SIGKILL'), 8_000); };
    signal.addEventListener('abort', killIfStuck, { once: true });
    const output = listenSteps(child.stdout, log);
    const diagnostic = readDiagnostic(child.stderr);
    try {
      try {
        child.stdin.write(source);
        await child.stdin.flush();
      } catch { stop(); } // The SSH exit status and its diagnostic identify the failure.
      const [code, failure, detail] = await Promise.all([child.exited, output, diagnostic]);
      signal.throwIfAborted();
      if (code !== 0) throw new HostError('UNAVAILABLE', failure || (code === 255 ? sshError(detail)
        : /sudo:/i.test(detail) ? sshError(detail) : '远程安装未完成，请检查服务器权限、系统状态和网络后重试'));
    } finally {
      stop();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      clearTimeout(deadline);
      clearTimeout(hardStop);
      clearTimeout(forceStop);
      signal.removeEventListener('abort', stop);
      signal.removeEventListener('abort', killIfStuck);
    }
    log('正在等待 TLS 证书签发，并从本机验证中继');
    const limit = AbortSignal.timeout(100_000);
    const timeout = AbortSignal.any([limit, signal]);
    let lastError: unknown;
    while (!timeout.aborted) {
      try { return await probeVps(`wss://${endpoint}`, proxy, timeout); }
      catch (error) { if (!timeout.aborted) lastError = error; }
      if (!timeout.aborted) {
        await new Promise<void>(resolve => {
          const done = () => { clearTimeout(timer); timeout.removeEventListener('abort', done); resolve(); };
          const timer = setTimeout(done, 2_500);
          timeout.addEventListener('abort', done, { once: true });
        });
      }
    }
    signal.throwIfAborted();
    const detail = lastError instanceof HostError ? `。最后一次检测：${lastError.message}` : '';
    throw new HostError('UNAVAILABLE', `TLS 中继未通过验证，请确认公网 80/443 可达，域名已解析到本机或 IP 是公网地址${detail}`);
  };
}
