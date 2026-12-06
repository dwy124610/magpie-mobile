<div align="center">

<img src="docs/assets/app-icon-1024.png" width="108" alt="Magpie Mobile" />

# Magpie Mobile

**用 iOS 或 Android 手机查看和管理 macOS、Windows 上的 Magpie。**

配对后可以远程查看额度和请求记录，管理模型、路由与号池。手机和桌面插件通过局域网或中继进行端到端加密通信。

![Platform](https://img.shields.io/badge/platform-iOS%20%7C%20Android%20%7C%20macOS%20%7C%20Windows-1f2937?style=flat-square)
![App](https://img.shields.io/badge/App-1.3.0-blue?style=flat-square)
![Plugin](https://img.shields.io/badge/Plugin-1.3.3-4f46e5?style=flat-square)
![Runtime](https://img.shields.io/badge/runtime-Bun%20%2B%20Expo-black?style=flat-square)
![E2EE](https://img.shields.io/badge/E2EE-X25519%20%2B%20AES--256--GCM-059669?style=flat-square)

[截图预览](#截图预览) · [快速开始](#快速开始) · [使用指南](#使用指南) · [连接方式](#连接方式) · [开发](#开发与调试) · [文档索引](#文档索引)

</div>

---

## 截图预览

**手机端 · 黄金 4 Tab**

<table>
<tr>
<td align="center" width="25%"><img width="100%" src="docs/screenshots/ios-console.png" alt="控制台" /><br/><sub><b>控制台</b> · 模型槽位与 Fast</sub></td>
<td align="center" width="25%"><img width="100%" src="docs/screenshots/ios-routing.png" alt="实时路由" /><br/><sub><b>实时路由</b> · 请求透视</sub></td>
<td align="center" width="25%"><img width="100%" src="docs/screenshots/ios-quotas.png" alt="额度用量" /><br/><sub><b>额度用量</b> · 配额与签到</sub></td>
<td align="center" width="25%"><img width="100%" src="docs/screenshots/ios-accounts.png" alt="号池管理" /><br/><sub><b>号池管理</b> · 池策略与账号</sub></td>
</tr>
</table>

**Mac 侧边栏 · 移动端操控**

<table>
<tr>
<td align="center" width="50%"><img width="100%" src="docs/mockups/01-mac-sidebar-plugin.svg" alt="设备绑定" /><br/><sub><b>设备绑定</b> · 配对界面示意</sub></td>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/mac-bot.png" alt="Bot 管家" /><br/><sub><b>与管家聊</b> · 巡检提醒与问答</sub></td>
</tr>
</table>

---

## 功能特性

### 🔐 扫码即连 · 端到端加密

- **一次扫码完成配对**：Mac 侧边栏生成一次性二维码，手机扫码后完成 **X25519** 密钥协商，业务消息全程 **AES-256-GCM** 端到端加密。
- **中继只转发密文**：自托管中继仅在内存转发加密帧，不落盘任何业务数据或明文凭证。
- **多台 Mac 授权与切换**：手机端按 Mac 独立保存会话，顶栏秒切；手机或 Mac 任一端均可解绑。

### 🎛️ 控制台 · Agent 多槽位操控

<img src="docs/screenshots/ios-console.png" width="290" alt="控制台" />

- 接管 CLI 数、活跃会话、今日用量一屏概览。
- 按模型展开 Agent：切换**主模型槽位**、**推理档位（Effort）** 与 **⚡ Fast** 极速档。
- **副模型槽位**分流省额度，配置实时回写 Mac 网关。
- 最近活跃项目会话（Sessions）只读速览。

### 📡 实时路由 · 请求透视与故障归因

<table>
<tr>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/ios-routing.png" alt="实时请求" /></td>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/ios-trace.png" alt="单笔请求详情" /></td>
</tr>
<tr>
<td align="center"><sub>实时请求流 · 成功/重试统计 · 时间流</sub></td>
<td align="center"><sub>单笔请求 · 逐跳尝试轨迹</sub></td>
</tr>
</table>

- **实时请求**：每条请求展示实际命中模型、账号、耗时 / TTFT、缓存命中与**上下文窗口构成**。
- **失败与重试**：`429 限流 → 切换备用号 → 200 成功` 的**逐跳尝试轨迹**一目了然。
- **路由状态**：异常与冷却席位可一键**恢复（Unrest）**，路由组按条件分流与兜底轮询。

<img src="docs/screenshots/ios-routing-state.png" width="290" alt="路由状态" />

<sub>路由状态 · 冷却席位一键恢复与路由组</sub>

### 📊 额度用量 · 配额、重置卡与账单

<table>
<tr>
<td align="center" width="33%"><img width="100%" src="docs/screenshots/ios-quotas.png" alt="订阅配额" /></td>
<td align="center" width="33%"><img width="100%" src="docs/screenshots/ios-quota-detail.png" alt="按账号查看" /></td>
<td align="center" width="33%"><img width="100%" src="docs/screenshots/ios-usage.png" alt="用量账单" /></td>
</tr>
<tr>
<td align="center"><sub>订阅配额 · 一键签到</sub></td>
<td align="center"><sub>按账号查看窗口与状态</sub></td>
<td align="center"><sub>用量账单 · 每日趋势</sub></td>
</tr>
</table>

- **订阅配额**：按供应商 / 模型家族汇总账号可用比例，展开查看每个账号的窗口与剩余。
- **一键签到**：为支持签到的账号批量补签。
- **用量账单**：今日 / 近 7 天 / 近 30 天，花费 USD / Token / 请求数三种维度，柱状图显示峰值与日均，点按日期下钻；并给出模型与 Agent 消耗排行。

### 🗂️ 号池管理 · 多账号轮询

<img src="docs/screenshots/ios-accounts.png" width="290" alt="号池管理" />

- 按供应商展开账号池：可用数、池策略（智能均衡 / 顺序 / 权重）、权重占比。
- 单账号启停、改名、连通测速与延迟对比。
- **限流与容错策略**（429 立即重试、5xx 不冷却等）与 Mac 网关同步。

### 🤖 Bot 管家 · 巡检、问答与安全改配

<img src="docs/screenshots/ios-bot.png" width="290" alt="手机管家" />

- **主动巡检**：席位 `429` 冷却、额度见底、窗口快重置可排空、登录失效、重置卡临期、漏签等提醒。
- **自然语言问询**：问配置、问额度与账单、问速度、问慢请求归因，回答引用本机实时采样数据并附跳转按钮。
- **安全改配**：消耗重置卡、删除路由组 / Profile 等操作在卡内列出对象与影响，强制二次确认。

Mac 端的巡检配置见下方「Mac 侧边栏」。

---

## 架构

Bun Workspaces Monorepo，四个包：

| 包 | 职责 |
| :--- | :--- |
| `packages/protocol` | 共享数据模型、Zod 校验、配对 URI 与端到端加解密协议（`@noble` X25519 + AES-256-GCM） |
| `packages/relay` | 端到端加密 WebSocket 转发中继（Bun / Node），生产部署于自托管域名 |
| `packages/plugin` | Magpie 桌面插件，提供侧边栏配对页和 Bun 宿主（npm `magpie-plugin-mobile`） |
| `apps/mobile` | Expo（React Native + TypeScript）iOS & Android 客户端 |

```
┌───────────────┐   密文 WSS    ┌──────────────────┐   密文 WSS    ┌────────────────┐
│   手机 App     │ ───────────▶ │   加密中继（自托管）│ ◀─────────── │   Mac 插件      │
│  Expo / RN    │ ◀─────────── │   仅转发密文帧     │ ───────────▶ │   Bun Host     │
└───────────────┘               └──────────────────┘               └───────┬────────┘
                                                                          │ 本机回环
                                                                  ┌───────▼────────┐
                                                                  │  Magpie 网关    │
                                                                  └────────────────┘
```

---

## 快速开始

### 前置条件

- 在 macOS 或 Windows 上安装并打开 Magpie，运行 `magpie status` 确认网关在运行。 [Magpie 官网](https://usemagpie.ai/)
- 一台 iPhone 或 Android 手机。

### 1. 桌面端安装插件

```sh
magpie_cli=/Applications/magpie.app/Contents/MacOS/magpie
"$magpie_cli" plugin add npm:magpie-plugin-mobile
```

Windows 安装、国内 npm 镜像和手机配对请见 [安装与配对指南](./docs/INSTALL.md)。

运行 `magpie plugin list` 确认新版已启用，然后从 Magpie 侧边栏进入 **插件 → 移动端操控**。插件 1.3.3 的 npm 压缩包为 3.21 MiB，管家和附件处理使用 Magpie 自带的 Bun。 [npm 1.3.3](https://www.npmjs.com/package/magpie-plugin-mobile/v/1.3.3)

> 若需在手机「号池管理」启停账号或修改备注，请在 Mac 的 Magpie 中打开 **设置 → 网络与共享 → 浏览器访问**，选择 **本机**。已配置网关管理密钥的用户可跳过。

### 2. 手机端 · 安装 App

| 平台 | 方式 |
| :--- | :--- |
| **iPhone** | 通过 TestFlight 安装 **Magpie Mobile**（首次使用需开通 Core Testers 内部测试权限） |
| **Android** | 在 Mac 插件「设备绑定 → 获取 Magpie Mobile 手机端 → Android」扫码下载签名 APK，或直接下载 [magpie-mobile.apk](https://magpie.dwy520ryj.xin/downloads/magpie-mobile.apk) |

### 3. 配对

<img src="docs/mockups/01-mac-sidebar-plugin.svg" width="100%" alt="Mac 侧边栏 · 设备绑定" />

<sub>① 在桌面侧边栏「设备绑定」生成一次性二维码，查看中继状态、连接方式与已授权设备。图为界面示意。</sub>

<table>
<tr>
<td align="center" width="38%"><img width="100%" src="docs/screenshots/ios-pair.png" alt="手机配对" /></td>
<td>

② 手机打开 App，点 **扫描配对二维码**，或粘贴一次性配对链接。

③ 手机会显示将要使用的中继类型，确认后点 **绑定 Mac**。

④ 绑定成功后 Mac 显示已授权设备，手机进入在线控制台。

> 使用时保持 Mac 上的 Magpie 运行；二维码仅能使用一次，只交给要授权的设备。

</td>
</tr>
</table>

---

## 使用指南

连接成功后，手机底部是 **控制台 / 实时路由 / 额度用量 / 号池管理** 四 Tab，顶栏显示当前 Mac 与 **E2EE 在线** 状态，右上角「管家」进入 Bot 管家。

### 控制台

<img src="docs/screenshots/ios-console.png" width="290" alt="控制台" />

点击 Agent 卡片按模型渐进展开：主模型、推理档位、`⚡ Fast`、副模型槽位。所有改动即时写回 Mac 网关，Mac 本机的修改也会实时回推手机。

### 实时路由

<table>
<tr>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/ios-routing.png" alt="实时请求" /></td>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/ios-trace.png" alt="请求详情" /></td>
</tr>
</table>

- 顶部统计实时监听中的请求数、成功 / 重试次数、平均耗时与 TTFT。
- 支持**时间流 / 按项目 / 按供应商**三种视图，以及「异常 / 重试」筛选。
- 点开单笔请求可看模型命中、账号、上下文窗口占用与**逐跳尝试轨迹**。

### 额度用量

<table>
<tr>
<td align="center" width="33%"><img width="100%" src="docs/screenshots/ios-quotas.png" alt="订阅配额" /></td>
<td align="center" width="33%"><img width="100%" src="docs/screenshots/ios-quota-detail.png" alt="按账号查看" /></td>
<td align="center" width="33%"><img width="100%" src="docs/screenshots/ios-usage.png" alt="用量账单" /></td>
</tr>
<tr>
<td align="center"><sub>供应商 / 模型家族汇总</sub></td>
<td align="center"><sub>按账号查看窗口与状态</sub></td>
<td align="center"><sub>用量账单 · 按日趋势</sub></td>
</tr>
</table>

- **订阅配额**：按模型家族汇总，点进供应商可查看每个账号的窗口余量、重置时间与状态（正常 / 接近上限 / 登录失效）。
- **一键签到 / 刷新配额**：顶部按钮批量执行。
- **用量账单**：周期切换、三种指标、按日趋势与模型 / Agent 排行。

### 号池管理

<img src="docs/screenshots/ios-accounts.png" width="290" alt="号池管理" />

按供应商展开号池，查看池策略与权重占比；展开账号可启停、改名、测速，并调整限流与容错策略。

### Bot 管家

<img src="docs/screenshots/ios-bot.png" width="290" alt="Bot 管家" />

从任意业务页顶栏进入。可直接点预设问题，也可自由输入：

> 「今天用了多少钱，缓存命中多少？」

回答引用本机最近采样数据，并给出跳转按钮与后续问题建议；涉及消耗重置卡、删除路由组等操作时，会在卡内列出具体对象与影响并要求确认。

---

## Mac 侧边栏

<table>
<tr>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/mac-bot-models.png" alt="模型与号池" /></td>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/mac-bot-inspection.png" alt="巡检与提醒" /></td>
</tr>
<tr>
<td align="center"><sub>模型与号池 · 主/备模型与固定账号，配对后测连保存</sub></td>
<td align="center"><sub>巡检与提醒 · 五类提醒开关与阈值</sub></td>
</tr>
</table>

<table>
<tr>
<td align="center" width="50%"><img width="100%" src="docs/screenshots/mac-bot-history.png" alt="巡检记录" /></td>
<td align="center" width="50%"><img width="100%" src="docs/mockups/01-mac-sidebar-plugin.svg" alt="设备绑定" /></td>
</tr>
<tr>
<td align="center"><sub>巡检记录 · 待处理 / 已处理 / 已恢复</sub></td>
<td align="center"><sub>设备绑定 · 中继状态、连接方式与已授权设备</sub></td>
</tr>
</table>

- **模型与号池**：选择管家自由问答使用的主模型与固定账号，可先「测试连接」；备用模型按需展开。
- **巡检与提醒**：开启巡检后，五类提醒（席位冷却、额度预警、窗口临近重置、登录与重置卡到期、漏签）各自独立开关与阈值。
- **巡检记录**：按状态筛选历史告警与恢复记录。

---

## 连接方式

手机不填写 KEY、不选择模式；在 Mac 插件「设备绑定 → 连接方式」三选一并保存后扫码即可。**更换方式后需重新扫码。**

| 方式 | 适用场景 | Mac 上的设置 |
| :--- | :--- | :--- |
| **官方服务器** | 免公网 IP 与端口映射 | 选择后保存，使用维护者提供的 KEY |
| **自建 VPS** | 数据只经自己的服务器 | 填写带有效 TLS 证书的 `wss://` 地址，点「测活」后保存 |
| **局域网** | 手机与 Mac 同一 Wi-Fi，不经过公网 | 选择 Mac 的局域网 IPv4；路由器需关闭 AP 隔离，Mac 防火墙需放行 Magpie |

> 官方中继只计量转发的密文帧字节；KEY 为一次性总量配额，用尽后立即断开。KEY 只在 Mac 填写。

---

## 开发与调试

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
```

| 命令 | 作用 |
| :--- | :--- |
| `bun run relay` | 本地启动中继（默认 `127.0.0.1:8787`） |
| `bun run mobile` | 启动 Expo 客户端 |
| `bun run plugin:pack` | 打包桌面插件 npm tarball |
| `bun run test:harness` | 运行插件宿主端到端测试 |
| `bun run typecheck` / `bun test` | 类型检查 / 单元测试 |

工作区使用 Bun **hoisted** linker（见 `bunfig.toml`）。Expo 原生模块自动链接要求每个 Gradle 复合构建只有一个真实路径；变更 linker 后需重新生成本项目的原生工程。

本地开发插件：

```sh
magpie plugin add ./packages/plugin
```

原生依赖变化后重新构建：

```sh
cd apps/mobile && npm run ios        # expo run:ios
cd apps/mobile && npm run android    # expo run:android
```

完整部署、线上中继、测试上传与发版流程见 [开发、部署与验收](./docs/OPERATIONS.md)。

---

## 目录结构

```
magpie-mobile/
├── packages/
│   ├── protocol/   # 共享模型、Zod schema、X25519 + AES-GCM 协议
│   ├── relay/      # 加密 WebSocket 转发中继（systemd + Nginx 部署配置）
│   └── plugin/     # Magpie 桌面插件（配对页 UI + Bun Host）
├── apps/
│   └── mobile/     # Expo iOS & Android 客户端
├── docs/           # PRD / DESIGN / ACCEPTANCE / 运维与发版文档
└── scripts/        # 打包、预检、本机安装等脚本
```

---

## 安全与隐私

- 从 1.3.4 起，新安装在用户选择并保存连接方式前保持离线。已配置或已配对的安装继续使用原来的连接。官方中继 `magpie.dwy520ryj.xin` 由 Magpie Mobile 维护者运营。中继可见连接 IP、设备标识、公钥、通信时序和密文大小。业务内容在设备间加密。官方中继可要求维护者分发的 KEY 并按转发流量计量。可改用局域网或自建中继。
- 插件会读取 Magpie 的本地配置。启用相应浏览器访问能力时，插件读取 `web-page.json` 的凭证并用于本机网页接口。部分管理操作会直接更新 `providers.json`、`settings.json` 或 `profiles.json`。
- 配对设备可以读取额度和请求记录，也可按当前权限更改桌面端账号、路由和预设。默认没有供应商白名单。可通过插件选项 `allowedProvider` 限定供应商。消耗重置卡等受保护操作需要确认，配对二维码只交给要授权的设备。
- 一键部署自建中继时，可以主动调用本机 Agent 和 SSH，在所选服务器上安装中继。附件留在桌面端处理，向管家发送附件时，处理后的内容会随消息发给所选模型。
- 业务密文和配对会话由中继在内存中处理。手机端使用系统安全存储保存配对凭证。
---

## 文档索引

| 文档 | 内容 |
| :--- | :--- |
| [安装与配对](./docs/INSTALL.md) | 桌面插件、iPhone TestFlight、Android APK 与配对步骤 |
| [产品需求（PRD）](./docs/PRD.md) | 5 大 Epic、15 条主流程用户故事 |
| [系统与页面设计](./docs/DESIGN.md) | Monorepo 架构、加密协议、双向 RPC 契约、逐页数据源映射 |
| [验收标准](./docs/ACCEPTANCE.md) | 双端模拟器验收案例、UI 核查清单、发行标准 |
| [Bot 管家](./docs/bot/PRD.md) | 巡检、问询、体检与安全改配 |
| [连接方式](./docs/transport/PRD.md) | 局域网 / 自建 VPS / 官方 KEY |
| [开发、部署与验收](./docs/OPERATIONS.md) | 本地开发、生产中继、npm 与 TestFlight 发版 |
| [视觉示例图集](./docs/mockups/) | 各页面高保真设计稿 |

---

## 许可证

本仓库暂未附带开源许可证文件。如需在项目中复用，请先联系维护者。

<div align="center">

**Magpie Mobile** · 为 [Magpie](https://usemagpie.ai/) 而生的移动伴侣

</div>
