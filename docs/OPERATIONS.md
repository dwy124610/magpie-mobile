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

## 宿主兼容性和验收红线

适配依据：Magpie `0.1.5297` / [`9547dade`](https://github.com/yetone/magpie/tree/9547dade6e81c2d05e5bf5d719109768efc4072f)。原生网关进程拥有 Bun 插件的 `flock`；一次性 CLI 进程不能抢锁。`hooks.ts` 是同步空函数，不把转发初始化注册成每个请求都等待的网关钩子；Bun 初始化由宿主插件加载触发。CLI 初次启动的插件清单加载时机由该版本宿主决定。

- 用 `allowedProvider: "commandcode-plan"`（或进程环境变量 `MAGPIE_MOBILE_ONLY_PROVIDER`）限制测试宿主。受限模式只能做能证明无跨供应商副作用的操作。普通 `GET /accounts`、网关配额聚合以及一些 CLI/管理写入看似可过滤，却可能先发现其他登录、更新状态或重算 Agent 目录。受限模式不能用它们补齐缺失功能。
- 部分原生操作需要宿主明确配置的管理能力。如使用网关 Admin key，只由本地进程通过 `MAGPIE_MOBILE_ADMIN_KEY` 提供，不把凭证放进插件选项、客户端、仓库或终端日志；该 key 不会把仅存在于原生 GUI 的接口变成网关接口。
- 没有可安全验收的 `Command Code Plan` 数据形态时，使用全新临时 HOME。模拟器的沙盒结果不替代 `docs/ACCEPTANCE.md` 的真实宿主验收。不要为测试开关账号发现或改动真实 Magpie/Agent 配置，也不要运行无供应商范围的配额刷新。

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

**生产中继已部署、双端签名包已构建；真实宿主全量验收和发布门禁未通过。** 以下证据不能相互替代：

| 环境 | 已观察到的结果 |
| --- | --- |
| 生产中继 | systemd 常驻并开机自启。公网 HTTPS `/health` 正常；合成身份通过 HTTPS 核销、WSS 加密 RPC、实时订阅和解绑。 |
| 实际 Magpie `0.1.5297`，隔离 HOME + 回环中继 | CLI 安装、服务进程持锁、侧边栏入口、启动页、原生服务代理、配对和白名单快照通过。快照不含真实供应商、账号、Agent 或会话；一次性 CLI 命令未中断服务。 |
| iOS Simulator 和 Android AVD，合成宿主 + 生产 WSS | 使用原生输入完成配对、重启重新进入、添加 Mock Mac、改备注、双向切换、解绑和重绑；双端核对了深浅色及四栏导航。未实测相机扫码和剪贴板按钮。 |
| 全仓自动化 | frozen install 无改动，`tsc --noEmit` 通过，`bun test`：43 通过、0 失败。集成测试验证桥接写入、宿主变化推送、切离后停止拉取 trace、同一 Mac 重绑更换设备 ID。 |
| 真实宿主的本地文件（只读） | 直接读取已存在的 `usage.jsonl`，核对 7 天、30 天的逐日用量与周期汇总一致。未调用网关、向供应商发请求或把账单传到手机，不计为 TC-09 双端验收。 |

双端在合成宿主上实际点击并检查了模型主/副槽、Effort/Fast、Profile 保存/应用/删除、会话摘要、实时请求详情、路由组模板与规则保存后重开/删除、刷新/签到/模拟重置、账单周期与单日下钻、池策略、测速回显、备注和策略开关、合成 API Key 添加。没有用这些结果给 [封板验收表](ACCEPTANCE.md) 签收；真实供应商请求、真实账单与配额的双端展示，以及真实宿主的双向 1 秒同步均未通过端到端验收。

### 正式验收阻塞

- 当前宿主的 [账号接口](https://github.com/yetone/magpie/blob/9547dade6e81c2d05e5bf5d719109768efc4072f/internal/gateway/accounts_list.go#L74-L85) 先调用 `provider.All()`，再按 `provider` 参数筛选。账号发现可能写入其他登录；配额读取也可能进入全量枚举。直接关掉发现则会使真实 Command Code Plan 订阅不可用。白名单模式不调用这些路径，也不执行可能重建全局模型目录或账号状态的 Agent、整机 Profile、路由组和一键签到写入。
- 同日对照上游公开发行版 [`v0.1.5434`](https://github.com/yetone/magpie/releases/tag/v0.1.5434) 源码：账号列表仍先枚举，缓存配额仍调用全量 `All()`，`agent-models` 仍只返回模型引用。升级到该版不能解除上述范围限制；未安装或运行该版本。
- 当前网关的 Agent 模型列表不足以确认加速选项归属，不能从旧缓存写入 Fast 档；席位解除冷却只在宿主 GUI 提供。原生网关不接受无成员路由组，Codex 通用重置不能代替按窗口重置。以上能力不能从合成宿主的 UI 实测推断为已经支持。
- 补齐验收需要宿主提供在发现、读取和写入前就强制指定供应商的接口，以及可验证的 Fast/席位/重置契约。未在真实 HOME 安装、改配置或触发任何供应商请求；无需恢复真实配置。所有合成绑定均已解除，独立测试宿主已停止。

### 本地产物

- Android `1.0.0 (1)`：`dist/magpie-mobile-release.apk`。最终包通过 `apksigner` v2/v3 和 16 KB 对齐校验，并安装到专用 AVD 验证。
- iOS `1.0.0 (1)`：`dist/ios/build-1.KjQ4qe/export/MagpieMobile.ipa`。沿用既有 Distribution 证书，签名校验通过，确认 `ITSAppUsesNonExemptEncryption=false`。这是本地构建号，**未上传 TestFlight**；未申请或吊销证书。
