# Magpie-mobile

面向 [yetone/magpie](https://github.com/yetone/magpie) macOS 桌面端的跨平台（iOS & Android）移动伴侣客户端与端到端加密同步插件。

## 核心文档索引

- **产品需求文档（PRD v1.3 封板版）**：[`docs/PRD.md`](./docs/PRD.md)（5 大 Epic、16 条 INVEST 用户故事与 Given-When-Then 验收准则）
- **系统与页面详细设计（DESIGN v1.6 封板版）**：[`docs/DESIGN.md`](./docs/DESIGN.md)（四包 Monorepo 架构、`@noble` X25519 + AES-256-GCM 端到端加密协议、双向 RPC 契约、逐页布局与字段级数据源映射表、非功能性设计及全套 UI 示例图）
- **验收测试与交付标准（ACCEPTANCE v1.4 封板版）**：[`docs/ACCEPTANCE.md`](./docs/ACCEPTANCE.md)（自动化门禁、功能验收用例、逐页视觉控件与数据绑定核查清单、零明文安全红线）
- **iOS 发布与 TestFlight 配置**：[`docs/IOS_RELEASE_CONFIG.md`](./docs/IOS_RELEASE_CONFIG.md)（Team ID、Bundle ID、`ascAppId`、Provisioning Profile、API Key 引用与一键上传命令）
- **视觉设计示例图集**：[`docs/mockups/`](./docs/mockups/)

## 计划目录结构（Bun Workspaces Monorepo）

- `packages/protocol`：全端共享 TypeScript 数据模型、Zod 校验、无损压缩与端到端加解密协议
- `packages/relay`：Cloudflare Workers + Durable Objects（WebSocket Hibernation）加密转发与离线快照中继
- `packages/plugin`：macOS Magpie 插件（侧边栏二维码配对 Page UI + Bun Host 实时采集与 CLI 原子执行服务）
- `apps/mobile`：Expo（React Native + TypeScript）iOS & Android 客户端
