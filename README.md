# Magpie-mobile

面向 `yetone/magpie` macOS 桌面端的跨平台（iOS & Android）移动伴侣客户端与端到端加密同步插件。

- **线上专属中继域名**：`magpie.dwy520ryj.xin`（HTTPS + WSS）
- **iOS Bundle ID / ASC ID**：`xin.dwy520ryj.magpiemobile`（App ID：`6842041094`）

## 安装与配对

[安装 Magpie Mobile](./docs/INSTALL.md)有 Mac 插件的一条命令安装方式，以及 iPhone、Android 手机端的领取和配对步骤。

[Bot 管家](./docs/bot/PRD.md)覆盖账号巡检、额度与配置查询、现场测速和受支持的宿主操作。[Bot 验收矩阵](./docs/bot/ACCEPTANCE.md)

[连接方式](./docs/transport/PRD.md)覆盖局域网、自建 VPS 与官方 KEY 流量包。[设计](./docs/transport/DESIGN.md) · [验收](./docs/transport/ACCEPTANCE.md)

## 核心文档索引

- **产品需求文档（PRD v1.5）**：[`docs/PRD.md`](./docs/PRD.md)（5 大 Epic、15 条正常业务主流程用户故事）
- **系统与页面详细设计（DESIGN v1.8）**：[`docs/DESIGN.md`](./docs/DESIGN.md)（四包 Monorepo 架构、`magpie.dwy520ryj.xin` 自托管加密中继、`@noble` X25519 + AES-256-GCM 协议、双向 RPC 契约、逐页布局与数据源映射表及全套 UI 示例图）
- **验收测试与交付标准（ACCEPTANCE v1.8）**：[`docs/ACCEPTANCE.md`](./docs/ACCEPTANCE.md)（正常主流程双端模拟器验收案例、UI 核查清单、`magpie.dwy520ryj.xin` 线上部署及 TestFlight / APK 发行标准）
- **真实联调范围与执行约定**：[`docs/INTEGRATION_SCOPE.md`](./docs/INTEGRATION_SCOPE.md)（可操作 Command Code Plan 与 OpenAI 的 `gpt-6-luna`，按正常主流程验收）
- **iOS 发布与 TestFlight 配置参数**：[`docs/IOS_RELEASE_CONFIG.md`](./docs/IOS_RELEASE_CONFIG.md)
- **1.1.1 性能与 TestFlight / npm 发行**：[`docs/PERFORMANCE_1.1.1.md`](./docs/PERFORMANCE_1.1.1.md)（插件 `1.1.1`、iOS `1.1.1 (6)` 已在 Core Testers 开放）
- **1.0.0 发行复核**：[`docs/RELEASE_20261203.md`](./docs/RELEASE_20261203.md)（首次 TestFlight 上传记录）
- **Air 接手与交接附件**：[`docs/HANDOFF_AIR.md`](./docs/HANDOFF_AIR.md)（历史交接快照、安装包下载与当时待办）
- **本地 / 远端 Agent 启动提示词**：[`docs/REMOTE_AGENT_PROMPT.md`](./docs/REMOTE_AGENT_PROMPT.md)（当前连接方式开发任务、联调范围与正常主流程验收）
- **连接方式（局域网 / 自建 / 官方 KEY）**：[`docs/transport/PRD.md`](./docs/transport/PRD.md) · [`DESIGN`](./docs/transport/DESIGN.md) · [`ACCEPTANCE`](./docs/transport/ACCEPTANCE.md)
- **Mac 端页面重构与移动端下载引导**：[`docs/mac-page/PRD.md`](./docs/mac-page/PRD.md) · [`DESIGN`](./docs/mac-page/DESIGN.md) · [`ACCEPTANCE`](./docs/mac-page/ACCEPTANCE.md)
- **视觉设计示例图集**：[`docs/mockups/`](./docs/mockups/) · 连接方式示意图 [`docs/transport/mockups/`](./docs/transport/mockups/)
- **iOS / App Store 应用图标**：[`docs/assets/app-icon-1024.png`](./docs/assets/app-icon-1024.png)（1024×1024，无透明通道）

## 目录结构（Bun Workspaces Monorepo）

- `packages/protocol`：全端共享 TypeScript 数据模型、Zod 校验与端到端加解密协议
- `packages/relay`：部署于 `magpie.dwy520ryj.xin` 的 Bun / Node 轻量端到端加密 WebSocket 转发中继服务
- `packages/plugin`：macOS Magpie 插件（侧边栏二维码配对 Page UI + Bun Host 实时采集与 CLI 原子执行服务，默认连接线上中继 `magpie.dwy520ryj.xin`）
- `apps/mobile`：Expo（React Native + TypeScript）iOS & Android 客户端

## 开发与运行

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
```

启动方式、生产中继部署、正常流程验收和双端构建见 [开发、部署与验收](./docs/OPERATIONS.md)。
