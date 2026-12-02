# Magpie-mobile

面向 [yetone/magpie](https://github.com/yetone/magpie) macOS 桌面端的跨平台（iOS & Android）移动伴侣客户端与端到端加密同步插件。

## 核心文档索引

- **产品需求文档（PRD v1.4 精简正常流程版）**：[`docs/PRD.md`](./docs/PRD.md)（5 大 Epic、15 条正常业务主流程用户故事）
- **系统与页面详细设计（DESIGN v1.7 精简正常流程版）**：[`docs/DESIGN.md`](./docs/DESIGN.md)（四包 Monorepo 架构、`@noble` X25519 + AES-256-GCM 端到端加密协议、双向 RPC 契约、逐页布局与字段数据源映射表及全套 UI 示例图）
- **验收测试与交付标准（ACCEPTANCE v1.7 精简正常流程版）**：[`docs/ACCEPTANCE.md`](./docs/ACCEPTANCE.md)（正常主流程双端模拟器验收案例、UI 核查清单、`Command Code Plan` 唯一供应商红线及 TestFlight / APK 发行产物标准）
- **iOS 发布与 TestFlight 配置参数**：[`docs/IOS_RELEASE_CONFIG.md`](./docs/IOS_RELEASE_CONFIG.md)（已配妥的 `teamId`、`bundleIdentifier`、`ascAppId`、Profile 与 API Key 引用方式）
- **视觉设计示例图集**：[`docs/mockups/`](./docs/mockups/)

## 目录结构（Bun Workspaces Monorepo）

- `packages/protocol`：全端共享 TypeScript 数据模型、Zod 校验与端到端加解密协议
- `packages/relay`：Cloudflare Workers + Durable Objects（WebSocket Hibernation）轻量加密转发中继
- `packages/plugin`：macOS Magpie 插件（侧边栏二维码配对 Page UI + Bun Host 实时采集与 CLI 原子执行服务）
- `apps/mobile`：Expo（React Native + TypeScript）iOS & Android 客户端
