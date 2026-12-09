# 开发、部署与验收

## 本地开发

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
```

工作区使用 Bun hoisted linker。Expo 的原生模块自动链接要求每个 Gradle 复合构建只有一个真实路径。变更 linker 后，重新生成本项目的原生工程与依赖，不要复用其他项目的 Pods 或 Gradle 构建目录。

- `packages/protocol`：共享 schema、配对 URI、房间身份和加密 RPC。
- `packages/relay`：Bun HTTP/WSS，默认监听 `127.0.0.1:8787`。运行 `bun run relay` 可本地启动。
- `packages/plugin`：在 Bun install 后，用 `magpie plugin add ./packages/plugin` 安装本地工作区插件；只在已确认允许读写的宿主运行。Magpie Web 的启动页通过相对路径 `_magpie/service/` 访问绑定页，原生侧边栏使用回环服务。端口默认 `45673`，可在插件选项调整。隔离环境不允许下载宿主自带的 Bun 时，可以在启动测试宿主前设置 `MAGPIE_BUN` 指向已安装的 Bun 绝对路径。
- `apps/mobile`：Expo 原生 App。二维码默认指向生产 WSS，配对也支持输入链接。不要打印或截屏尚未使用的配对链接或二维码。
- 只有宿主必须经代理才能连接线上中继时，才给宿主进程设置 `MAGPIE_MOBILE_RELAY_PROXY`，例如 `http://127.0.0.1:45684`。只接受无凭证的 HTTP(S) 代理地址；未设置时保持直连。此设置只用于插件的 WSS CONNECT，TLS 验证与配对链接的中继域名不变，不能影响本机页面、网关调用或回环 `ws:`。

## 构建全功能版 Mac 安装包

在 `codex/mobile-full` 通过类型检查和测试后，在 Apple 芯片 Mac 上运行 `bun run plugin:pack:macos`。产物位于 `dist/macos/`，本机验收包的文件名以 `-local.pkg` 结尾。安装包会把助手放在当前用户的 `~/Applications`，点「安装或升级」后由 macOS 管理后台桥接。

正式分发时，在同一验收提交使用 `MAGPIE_MACOS_APP_IDENTITY` 和 `MAGPIE_MACOS_INSTALLER_IDENTITY` 指定本机钥匙串中的 Developer ID 签名身份，用 `MAGPIE_MACOS_NOTARY_PROFILE` 指定已有的公证钥匙串配置，再运行 `bun run plugin:pack:macos --distribution`。构建会提交公证、附加并验证票据。

后台桥接使用原有 Magpie 配置目录及固定插件入口。其他插件重载时桥接继续运行，网关恢复后重新读取实时状态。全功能版的选项继续来自原插件登记记录。对仅传给原插件进程的网关管理、代理等环境变量，安装助手会检查当前用户后台服务的环境能否继承相同值。无法继承时保留原安装，并显示需要核对的变量名。

## 更新 Mac 上已有的本地插件包

从仓库根目录打包，再使用固定入口更新本机 Magpie：

```sh
bun run plugin:pack
package="dist/npm/magpie-plugin-mobile-full-$(bun -p 'require("./packages/plugin/package.json").version').tgz"
bun scripts/verify-plugin-package.ts "$package"
python3 scripts/install-local-plugin.py "$package"
```

更新脚本适用于已在 `~/.local/share/magpie-mobile/` 安装并启用的本地包。首次把注册迁到 `~/.local/share/magpie-mobile/current`，以后只原子切换该链接指向的发行目录。原有插件选项和配对数据继续使用。脚本等待新进程提供正确的页面资源，验证连接及配对状态，失败时切回之前的包。按实际打包输出替换命令里的安装包文件名。

每次更新都在原生 Magpie 中打开侧栏「插件 → 移动端操控」。Magpie 原生侧栏的页面令牌关联注册路径，切换安装来源时旧页面可能返回 404 或提示「页面没有响应」。先回「插件」刷新目录，再进入「移动端操控」点「重试」。确认设备绑定页显示正确的中继、配对设备与本次更新入口，再切回「插件」并重新打开「移动端操控」。验收以两次打开原生页面的结果为准。

## 自用高权限版 npm 发布

在 `codex/mobile-full` 从已验收的提交构建 `magpie-plugin-mobile-full`。社区版 `magpie-plugin-mobile` 由 `main` 单独发布。

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run plugin:pack
package="dist/npm/magpie-plugin-mobile-full-$(bun -p 'require("./packages/plugin/package.json").version').tgz"
bun scripts/verify-plugin-package.ts "$package"
```

预检通过后运行 `npm publish "$package" --access public`。发布后核对 `npm view magpie-plugin-mobile-full dist-tags version`，在独立 Magpie 配置用 `magpie plugin add npm:magpie-plugin-mobile-full` 安装，再打开「移动端操控」，核对配对和高权限入口。走本地安装时先解包，再用包含 `package.json` 的目录安装。更新已登记的自用本地包时使用上面的本机安装流程。

## 订阅额度后台通知

推送通道默认不配置，只读额度和曲线仍可使用。使用独立的 HTTPS 测试实例，启用反向代理 `/v1/quota-push/`。在中继运行环境配置 `MAGPIE_QUOTA_PUSH_DB`（可写的私有 SQLite 路径）和 `MAGPIE_EXPO_PUSH_ACCESS_TOKEN`。桌面宿主的 `MAGPIE_MOBILE_QUOTA_PUSH_URL` 与手机构建时的 `EXPO_PUBLIC_MAGPIE_QUOTA_PUSH_URL` 均指向该实例的完整 HTTPS 路径。手机构建另设 `EXPO_PUBLIC_MAGPIE_EXPO_PROJECT_ID`。iOS 和 Android 分别配置测试项目的 APNs 与 FCM 凭据，Android 客户端用 `MAGPIE_ANDROID_GOOGLE_SERVICES_FILE` 指定仓库外的配置文件。

新设备从「已授权移动设备」授权额度和后台通知，再在 App 完成系统权限和送达验证。推送载荷只有通用提醒、电脑标识和告警标识，额度资料经配对加密连接加载。测试时分别记录服务回执、锁屏或退出后收到通知、点击跳转和撤销后的投递结果。模拟器注入只作为通知界面和跳转证据。

## 线上中继

从经过本地协议测试的工作区构建服务器架构的单文件 Bun 可执行程序：

```sh
bun build --compile --target=bun-linux-x64-baseline packages/relay/src/cli.ts \
  --outfile=dist/relay/magpie-mobile-relay
```

`packages/relay/deploy/` 提供 systemd 和 Nginx 配置。生产通过既有 443 入口按 `magpie.dwy520ryj.xin` 的 SNI 转到 `127.0.0.1:10444`，Nginx 在该端口终止 TLS，再代理到 systemd 守护的 `127.0.0.1:8787`。不要用本服务抢占现有 443 监听或修改其他 SNI 项。端口 80 上仅保留独立 ACME webroot 与 HTTPS 跳转；由已有 ACME 定时任务续签，续签后先检查再 reload Nginx。此域名关闭访问日志。业务密文、配对和授权表都只在中继内存，不写盘。

```sh
curl -fsS https://magpie.dwy520ryj.xin/health
bun scripts/relay-probe.ts
```

探针使用随机合成身份验证健康检查、Mac 和手机认证、HTTPS 配对、加密 RPC、trace 订阅和解绑。不会读本机 Magpie，不会访问模型供应商。

### 自建中继

#### 手动部署案例 · Ubuntu VPS + Docker + Caddy

准备有 `sudo` 权限的 SSH 账号，把 `relay.example.com` 换成你的域名并将 DNS 的 `A` 记录指向 VPS 公网 IPv4。只有服务器具备可达的公网 IPv6 时才设置 `AAAA`。在云安全组和系统防火墙放行 TCP 80、443，使用 `sudo ss -ltnp` 确认端口可用。已有反向代理时，按下文把中继接入现有站点。

**1. 在已运行 Magpie Mobile 插件的 Mac 上上传中继。** 本机端口默认为 `45673`。把 `ubuntu@203.0.113.10` 替换为你的 SSH 目标，也可使用 `~/.ssh/config` 中的别名。自定义 SSH 端口时使用 `scp -P 端口` 和 `ssh -p 端口`。

```sh
relay_bundle=$(mktemp) &&
curl --noproxy '*' -fS http://127.0.0.1:45673/magpie-mobile-relay.js -o "$relay_bundle" &&
scp "$relay_bundle" ubuntu@203.0.113.10:~/magpie-mobile-relay.js &&
rm -f "$relay_bundle" &&
ssh ubuntu@203.0.113.10
```

也可以从有仓库访问权限的工作区执行 `bun run --cwd packages/relay bundle`，上传 `packages/relay/dist/relay.js` 并保存为 VPS 上的 `~/magpie-mobile-relay.js`。

**2. 在 VPS 上启动中继和 HTTPS 代理。** 把命令中的 `relay.example.com` 替换为你的域名。中继通过 Docker 私有网络连接代理，自建中继默认免 KEY。Caddy 会签发和续期证书，证书数据保存在 `magpie-manual-caddy-data`。

```sh
sudo apt-get update
sudo apt-get install -y docker.io
sudo systemctl enable --now docker
sudo install -D -m 0644 ~/magpie-mobile-relay.js /opt/magpie-mobile-manual/relay.js
sudo tee /opt/magpie-mobile-manual/Caddyfile >/dev/null <<'CADDY'
relay.example.com {
  @relay path /health /pair/claim /ws/*
  handle @relay {
    reverse_proxy magpie-manual-relay:8787
  }
  handle {
    respond 404
  }
}
CADDY
sudo docker network create magpie-manual
sudo docker run -d --name magpie-manual-relay --network magpie-manual --restart unless-stopped \
  --cap-drop ALL --security-opt no-new-privileges \
  -v /opt/magpie-mobile-manual/relay.js:/app/relay.js:ro \
  -e RELAY_HOST=0.0.0.0 oven/bun:1.3.14 bun /app/relay.js
sudo docker run -d --name magpie-manual-caddy --network magpie-manual --restart unless-stopped \
  -p 80:80 -p 443:443 -v magpie-manual-caddy-data:/data \
  -v /opt/magpie-mobile-manual/Caddyfile:/etc/caddy/Caddyfile:ro caddy:2.11-alpine
```

**3. 在 Mac 上验证并配对。** 换成你的域名执行以下命令，确认返回 `"ok":true` 和 `"service":"magpie-mobile-relay"`。在「移动端操控 → 连接方式 → 自建 VPS」填入 `wss://relay.example.com`，保存后用手机扫描新的配对二维码。

```sh
curl -fsS https://relay.example.com/health
```

| 现象 | 检查命令或处理方式 |
| --- | --- |
| 浏览器打开中继域名显示 404 | 示例只开放 `/health`、`/pair/claim` 和 `/ws/`。用 `curl -fsS https://你的域名/health` 核对中继状态。 |
| 容器未启动 | `sudo docker ps -a --filter name=magpie-manual`，再用 `sudo docker logs magpie-manual-relay` 看启动日志。 |
| HTTPS 证书未签发 | `sudo docker logs magpie-manual-caddy`。核对 DNS 的 A/AAAA 记录、云安全组、防火墙和 80/443 的监听。 |
| 服务器已经有 Nginx 或 Caddy | 用已有公网 HTTPS 站点转发 `/health`、`/pair/claim`、`/ws/`。中继可按上面的命令启动，在 `docker run` 里加入 `-p 127.0.0.1:8787:8787` 供宿主反向代理使用，跳过新的 Caddy 容器。Nginx 须转发 WebSocket Upgrade，参考 `packages/relay/deploy/nginx-tls.conf` 的 location。 |
| 只有公网 IP | 手动部署需要客户端信任且包含该 IP 的证书。也可以使用下面的 Agent 安装，让内置安装器处理公网 IP 证书。 |

#### Agent 安装

在「如何配置自建中继 → Agent 安装」选择供应商、模型和本地 CLI。服务器地址可以填写 `203.0.113.10`、`my-vps`、`ssh -p 2222 ubuntu@203.0.113.10`，或补充 `公网中继域名 relay.example.com`。点击安装后，Agent 读取这些信息并使用本机 OpenSSH 配置、已信任的主机和 SSH 密钥发起连接。连接失败的原因显示在安装日志中。服务器需要 root 或免密 sudo，安装器使用 Debian、Ubuntu 或 CentOS 系统及公网 80、443。完成后可直接填入通过验证的中继地址。

局域网由 Mac 插件启动内嵌中继，默认监听 18787。绑定页服务继续只监听回环地址。iOS 为私网 IPv4 配置 ATS 例外并声明本地网络用途。Android 的网络安全配置允许明文 HTTP 和 WebSocket，应用通过配对协议只接受 loopback 和约定的私网 IPv4 明文地址。当前 Android 构建的 target SDK 为 36。 [Apple ATS 例外](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsexceptiondomains) · [Android 本地网络权限](https://developer.android.com/privacy-and-security/local-network-permission)

### 官方 KEY 和流量

官方服务必须设置 `MAGPIE_RELAY_REQUIRE_KEY=1`，启用 KEY 校验及计量；自建和局域网中继默认免 KEY。Mac 首次配置官方中继时必须填写有效 KEY，保存前使用独立身份完成中继鉴权；缺失、无效、吊销或耗尽均拒绝保存，不改变原连接和配对。已保存的 KEY 留空时沿用并重新验证。历史无 KEY 配置不能继续连接官方中继。

使用 `MAGPIE_RELAY_QUOTA_DB` 指定 CLI 和服务共用的 SQLite 文件，默认是 `/var/lib/magpie-mobile-relay/quota.sqlite`。systemd 模板提供 `0700` 的持久化目录。CLI 以服务数据库及目录的授权身份执行，并给 SQLite 附属文件保留写权限。使用 `DynamicUser` 的系统上，确认 `StateDirectory` 实际挂载与属主后再运行维护命令。

```sh
magpie-mobile-relay key create --label core-testers
magpie-mobile-relay key create --quota unlimited --label owner
magpie-mobile-relay key list
magpie-mobile-relay key revoke <key_id>
```

`create` 默认每把 KEY 为一次性 10 GB（10,000,000,000 字节）；仅自用 KEY 显式使用 `--quota unlimited`。不限量 KEY 仍验证身份、计量用量和支持吊销，Mac 与新手机版本显示「不限量」，旧手机协议保持兼容。CLI 也接受整数字节或 `KiB`、`MiB`、`GiB`、`GB`。

`create` 在标准输出一次性返回 `keyId` 和明文 `key`。通过安全渠道将 KEY 交给对应的 Mac 用户。SQLite 只存哈希、配额、计数、状态、标签和签发时间。吊销后，运行中的中继在下一次状态轮询关闭该 KEY 的连接。正常重启保留已落盘的用量。

用量按成功发送或入队的加密业务帧计算。配对 HTTP、认证等控制消息不计。达到配额后，该 KEY 的所有会话随即关闭。单次总量用尽后，由维护者签发新 KEY。

### 配对与会话

二维码的 `otp` 是只交给配对设备的随机秘密。`/pair/claim` 的 `otp` 字段传域分离后的核销令牌，另带绑定随机移动端 ID、公钥和设备标签的证明；中继不能利用令牌替换手机公钥。Ed25519 绑定房间 ID 与中继挑战；X25519 + HKDF 和 AES-GCM 认证两端业务帧。每次连接的加密问候协商随机会话标识，RPC 采用单调序号，防止旧帧再次触发宿主操作。线上中继可以转发或拒绝数据包，但没有业务会话密钥。手机只在 SecureStore 留存配对凭证，不保存快照。

## 宿主兼容性和联调约定

适配依据：Magpie `0.1.5297` / [`9547dade`](https://github.com/yetone/magpie/tree/9547dade6e81c2d05e5bf5d719109768efc4072f)。原生网关进程拥有 Bun 插件的 `flock`；一次性 CLI 进程不能抢锁。`hooks.ts` 是同步空函数，不把转发初始化注册成每个请求都等待的网关钩子；Bun 初始化由宿主插件加载触发。CLI 初次启动的插件清单加载时机由该版本宿主决定。

- 真实联调允许操作 Command Code Plan 和 OpenAI 的 `openai/gpt-6-luna`，其他供应商及 OpenAI 其他模型只读。正常流程、测试后还原和旧单供应商启动配置的处理统一见 [联调范围与执行约定](INTEGRATION_SCOPE.md)。不再要求为本次正常联调设置 `allowedProvider: "commandcode-plan"`。
- 部分原生操作需要宿主明确配置的管理能力。如使用网关 Admin key，只由本地进程通过 `MAGPIE_MOBILE_ADMIN_KEY` 提供，不把凭证放进插件选项、客户端、仓库或终端日志；该 key 不会把仅存在于原生 GUI 的接口变成网关接口。
- 账号启停和改名通过 `/v1/magpie/admin/` 调用，需要显式配置 Admin key。解除冷却通过回环网关的 `/v1/magpie/unrest` 调用。
- Agent Fast 档位仍使用本机原生 Web 桥。插件默认从 `web-page.json` 读取配置，独立 `magpie web` 可由宿主环境提供 `MAGPIE_MOBILE_WEB_URL` 与 `MAGPIE_WEB_KEY`。只连接回环地址，Cookie 仅用于固定的本机 `/api` 接口，不下发手机或发往网关、中继。写前核对 `providers.gateway.mine/running/url`、实时网关 PID 和 `gateway.json`。白名单模式不读取该凭证，也不执行这些接口。
- 验收任选一个获准目标完成正常流程即可。真实账号缺少签到、重置卡或新增 Key 等数据时，使用下面的合成夹具验证交互，报告中注明实际环境；无需为两个目标重复全套验收。

```sh
qa_home=$(mktemp -d /tmp/magpie-mobile-qa.XXXXXX)
bun_bin=$(command -v bun)
HOME="$qa_home" XDG_CONFIG_HOME="$qa_home/.config" "$bun_bin" scripts/qa-fixture.ts
```

打开本机 `127.0.0.1:45674`（iOS）、`127.0.0.1:45675`（Android）或 `127.0.0.1:45676`（第二台 Mock Mac）的绑定页。数据为合成状态；真实 App 仍通过生产 WSS 配对、读取和发送 RPC。退出后清理该临时 HOME。真实入口测试用独立 iOS Simulator 和 Android AVD；不要影响其他已启动的模拟器或用户键鼠焦点。

## 原生构建

```sh
bash apps/mobile/scripts/build-ios.sh simulator
bash apps/mobile/scripts/build-ios.sh release <build-number>
bash apps/mobile/scripts/build-android.sh debug
bash apps/mobile/scripts/build-android.sh release
```

Android Release 由 Gradle 生成独立安装包，再用仓库外的正式 keystore 签名。构建脚本会检查签名与对齐，将产物写入 `dist/magpie-mobile-release.apk`。签名变量见脚本，不要回显密码。iOS Release 归档沿用指定 Distribution identity 与 Profile；本地导出不上传 TestFlight。达到验收门禁后按 [iOS 发布参数](IOS_RELEASE_CONFIG.md) 上传，不签发或吊销现有证书。

## 验证记录（2026-12-03）

Air 接手后在 Magpie `0.1.5418` 上的补充结果与剩余门禁见 [Air 实测记录](QA_AIR_20261203.md)。以下保留原交接环境的证据；其中的仅 CCP 范围、隔离方案和待办描述属于当时记录。后续联调使用 [当前约定](INTEGRATION_SCOPE.md)，发行结果见 [1.1.1 记录](PERFORMANCE_1.1.1.md)。

**生产中继已部署、双端签名包已构建；真实宿主全量验收和发布门禁未通过。** 以下证据不能相互替代：

| 环境 | 已观察到的结果 |
| --- | --- |
| 生产中继 | systemd 常驻并开机自启。公网 HTTPS `/health` 正常；合成身份通过 HTTPS 核销、WSS 加密 RPC、实时订阅和解绑。 |
| 实际 Magpie `0.1.5297`，隔离 HOME + 回环中继 | CLI 安装、服务进程持锁、侧边栏入口、启动页、原生服务代理、配对和白名单快照通过。快照不含真实供应商、账号、Agent 或会话；一次性 CLI 命令未中断服务。 |
| iOS Simulator 和 Android AVD，合成宿主 + 生产 WSS | 使用原生输入完成配对、重启重新进入、添加 Mock Mac、改备注、双向切换、解绑和重绑；双端核对了深浅色及四栏导航。未实测相机扫码和剪贴板按钮。 |
| 缺价显示回归，独立 HOME 的合成账本 + 生产 WSS | 双端通过 App 深链接配对；核对会话「未计价 / $0.00 / $0.75」、不完整周期金额与 Token 排行、缺价日期下钻与再次点击恢复、已知零与完整金额日期，再重启读回。实际查看了双端原生账单截图，缺价日期显示「—」，已知零保留零值标记，文字与导航无遮挡。 |
| 全仓自动化 | frozen install 无改动，`tsc --noEmit` 通过，`bun test`：62 通过、0 失败（包含原生计价、本机 Web 桥及独立审查问题回归）。覆盖加密写入、宿主变化推送、切离后停止拉取 trace、同一 Mac 重绑更换设备 ID；另验证显式 CONNECT 不改写 WSS 目标、未选模型的 OpenCode `small` 槽仍可编辑，以及缺价/已知零/部分计价的逐日与周期传播、旧版协议兼容和手机金额格式。 |
| 真实宿主的本地文件（只读） | 直接读取已存在的 `usage.jsonl`，核对 7 天、30 天的逐日用量与周期汇总一致。这次被动对账未调用网关或供应商，未将真实宿主的旧账单传到手机。 |
| Command Code 官方服务 | 单独发出一次只读订阅查询，确认现有 Key 对应有效 Coding Plan；此步骤没有跑推理或改账号。 |
| 实际 Magpie `0.1.5297`、隔离 HOME、唯一真实订阅 + 生产 WSS | 原生 Web 与网关同进程，账号列表只含 `commandcode-plan`。双端从原生侧边栏绑定，均查看了一笔实际网关请求的 HTTP 200、首 Token 耗时、Token 数、上下文构成和尝试详情，再切离实时页。双端刷新了真实配额，并在该宿主的实际请求账本验证今日/7 天/30 天、单日下钻和恢复；日条与周期汇总对账一致。 |

合成宿主还覆盖了模型主/副槽、Effort/Fast、Profile、会话摘要、模板/规则编辑、签到/重置卡、池策略和测速等交互。它不能替代 [封板验收表](ACCEPTANCE.md) 中的真实业务验证。该轮真实推理与测速只使用了隔离宿主的 Command Code Plan；正常产生的用量不能回滚。

- **TC-02**：真实主机与唯一第二台 Mock 在双端都来回切换。Android 还核对了 Mock 改名与授权删除、真实主机解绑；重绑输入工具超时，未将其计为真实重绑通过。iOS 的真主机加 Mock 场景未确认目标备注完整保存；合成宿主的结果单独记录。
- **TC-03 / TC-04**：双端均切换了原生 OpenCode 主槽、副槽和 Effort，读回宿主设置，并完成 Profile 保存、应用、重新进入后核对、长按删除。也观察到 Mac CLI 的主模型变更推到双端。自动化点击至宿主读回约 0.7–1.9 秒，CLI 下发至手机可读回约 3.3–4.0 秒（含工具开销）；未证明双向 1 秒，当前订阅也不提供 Fast。
- **TC-05**：只允许 OpenCode 会话读取。真实请求带合成项目目录；双端都显示了最后两级目录、Agent、模型及空闲状态，没有转发会话原文。后续交接批次已接入原生累计费用并完成 Android 真请求验证；iOS 本轮真实费用 UI 仍未通过，不能签收双端全项。
- **TC-07**：双端用 Thrifty 创建临时组，增加图片条件规则、设置 65% 意图阈值并固定到唯一真实账号；在原生管理接口核对保存结果，重新打开编辑器后从 App 删除。未制造实时限流或冷却。
- **TC-10**：双端单号测速真实回显（iOS 741 ms、Android 1048 ms）；Android 的自定义账号备注和 429/5xx 两个策略开关均写入、读回并还原。iOS 已确认 429 开关写入，随后在隔离宿主原子恢复；iOS 备注与双开关完整手机往返未通过。仅有一个真实席位，不具备真实池策略切换条件；新增 Key 流程只用合成凭证。

测试结束后已撤销真实隔离主机和 Mock 的全部测试授权，双端重启均回到配对页。已恢复隔离环境的模型选择、账号备注与策略默认值，删除测试组和 Profile；仅停止本轮的隔离宿主、回环隧道及 Mock，确认没有残留监听或打开的文件，再删除临时 HOME、凭证和哈希基线。现有 Magpie 继续运行。

本轮缺价回归的账单由实际 `UsageReader` 读取合成 JSONL；控制台的已知零与已知金额会话由显示夹具注入，不代表原生采集已取得真实累计费用。已查看的安全页面截图仅保存在本地忽略目录 `dist/qa/pricing-20261203-*.png`，未提交。

缺价回归结束后，已通过认证加密解绑撤销双端授权，确认宿主授权为零；双端重启均回到配对页。清空本轮回环深链接启动页后，仅停止本轮合成宿主和启动页进程；核对三个回环端口已关闭、临时目录没有打开文件，再删除本轮独立 HOME。本轮未读取或修改真实供应商配置，也未新增真实供应商请求。

### 原生计价与 Web 桥补充（交接批次）

- 在新的独立 HOME、默认拒绝的文件与网络沙盒中，只接入唯一真实 Command Code Plan。测试进程不能读取真实 HOME、数据卷别名、仓库或基线备份；仅通过两个域名的 TLS CONNECT 出站。空账号、唯一账号、原生 Web 拥有网关和插件侧边栏均独立核对。
- 只向该账号发出一笔真实正常请求，HTTP 200；原生汇总为 1 次调用、输入 58、输出 3、总计 61 Token，估算费用 USD `0.000021`，`unpriced: 0`。实际采集器及同一 Seatbelt 中构建的采集器均读回匹配的会话、周期费用和日排行，输出不含原始会话 ID、Prompt 或绝对目录。尚未做同一会话第二笔请求的真实累计差分验证。
- Android 通过生产 WSS，在 App 查看真实会话、今日/7 天/30 天费用、单日下钻和再次点击恢复；重启后独立检查确认在线并重新读回账单。组合脚本曾分别在 AX 读取和固定重连等待处退出非零，后续独立检查补齐，不把组合脚本记为一次性全绿。
- iOS 的旧专用设备出现 `simctl`、AX 与输入超时，改用新专用设备。交接前新设备 AX 已恢复、App 能启动到配对页；因用户要求快速交接，未继续新增真实费用验收。Android 本轮解绑确认，随后重绑入口定位失败，完整真实重绑仍待补。
- 原生用量按 `today/7d/30d/all` 汇总，活跃日用 `YYYY-MM-DD..YYYY-MM-DD` inclusive range 获取。单独日期会被原生静默回退为 30 天，代码拒绝 period 回显不一致。10 秒缓存、最多 4 个单日并发；历史缓存同时跟踪 `clientAgents/timeZone/dayStart/usageAliases`。原生映射后的 Agent 与会话 ID 用于合并累计费用，避免同一会话重复显示完整金额；读取授权仍先按原始 Agent 检查。
- 独立只读审查发现的 4 项问题已修正并加入回归：Web trace 缺少 PID 的错误假设；Codex 关闭加速时遗留 Fast pick；映射 Agent 的会话重复计费；修改用量别名后历史日排行缓存不刷新。关闭 Agent 加速遇到模型全局加速时，在写入前明确要求先在 Mac 关闭，避免修改其他 Agent 的模型级策略。Fast 和解除冷却仍只有本地 HTTP 契约测试及源码核对，不能记为真实原生写入通过。
- 本批次结束：测试授权为零，两个 App 重启均到配对页，浏览器入口清空；仅停止本批次隔离宿主、邀请页和 TLS 隧道，核对 `45680–45684` 均无监听、私有目录无打开文件，删除临时 HOME、凭证副本、原始证据和基线备份。真实供应商、认证、插件、Profile 和网关键文件逐字节一致，真实设置只有 `window/windowAt` 变化。36 个初始 JSON 中有 13 个发生运行期变化，未以备份覆盖正在运行的宿主。上游实际用量不可回滚。

跨电脑交接、附件校验和未完成项见 [Air 交接](HANDOFF_AIR.md)。本批次没有上传 TestFlight。

### 当时的正式验收阻塞（历史记录）

- 当前宿主的 [账号接口](https://github.com/yetone/magpie/blob/9547dade6e81c2d05e5bf5d719109768efc4072f/internal/gateway/accounts_list.go#L74-L85) 先调用 `provider.All()`，再按 `provider` 参数筛选。账号发现可能写入其他登录；配额读取也可能进入全量枚举。直接关掉发现则会使真实 Command Code Plan 订阅不可用。白名单模式不调用这些路径，也不执行可能重建全局模型目录或账号状态的 Agent、整机 Profile、路由组和一键签到写入。
- 同日对照上游公开发行版 [`v0.1.5434`](https://github.com/yetone/magpie/releases/tag/v0.1.5434) 源码：账号列表仍先枚举，缓存配额仍调用全量 `All()`，`agent-models` 仍只返回模型引用。升级到该版不能解除上述范围限制；未安装或运行该版本。
- 当前网关的 Agent 模型列表不足以确认 Fast 选项，不能从旧缓存写入。插件已接入原生 Web 的最新选项、Fast 和单席位解除冷却接口，并校验 Web 拥有当前网关；这些写入仍待真实原生环境验证。实际 Command Code Plan 模型目录未声明 Fast，订阅也未提供签到与重置卡操作，缺少的数据形态只能在另一个独立 HOME 构造。原生网关不接受无成员路由组，Codex 通用重置不能代替按窗口重置。
- **TC-05 / TC-09 计价**：非白名单模式已使用原生有效价格与会话累计用量，Android 真实费用 UI 见上节；iOS 同批次验证尚未完成。白名单模式仍只被动读取 JSONL，不调用会枚举全部供应商的原生汇总或分页接口，会话费用缺失时标为未计价。协议保留 v1 数字字段，新增可选 `costComplete`；新版手机仅将 `true` 当作完整金额，旧插件缺失该字段时也显示「未计价」。逐日、逐周期和逐模型/Agent 传播缺价状态，明确记录的零仍显示 `$0.00`，金额不全时排行按 Token 排序。旧版手机会忽略新增字段，需更新 App 获得显示修复；这些修正不代表双端全量验收通过。
- 混合供应商宿主仍需在发现、读取和写入前就强制指定供应商的接口。真实场景测试采用单独的临时 HOME，先用空宿主证明其他账号不可见，验证禁止读取真实 HOME/数据卷别名以及直连非允许端口，再接入唯一订阅。测试进程不能读写真实 HOME，也未停止现有服务。真实宿主 `providers.json` 等 6 个文件与基线逐字节相同；运行中的宿主另有 `settings.json` 窗口位置及 `logins.json` 登录观测时间更新，未用备份覆盖。

### 本地产物

- iOS `1.1.1 (6)`：`dist/ios/build-6.NgIJne/export/MagpieMobile.ipa`（稳定链接 `dist/ios/MagpieMobile-1.1.1-6.ipa`）。SHA-256：`8a1780d7fdcbaba87f19f3647be47ea0555fce198078b250bf37572216923d72`。App Store Connect 回读 `VALID`、未过期，已在 `Core Testers` 内部测试。
- Mac 插件 `1.1.1`：`dist/npm/magpie-plugin-mobile-1.1.1.tgz`。SHA-256：`a661c3ac6d0c2a8677e3dbfa653eb45f29106192301f338e06d6c73d162db089`。公开 npm `latest` 为 `1.1.1`。
- Android `1.1.0 (3)`：`dist/magpie-mobile-release.apk`。1.1.1 源码未另发 Android `versionCode`。
- Android `1.0.0 (1)` 交接包 SHA-256：`a7b7cea5c94722cacb926d2a6bc385dcd146fa90631d9bae8ee43ca90937f64e`。
- iOS `1.0.0 (2)`：`dist/ios/build-2.7kJOUn/export/MagpieMobile.ipa`，SHA-256：`1754605f5b49c379c160e94605a7fa49bae3efe8b9b2457bbc9631b378305b0c`。这是早期本地构建号，已被 `1.1.1 (6)` 取代。

### 模型指纹巡检

自用版 Magpie Mobile 配合独立的 [Magpie 模型指纹插件](https://github.com/dwy124610/model-trace-batch) 使用。为指纹插件开启 `mobileBridge` 后，在手机「更多 → 模型指纹」选择账号和模型、启动检测、复检、查看结果或按北京时间保存巡检设置。停用账号需要为指纹插件配置本机管理网关键，并逐个确认。

「号池管理」中的供应商「管理模型」和账号「可用模型」保存到同一台 Mac。账号启停、改名与模型范围编辑需要给移动桥接配置 Magpie 的「管理 Magpie · 仅本机」网关键。可将专用网关键保存为 Magpie 配置目录下的 `mobile-admin-key` 文件，当前用户拥有且权限为 `0600`。原有 `MAGPIE_MOBILE_ADMIN_KEY` 设置优先。重启移动桥接后生效，沿用当前配对。

在 Mac 的「模型指纹批检 → 官方 ChatGPT 巡检」开启 Luna 自动处置。业务请求最终返回 5xx 且能确定官方订阅账号时，后台定向检测该账号。两轮均可信判为 Luna 才会停用，定期复测确认非 Luna 后恢复。失败、停用、拒停和恢复结果可在「移动端操控 → 巡检记录」查看。单账号超过 20 个在途请求持续两个采样点时单独提醒。

后台提醒使用 Expo/APNs，手机在模型指纹页单独开启授权。锁屏只显示通用提醒，点击通知后从原配对电脑读取对应批次。

使用独立推送中继时，把插件的 `modelTracePushUrl` 选项和手机构建的 `EXPO_PUBLIC_MAGPIE_MODELTRACE_PUSH_URL` 都设为中继的完整 HTTPS 路径（含 `/v1/quota-push/`）。保留现有配对的 `relayUrl`。构建时通过 `EXPO_PUBLIC_MAGPIE_EXPO_PROJECT_ID` 指定项目，通过 `MAGPIE_IOS_PROVISIONING_PROFILE` 指向本机安装的生产 APNs 描述文件。只有测试设备收到通知才能验证实际送达。
