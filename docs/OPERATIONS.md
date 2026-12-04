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

## 连接方式开发与验收

需求和六条正常主流程以 [transport/PRD.md](transport/PRD.md)、[transport/DESIGN.md](transport/DESIGN.md)、[transport/ACCEPTANCE.md](transport/ACCEPTANCE.md) 为准。连接方式修改保持既有配对加密、四个 Tab 和 Bot 业务结构。真实联调可操作 Command Code Plan 和 OpenAI 的 `openai/gpt-6-luna`，范围与测试后还原约定见 [INTEGRATION_SCOPE.md](INTEGRATION_SCOPE.md)。

每次交付执行 `bun run typecheck`、`bun test`、`git diff --check` 和 `bun run plugin:pack`；再从打包产物实际启动插件，验证 LAN 内嵌中继、绑定页和正常配对。官方 KEY 生命周期可用实验中继与合成身份验证，生产官方 origin 固定为 `DEFAULT_RELAY`，没有面向用户的官方地址编辑入口。

局域网真机验收分别记录 iOS / Android、系统本地网络权限和发布构建结果。没有实体 Mac / 手机、原生构建环境或真实 Magpie 账号时，如实标记未测，继续完成可执行的自动化与本地启动检查。不增加弱网、故障注入、并发压测或大量异常验收。

本次任务不部署生产中继，不开启生产强制 KEY，不签发生产套餐，不正式发布 App 或插件。下面的部署与启用说明供后续独立运维任务使用。

### 插件配置与局域网

绑定页的连接方式写入宿主配置目录下的 `mobile-transport.json`，默认 `~/.config/magpie/mobile-transport.json`，使用 `0600` 权限、fsync 和 rename。KEY 仅存本机文件与内存；状态 API 只返回 `hasOfficialKey`，不返回原文。完整 KEY 不应进入手机 vault、配对 URI、日志或仓库。

无 transport 文件且无旧 `relayUrl` 选项时，默认官方服务器。旧 `relayUrl` 仅作为无文件时的兼容后备，保存页面配置后以文件为准。局域网模式由插件在 `0.0.0.0:<lanPort>` 启动内嵌中继，Mac 自连 `ws://127.0.0.1:<lanPort>`，配对地址使用选中的私网 IPv4。绑定页 HTTP 服务仍只监听 `127.0.0.1:45673`，不向局域网开放管理页面，`hooks.ts` 仍为同步空实现。

LAN 默认端口为 `18787`；占用时提示用户选择新端口，不自动更换。手机和 Mac 需要同网、无 AP 隔离，手机不走蜂窝。首次允许手机本地网络权限和 Mac 入站连接。iOS 使用 `NSAllowsLocalNetworking` 及权限文案「用于在同一 Wi-Fi 下直连你的 Mac。」；Android 由 `apps/mobile/scripts/with-native-build.cjs` 生成发布用网络配置。应用地址校验仍禁止公网 `ws://`。构建和权限说明见[安装文档](INSTALL.md#局域网首次连接)。

修改方式或实际配对地址时，绑定页先确认，然后通知在线手机、清旧授权和 OTP、连接新中继，原 Mac 长期身份不变。手机重扫更新原记录。仅更新相同官方地址的 KEY 时保留设备授权并重新认证；重复保存相同配置不重连。

### 自建 VPS

1. 使用下文的 Bun 单文件构建命令生成目标服务器架构的 `magpie-mobile-relay`，参考 `packages/relay/deploy/` 的 systemd 和 Nginx 模板安装到自己的服务器。
2. 保持中继监听回环 `127.0.0.1:8787`，由 Nginx 提供有效 TLS 证书的 WSS 入口，并支持 WebSocket Upgrade。将模板域名、证书位置和对外监听端口替换为自己的值，保持 `/health`、`/pair/claim` 与 WebSocket 路径可访问。
3. 自建 VPS 不设置 `MAGPIE_RELAY_REQUIRE_KEY`，不启用官方配额。`GET https://你的域名/health` 应返回 `{ "ok": true, "service": "magpie-mobile-relay" }`。
4. 在 Mac 填入 `wss://你的域名[:端口]` 并测活。服务检查 `/health`，超时为 5 秒；只有地址、TLS 和服务标识有效才保存。配对后手机沿用该地址。

自建与 LAN 都使用相同加密转发协议，不计入官方套餐。公网仅支持 `wss://`，不要用公网明文地址或自签名证书替代有效 TLS。

### 官方 KEY：实验环境与 CLI

`MAGPIE_RELAY_REQUIRE_KEY` 默认关闭；仅值 `1` 或 `true` 开启。关闭时与既有免 KEY 行为相同，不创建配额库、不验证 KEY、不计量，也不向用户显示虚构余量。`startRelay` 只接受显式配额适配器，插件 LAN 不会因外层环境变量被意外启用计量。

官方配额数据库由 `MAGPIE_RELAY_QUOTA_DB` 指定，默认 `/var/lib/magpie-mobile-relay/quota.sqlite`。实验环境可使用同一用户可写的独立目录：

```sh
relay_state=$(mktemp -d /tmp/magpie-relay-quota.XXXXXX)
MAGPIE_RELAY_QUOTA_DB="$relay_state/quota.sqlite" \
  bun packages/relay/src/cli.ts key create --quota 10GiB --label "transport-test"
MAGPIE_RELAY_QUOTA_DB="$relay_state/quota.sqlite" \
  bun packages/relay/src/cli.ts key list
MAGPIE_RELAY_QUOTA_DB="$relay_state/quota.sqlite" \
  bun packages/relay/src/cli.ts key revoke KEY_ID_FROM_LIST
```

`create` 在标准输出仅给出一次完整 KEY，在标准错误输出 KEY ID；请直接交给获准使用者，不将完整 KEY 留在验收日志。`--quota` 接受整数字节或 `KiB` / `MiB` / `GiB` 后缀。`list` 输出 JSON 数组，包含 `keyId`、标签、`usedBytes` / `quotaBytes` 和状态，不输出 KEY 原文。运行吊销前，将示例的 `KEY_ID_FROM_LIST` 替换为列表中的 `keyId`；不接受明文 KEY 作对象。子命令只操作该库，不启动中继，也不要求强制开关已开启。

测试中继与 CLI 必须使用同一数据库路径和同一可写权限。以下只用于实验进程，勿套用到生产服务：

```sh
MAGPIE_RELAY_REQUIRE_KEY=1 \
MAGPIE_RELAY_QUOTA_DB="$relay_state/quota.sqlite" \
RELAY_PORT=8787 bun packages/relay/src/cli.ts
```

身份校验完成后，Mac 收到 `relay.keyRequired` 才提交已存 KEY；校验通过的 `relay.authenticated` 是开放二维码和数据同步的就绪信号。手机不提交 KEY。实验夹具必须让插件与手机使用同一个测试官方 origin；仅用测试 KEY，不修改发布版的官方地址。

配额只累加成功发出或入队的出站加密 JSON 信封的 UTF-8 字节数，双向合计；控制帧、健康检查和配对欢迎包不计。一次性总量不按月重置。每 2 秒或累计新增 1 MiB 刷盘，正常关闭 / 停服再刷盘；正常重启恢复已用量。最后一整帧可以跨过配额，随后立即停转该 KEY 的所有房间并以 4008 断开，余量最低显示 0。

从独立 CLI 吊销后，正常运行的中继在 1 秒内关闭相应在线连接，包括空闲连接，无需重启服务。数据库只保存哈希、配额计数、状态和管理元数据，房间、OTP、会话密钥和业务密文不落盘。

### 后续生产启用准备

服务模板提供 `StateDirectory=magpie-mobile-relay`、`StateDirectoryMode=0700` 和 `UMask=0077`，保留 `DynamicUser` 与既有系统限制。目录需允许服务和对应维护 CLI 访问数据库及 SQLite 附属文件；不要只给单个数据库文件写权限。若修改库路径，服务与所有 CLI 命令同时更新 `MAGPIE_RELAY_QUOTA_DB`。

采用模板的动态服务用户时，可由 systemd 为维护 CLI 建立相同的服务身份与状态目录。例如在后续获准的维护任务中列出 KEY：

```sh
sudo systemd-run --quiet --wait --pipe --collect \
  --property=DynamicUser=yes --property=User=magpie-mobile-relay \
  --property=StateDirectory=magpie-mobile-relay \
  --property=StateDirectoryMode=0700 --property=UMask=0077 \
  --setenv=MAGPIE_RELAY_QUOTA_DB=/var/lib/magpie-mobile-relay/quota.sqlite \
  /opt/magpie-mobile-relay/magpie-mobile-relay key list
```

若服务另设 `User`、状态目录或二进制位置，维护命令同步使用对应值。签发 / 吊销时只替换末尾的 `key` 子命令，使用 `--pipe` 直接返回输出，不把明文 KEY 写入日志。动态用户和目录行为参见 [systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) 与 [systemd-run](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html)。

后续正式启用应先分发包含此功能的客户端和插件，再通过安全渠道分发 KEY，最后安排服务配置变更。未开启强制 KEY 前，现有免 KEY 用户保持可连接。本次交付不执行这些生产步骤。

## npm 发布 Mac 插件

公开包名为 `magpie-plugin-mobile`。构建脚本生成独立 npm 包，将运行依赖、绑定页、第三方许可证和[安装说明](INSTALL.md)打入同一个 tarball。版本号取自 `packages/plugin/package.json`，应用版本和 npm 插件版本可以各自发行。

从要发布的代码构建并预检。下面以已发行的 `1.1.1` 为例。

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run plugin:pack
npm publish ./dist/npm/magpie-plugin-mobile-1.1.1.tgz --access public --dry-run
```

使用持有该 npm 包的账号登录，完成 npm 要求的浏览器授权或双重验证。后续发布前先提升 `packages/plugin/package.json` 的 `version`，然后把命令中的 tarball 文件名换成新版本。

```sh
npm login --registry=https://registry.npmjs.org
npm whoami --registry=https://registry.npmjs.org
npm publish ./dist/npm/magpie-plugin-mobile-1.1.1.tgz --access public
npm view magpie-plugin-mobile version --registry=https://registry.npmjs.org
```

发行后用 `magpie plugin add npm:magpie-plugin-mobile` 验证公开安装入口，打开「移动端绑定」并检查能否生成二维码。给用户转发[安装说明](INSTALL.md)，手机端邀请或安装包由发布者另行提供。

维护者可以在 App Store Connect 的 TestFlight 页面核对构建、测试组和外部审核状态。当前构建 `1.1.1 (6)` 已在 `Core Testers` 内部组开放，外部用户需等外部测试审核及邀请。 [TestFlight 管理页](https://appstoreconnect.apple.com/teams/bf1db16a-5532-469a-b1d8-d67973b82f05/apps/6842041094/testflight)

本机与 TestFlight 对齐的 iOS 正式包是 `dist/ios/build-6.NgIJne/export/MagpieMobile.ipa`（也可走稳定链接 `dist/ios/MagpieMobile-1.1.1-6.ipa`），版本 `1.1.1 (6)`，SHA-256 `8a1780d7fdcbaba87f19f3647be47ea0555fce198078b250bf37572216923d72`。Mac 插件发行包是 `dist/npm/magpie-plugin-mobile-1.1.1.tgz`，SHA-256 `a661c3ac6d0c2a8677e3dbfa653eb45f29106192301f338e06d6c73d162db089`，公开注册表版本为 `1.1.1`。Android 签名包仍为 `1.1.0 (3)`，位于 `dist/magpie-mobile-release.apk`。

维护者可以从私有交接 Release 下载较早的 `magpie-mobile-release.apk`，核对 SHA-256 为 `a7b7cea5c94722cacb926d2a6bc385dcd146fa90631d9bae8ee43ca90937f64e`，再将 APK 或可访问的链接发给 Android 用户。 [Android 签名包](https://github.com/dwy124610/magpie-mobile/releases/tag/handoff-air-20261203)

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

### 配对与会话

二维码的 `otp` 是只交给配对设备的随机秘密。`/pair/claim` 的 `otp` 字段传域分离后的核销令牌，另带绑定随机移动端 ID、公钥和设备标签的证明；中继不能利用令牌替换手机公钥。Ed25519 绑定房间 ID 与中继挑战；X25519 + HKDF 和 AES-GCM 认证两端业务帧。每次连接的加密问候协商随机会话标识，RPC 采用单调序号，防止旧帧再次触发宿主操作。线上中继可以转发或拒绝数据包，但没有业务会话密钥。手机只在 SecureStore 留存配对凭证，不保存快照。

## 宿主兼容性和联调约定

适配依据：Magpie `0.1.5297` / [`9547dade`](https://github.com/yetone/magpie/tree/9547dade6e81c2d05e5bf5d719109768efc4072f)。原生网关进程拥有 Bun 插件的 `flock`；一次性 CLI 进程不能抢锁。`hooks.ts` 是同步空函数，不把转发初始化注册成每个请求都等待的网关钩子；Bun 初始化由宿主插件加载触发。CLI 初次启动的插件清单加载时机由该版本宿主决定。

- 真实联调允许操作 Command Code Plan 和 OpenAI 的 `openai/gpt-6-luna`，其他供应商及 OpenAI 其他模型只读。正常流程、测试后还原和旧单供应商启动配置的处理统一见 [联调范围与执行约定](INTEGRATION_SCOPE.md)。不再要求为本次正常联调设置 `allowedProvider: "commandcode-plan"`。
- 部分原生操作需要宿主明确配置的管理能力。如使用网关 Admin key，只由本地进程通过 `MAGPIE_MOBILE_ADMIN_KEY` 提供，不把凭证放进插件选项、客户端、仓库或终端日志；该 key 不会把仅存在于原生 GUI 的接口变成网关接口。
- 账号启停和改名优先使用显式配置的 Admin key。未配置时，插件使用 Magpie「设置 → 网络与共享 → 浏览器访问」中已开启的本机 Web 接口，通过桌面端的单账号操作修改并核对状态。
- Fast 和解除冷却也使用本机原生 Web 桥。插件默认从 `web-page.json` 读取配置，独立 `magpie web` 可由宿主环境提供 `MAGPIE_MOBILE_WEB_URL` 与 `MAGPIE_WEB_KEY`。只连接回环地址，Cookie 仅用于固定的本机 `/api` 接口，不下发手机或发往网关、中继。写前核对 `providers.gateway.mine/running/url`、实时网关 PID 和 `gateway.json`；Web trace 没有顶层 PID，且 `trace.mine` 可能包含代理结果，不能用它单独证明当前 Web 进程拥有网关。白名单模式不读取该凭证，也不执行这些接口。
- 验收任选一个获准目标完成正常流程即可。真实账号缺少签到、重置卡或新增 Key 等数据时，使用下面的合成夹具验证交互，报告中注明实际环境；无需为两个目标重复全套验收。

```sh
qa_home=$(mktemp -d /tmp/magpie-mobile-qa.XXXXXX)
bun_bin=$(command -v bun)
HOME="$qa_home" XDG_CONFIG_HOME="$qa_home/.config" "$bun_bin" scripts/qa-fixture.ts
```

打开本机 `127.0.0.1:45674`（iOS）、`127.0.0.1:45675`（Android）或 `127.0.0.1:45676`（第二台 Mock Mac）的绑定页。数据为合成状态；真实 App 仍通过生产 WSS 配对、读取和发送 RPC。退出后清理该临时 HOME。真实入口测试用独立 iOS Simulator 和 Android AVD；不要影响其他已启动的模拟器或用户键鼠焦点。

## 原生构建

连接方式的本地实现、实验 TLS 和包启动验收见 [2026-12-04 验收记录](transport/VERIFICATION_20261204.md)。插件本地构建后可执行：

```sh
bun run plugin:pack
bun run plugin:verify
```

`plugin:verify` 解包并加载实际产物，检查绑定页、内嵌 LAN 中继、握手与私网二维码；Linux 验证使用测试网卡枚举，不能替代实体 Mac / 手机同网和本地网络权限验证。此命令不发布插件。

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
