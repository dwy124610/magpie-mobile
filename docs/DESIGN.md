# Magpie-mobile 系统与页面详细设计文档（DESIGN v1.8 · 精简正常流程版）

| 属性 | 内容 |
| :--- | :--- |
| **项目名称** | Magpie-mobile |
| **代码仓库** | `dwy124610/magpie-mobile`（Private） |
| **线上中继域名** | `magpie.dwy520ryj.xin`（自托管 HTTPS + WSS 反向代理入口） |
| **关联文档** | `docs/PRD.md`（v1.5）· `docs/ACCEPTANCE.md`（v1.8）· `docs/IOS_RELEASE_CONFIG.md` |
| **技术栈选型** | TypeScript Monorepo（Bun Workspaces）· `@noble` 密码学套件 · Bun / Node 自托管 WebSocket Relay · Expo（React Native） |
| **文档版本** | v1.8（中继架构全面切换至自托管服务器 `magpie.dwy520ryj.xin`，仅保留在线正常主流程） |
| **更新日期** | 2026-12-03 |

## 1. 系统总体架构与模块边界

系统由 **共享协议层（`packages/protocol`）**、**Mac 端 Magpie 插件（`packages/plugin`）**、**线上自托管轻量加密中继（`packages/relay`，部署于 `magpie.dwy520ryj.xin`）** 与 **跨平台移动客户端（`apps/mobile`）** 四个模块组成。全栈统一使用 TypeScript 编写，共享同一份类型契约与端到端加密实现，专注在线正常连接下的实时双向同步。

```mermaid
flowchart LR
    subgraph Mac["macOS 本机环境"]
        MagpieCore["Magpie 网关 (:3425 /v1/magpie/* & 探针测速)"]
        ConfigDir["~/.config/magpie (providers / 路由组 / profiles / usage)"]
        SessionMeta["本机各 Agent 会话摘要与主副槽位配置"]
        PluginUI["插件侧边栏页 (Page UI / 二维码)"]
        PluginHost["插件后台服务 (Bun Host 单实例)"]
        PluginUI <-->|"本地代理 _magpie/service/"| PluginHost
        PluginHost <-->|"magpie CLI / 临时文件原子写 / 增量读"| ConfigDir
        PluginHost <-->|"HTTP trace / quotas / unrest / X-Magpie-Account"| MagpieCore
        PluginHost <-->|"主副模型槽位读写 & 会话摘要"| SessionMeta
    end

    subgraph Server["自托管中继服务器 (magpie.dwy520ryj.xin)"]
        ReverseProxy["Nginx / Caddy TLS 入口 (443 HTTPS & WSS)"]
        RelayNode["Bun / Node WebSocket Relay 进程 (内存房间表)"]
        ReverseProxy <--> RelayNode
    end

    subgraph Phone["iOS / Android 客户端 (Expo)"]
        SecureStore["系统安全存储 (多台 Mac 会话密钥列表)"]
        MobileStore["Zustand 多机状态仓 + 按需实时流缓冲"]
        MobileUI["黄金 4-Tab UI (控制台 / 实时路由 / 额度用量 / 号池管理)"]
        SecureStore <--> MobileStore
        MobileStore <--> MobileUI
    end

    PluginHost <-->|"Outbound WSS (AES-256-GCM 密文帧)"| ReverseProxy
    ReverseProxy <-->|"WSS (在线双向密文帧实时转发)"| MobileStore
```

### 1.1 Monorepo 目录结构与职责划分

| 路径 | 包名 | 运行时环境 | 核心职责边界 |
| :--- | :--- | :--- | :--- |
| `packages/protocol/` | `@magpie-mobile/protocol` | 纯标准 TS（全端通用） | Zod 消息与规则 Schema、状态快照类型、`X25519 + HKDF + AES-256-GCM` 端到端加解密编解码工具 |
| `packages/relay/` | `@magpie-mobile/relay` | 自托管服务器 Bun / Node 进程 | 部署于 `magpie.dwy520ryj.xin`：提供健康检查、一次性配对码（OTP）交换及按 `macId` 隔离的纯内存 WebSocket 密文帧转发 |
| `packages/plugin/` | `magpie-plugin-mobile` | Magpie 内置 Bun 宿主 + WebView | 默认连接 `wss://magpie.dwy520ryj.xin`；实现 `flock` 单实例锁、空网关 Hook 自启动、配对二维码服务、全量状态采集、单号测速与 CLI 原子执行器 |
| `apps/mobile/` | `@magpie-mobile/app` | Expo（iOS & Android） | 扫码握手、多台 Mac 顶栏切换、实时状态同步、按需实时流订阅及四大业务 Tab 与交互抽屉 |
| `docs/` | 文档目录 | Markdown / SVG | 存放 `PRD.md`、`DESIGN.md`、`ACCEPTANCE.md`、`IOS_RELEASE_CONFIG.md` 与 `mockups/` 视觉示例图 |

## 2. 扫码配对与端到端加密设计（简洁单层会话密钥）

1. **跨端统一密码学选型**：采用零原生依赖纯 TypeScript 库 `@noble/curves`（`x25519`、`ed25519`）、`@noble/hashes`（`hkdf`、`sha256`）与 `@noble/ciphers`（`gcm`），在 Bun、Node 与 React Native Hermes 下行为完全一致。
2. **简洁单层会话密钥**：
   - Mac 端首次启动生成持久化 `macId`、房间签名密钥对 `Ed25519` 与协商密钥对 `X25519`，保存在 `~/.config/magpie/mobile-bridge-state.json`（权限 `0600`）。
   - 每台手机扫码配对时生成本机 `X25519` 密钥对存入 `expo-secure-store`（索引 `PairedMacProfile[]`），双方直接通过 `X25519 + HKDF-SHA256` 派生唯一的 256 位对称会话密钥 `sessionKey`。
   - 连接建立后，Mac 直接使用对应手机的 `sessionKey` 加密发送首帧快照与后续双向 RPC 消息；`magpie.dwy520ryj.xin` 服务端不落盘任何快照或日志，纯粹在内存转发在线连接帧。
3. **扫码配对协议与密文帧结构**：
   - 默认中继地址：`wss://magpie.dwy520ryj.xin`（插件 `package.json` 的 `magpie.options.relayUrl` 默认即为该值，开箱免配）。
   - 二维码 URI：`magpie-mobile://pair?v=1&relay=wss%3A%2F%2Fmagpie.dwy520ryj.xin&macId=<id>&otp=<random_otp>&pub=<base64url_macPub>&name=<hostname>`。
   - 密文帧（`EncryptedEnvelope`）：`{ v: 1, senderId, targetId, iv, ct }`，采用 `AES-256-GCM`（12 字节随机 IV）加密 JSON-RPC 载荷。

```mermaid
sequenceDiagram
    participant Page as Mac 侧边栏 Page UI
    participant Host as Mac Bun Host 服务
    participant Relay as 线上中继 (magpie.dwy520ryj.xin)
    participant App as 手机 App (Expo)

    Page->>Host: POST /api/pair/create (经 _magpie/service/ 本地代理)
    Host->>Relay: WSS { type: "pair.registerOtp", otpHash, ttlSec: 300 }
    Relay-->>Host: { ok: true, expiresAt }
    Host-->>Page: 返回配对 URI 渲染二维码

    App->>App: 扫描二维码（或粘贴链接），生成本机 X25519 密钥对存入 SecureStore
    App->>Relay: HTTPS POST /pair/claim { macId, otp, mobileId, deviceName, mobilePubKey }
    Relay->>Host: WSS 转发 { type: "pair.request", mobileId, deviceName, mobilePubKey }
    Host->>Host: 派生该手机 sessionKey，写入 pairedMobiles 列表
    Host->>Relay: WSS { type: "pair.accept", mobileId, encryptedWelcome }
    Relay-->>App: 返回 200 { accepted: true, encryptedWelcome }
    App->>App: 派生 sessionKey 解密首帧数据，保存 PairedMacProfile，直达控制台首页
```

## 3. 核心数据模型与双向 RPC 协议契约（`packages/protocol`）

### 3.1 脱敏业务状态快照（`MagpieStateSnapshot`）

```typescript
export interface AgentModelSlot {
  slotId: string;               // 如 "subagent"（子代理槽）、"quiet"（轻量后台/Haiku 槽）
  label: string;                // 显示名，如 "子代理模型"、"轻量后台槽"
  currentModel: string;         // 空串或 "same" 代表跟随主模型（Same as lead）
  effort?: string;
  supportedEfforts: string[];
  allowSameAsMain: boolean;
}

export interface RoutingRuleItem {
  id: string;
  enabled: boolean;
  intent?: string;              // 自然语言意图描述，如 "编写或修复单元测试"
  minContextTokens?: number;    // 上下文长度下限，如 120000
  hasImage?: boolean;
  reasoning?: string;
  agentId?: string;
  targetModel: string;          // 命中后发往的目标 provider/model
}

export interface UsageAggregateBucket {
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  byModel: Array<{ model: string; calls: number; tokens: number; costUsd: number }>;
  byAgent: Array<{ agent: string; name: string; calls: number; tokens: number; costUsd: number }>;
}

export interface MagpieStateSnapshot {
  schemaVersion: 1;
  revision: number;
  capturedAt: string;
  macInfo: {
    macId: string;
    hostname: string;
    magpieVersion: string;
    gatewayPort: number;
  };
  agents: Array<{
    id: string;
    name: string;
    installed: boolean;
    connected: boolean;
    currentModel: string;
    effort?: string;
    supportedEfforts: string[];
    serviceTier: "off" | "priority" | "ultrafast";
    supportedServiceTiers: Array<"priority" | "ultrafast">;
    extraSlots: AgentModelSlot[];
    availableModels: string[];
    requiresRestart: boolean;
  }>;
  profiles: Array<{
    name: string;
    active: boolean;
  }>;
  recentSessions: Array<{
    sessionId: string;
    agentId: string;
    agentName: string;
    projectFolder: string;
    title: string;
    model: string;
    activeState: "running" | "idle";
    updatedAt: string;
    totalTokens: number;
    costUsd: number;
  }>;
  seatHealth: Array<{
    restKey: string;
    accountPin: string;
    providerId: string;
    providerName: string;
    displayLabel: string;
    modelId?: string;
    state: "resting" | "busy";
    reason?: string;
    restUntil?: string;
    loadPercent?: number;
    canUnrest: boolean;
  }>;
  quotas: Array<{
    providerId: string;
    providerName: string;
    accountPin: string;
    kind: "account" | "key";
    displayLabel: string;
    enabled: boolean;
    weight?: number;
    signInStatus: "ok" | "expired";
    planName?: string;
    checkin?: {
      enabled: boolean;
      checkedInToday: boolean;
      streakDays?: number;
      lastMessage?: string;
    };
    resets?: {
      count: number;
      byWindow: boolean;
      fiveHour?: number;
      weekly?: number;
      team?: number;
      nearestExpiresAt?: string;
      autoSpendExpiring: boolean;
      cards?: Array<{ id?: string; window?: string; expiresAt?: string }>;
    };
    windows: Array<{
      name: string;
      usedPercent?: number;
      displayText?: string;
      resetsAt?: string;
      aside?: boolean;
    }>;
  }>;
  providers: Array<{
    providerId: string;
    providerName: string;
    accountCount: number;
    poolStrategy: string;
    availablePoolStrategies: string[];
    limitRestOff: boolean;
    restCapOff: boolean;
  }>;
  usage: {
    today: UsageAggregateBucket;
    "7d": UsageAggregateBucket & { dailyBars: Array<{ date: string } & UsageAggregateBucket> };
    "30d": UsageAggregateBucket & { dailyBars: Array<{ date: string } & UsageAggregateBucket> };
  };
  routingGroups: Array<{
    id: string;
    name: string;
    strategy: string;
    availableStrategies: string[];
    classifierModel?: string;
    intentSureThreshold?: number;
    rules: RoutingRuleItem[];
    members: Array<{
      target: string;
      pinnedAccountPin?: string;
      pinnedAccountLabel?: string;
      enabled: boolean;
      weight?: number;
    }>;
  }>;
  groupTemplates: Array<{
    kind: "smart" | "thrifty" | "steady";
    title: string;
    summary: string;
    ready: boolean;
    missingHint?: string;
  }>;
  providerPresets: Array<{
    id: string;
    name: string;
    authKind: "api_key" | "browser_oauth_mac_only";
  }>;
}
```

### 3.2 实时路由与上下文窗口构成模型（`LiveRouteTraceItem`）

```typescript
export interface LiveRouteTraceItem {
  routeId: string;
  startedAt: string;
  status: "in_flight" | "ok" | "error";
  httpStatus?: number;
  agentId: string;
  agentName: string;
  folder?: string;
  requestedModel: string;
  servedProvider?: string;
  servedModel?: string;
  servedAccountLabel?: string;
  serviceTier?: "priority" | "ultrafast";
  intentMatched?: string;
  attempts: Array<{
    provider: string;
    accountLabel?: string;
    model: string;
    status: number | "in_flight";
    reason?: string;
    ms?: number;
  }>;
  contextWindow?: {
    usedTokens: number;
    limitTokens: number;
    systemTokens: number;
    toolsTokens: number;
    cachedTokens: number;
    historyTokens: number;
  };
  ttftMs?: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  costUsd?: number;
  maskedCount?: number;
}
```

### 3.3 双向加密 RPC 指令集

| 方向 | 方法名（`method`） | 请求参数（`params`） | 执行逻辑与返回结果 | 对应故事 |
| :--- | :--- | :--- | :--- | :--- |
| **Mac → 手机** | `state.sync` | `{ full?, patch?, revision }` | 本机状态变化时实时推送给在线已连接手机 | US-05 |
| **Mac → 手机** | `trace.batch` | `{ inFlightCount, items: LiveRouteTraceItem[] }` | 向已订阅手机每 `500ms` 合并推送在途与新完成请求 | US-13 |
| **手机 → Mac** | `state.getNow` | `{}` | 连接建立后立即拉取最新全量 `MagpieStateSnapshot` | US-04, US-07 |
| **手机 → Mac** | `trace.subscribe` / `unsubscribe` | `{}` | 进入/离开“实时路由”Tab 按需开关实时流轮询 | US-13 |
| **手机 → Mac** | `agent.setModel` | `{ agentId, model, slotId? }` | 切换主模型或指定副槽（`subagent` / `quiet`）模型 | US-04 |
| **手机 → Mac** | `agent.setEffort` | `{ agentId, effort, slotId? }` | 更新主模型或副槽推理强度档位 | US-04 |
| **手机 → Mac** | `agent.setServiceTier` | `{ agentId, tier: "off" \| "priority" \| "ultrafast" }` | 开关指定 Agent 当前模型的 ⚡ Fast / Ultrafast 极速档 | US-04 |
| **手机 → Mac** | `profile.apply` / `saveCurrent` / `delete` | `{ name }` | 一键应用、另存当前或删除全局 Profile 快照 | US-06 |
| **手机 → Mac** | `seat.unrest` | `{ restKey }` | 立即解除指定账号或指定子模型（`restID`）冷却锁 | US-14 |
| **手机 → Mac** | `group.create` | `{ kind: "smart" \| "thrifty" \| "steady" \| "blank", name? }` | 套用官方模板或空白新建路由组并返回快照 | US-09 |
| **手机 → Mac** | `group.update` | `{ groupId, name?, strategy, classifierModel?, intentSureThreshold?, rules, members }` | 原子保存路由组的条件分流规则、意图阈值、兜底策略及成员（含绑号） | US-09 |
| **手机 → Mac** | `group.delete` | `{ groupId }` | 删除指定路由组 | US-09 |
| **手机 → Mac** | `quota.spendReset` / `setAutoReset` | `{ accountPin, window?, enabled? }` | 选窗消耗重置卡或切换临期自动用卡开关 | US-16 |
| **手机 → Mac** | `account.checkin` | `{ accountPin? }` | 执行全量一键签到或单账号签到 | US-15 |
| **手机 → Mac** | `quota.refresh` | `{ providerId? }` | 触发本机实时拉取最新配额窗口与重置卡余量 | US-07 |
| **手机 → Mac** | `provider.setPoolAndPolicy` | `{ providerId, poolStrategy?, accountWeights?, limitRestOff?, restCapOff? }` | 原子更新同供应商多号池轮询策略、权重及 429/5xx 不冷却开关 | US-10 |
| **手机 → Mac** | `account.test` | `{ accountPin, model? }` | 携带 `X-Magpie-Account: <accountPin>` 发送最小探针请求返回 `{ ok, latencyMs, errorText }` | US-10 |
| **手机 → Mac** | `account.update` | `{ accountPin, enabled?, alias? }` | 启用/停用单个账号或修改备注别名 | US-10 |
| **手机 → Mac** | `provider.addApiKey` | `{ presetId, apiKey, alias? }` | 新增 API Key 供应商并立即清除内存明文 | US-10 |
| **手机 → Mac** | `device.unbindSelf` | `{ mobileId }` | 手机端主动解绑时通知 Mac 移除授权记录 | US-03 |

## 4. Mac 端插件后台采集与执行机制（`packages/plugin`）

1. **默认中继与单实例锁**：`package.json` 的 `magpie.options.relayUrl` 默认指向 `wss://magpie.dwy520ryj.xin`；`flock` 锁定 `~/.config/magpie/mobile-bridge.lock` 保持桌面端单实例运行；`hooks.ts` 同步 `return undefined` 借网关启动自动上线。
2. **增量与按需采集**：`usage.jsonl` 字节偏移增量聚合近 30 天 `dailyBars[]`；`trace-streamer.ts` 仅当存在在线订阅手机时每 `500ms` 轮询本机网关 `/v1/magpie/trace`。
3. **单号固定测速与串行原子写入**：`account.test` 附带 `X-Magpie-Account` 头部发送 `max_tokens: 1` 探针请求测延迟；写操作经单进程 Async Mutex 串行调用 `magpie` CLI 或同目录临时文件 `fsync + rename` 原子替换。

## 5. 自托管轻量加密中继设计（`packages/relay` · 部署于 `magpie.dwy520ryj.xin`）

中继直接运行在已备好的服务器与域名 **`magpie.dwy520ryj.xin`** 上，采用轻量 **Bun / Node 原生 HTTP + WebSocket 服务**，前置服务器 Nginx / Caddy 处理 443 端口 HTTPS 与 WebSocket `Upgrade` 反向代理：

| 路径 | 协议 / 方法 | 处理职责 |
| :--- | :--- | :--- |
| `/health` | `GET (HTTPS)` | 返回 `{ ok: true, service: "magpie-mobile-relay" }` 供部署健康检查 |
| `/ws/mac/:macId` | `WSS Upgrade` | 校验 Mac 的 `Ed25519` 签名接入或创建内存房间 `RelayRoom`，向房间内手机同步在线状态 |
| `/pair/claim` | `POST (HTTPS)` | 核销房间内注册的 `otp`，常规有效期为 5 分钟，旧中继为 60 秒，将手机公钥转交在线 Mac 并原样返回加密 `Welcome` |
| `/ws/mobile/:macId` | `WSS Upgrade` | 校验 `mobileId` 在该房间授权列表内后接入连接，纯内存双向转发 `EncryptedEnvelope` 密文帧 |

- **部署与常驻方式**：服务端监听本机回环端口（如 `127.0.0.1:<port>`），通过 `systemd`（或 `pm2` / Docker `restart: always`）常驻守护；Nginx / Caddy 将 `magpie.dwy520ryj.xin` 的 `/` 与 `/ws/*` 反向代理至该端口并配置 `proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; proxy_read_timeout 3600s;`。

## 6. 全端页面视觉、控件行为与数据源映射规范（UI Specification）

移动端采用底部 **4-Tab 一级导航**：**`控制台`**、**`实时路由`**、**`额度用量`**、**`号池管理`**。

### 6.1 页面 M1 & A0 & H1：Mac 侧边栏绑定页、扫码页与顶栏机器切换器
- **Mac 侧边栏页 M1**：展示中继在线胶囊（`已连接加密中继 · magpie.dwy520ryj.xin`）与本机 `hostname`、配对二维码与“刷新二维码”按钮、已授权移动设备列表与“解绑”按钮。
- **手机扫码页 A0 & 顶栏 H1**：扫码页支持相机扫描与“粘贴配对链接绑定”；顶栏左上角机器胶囊点击弹出 `MacSwitcherSheet` 支持多台已绑定 Mac 切换、修改备注名与 `+ 扫码绑定新 Mac`。

### 6.2 页面 A1：Tab 1「控制台（Overview）」

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **Profile 胶囊 / `+ 保存当前`** | 点按切换、点按末尾 `+ 保存当前` 新建快照、长按已有项删除 | RPC `profile.apply` / `saveCurrent` / `delete` | `snapshot.profiles[]` |
| **主模型框与副模型槽位行** | 点击弹出 `ModelPickerSheet` 搜索切换主槽或副槽（子代理/轻量槽）模型 | RPC `agent.setModel({ agentId, model, slotId })` | `agent.currentModel` 与 `agent.extraSlots[]` |
| **Effort 分段条与 `⚡ Fast` 胶囊** | 分段切换推理档位；点击闪电胶囊开关加速服务档 | RPC `agent.setEffort` / `agent.setServiceTier` | `agent.supportedEfforts`、`agent.serviceTier`、`supportedServiceTiers` |
| **最近活跃会话列表行** | 只读展示最近最多 20 条项目会话状态与消耗 | 无（纯只读展示） | `snapshot.recentSessions[]` |

### 6.3 页面 A2：Tab 2「实时路由（Live & Routing）」与抽屉套件

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **实时请求流与筛选栏** | 进入本 Tab 自动发 `trace.subscribe`，离开自动发 `unsubscribe`；支持筛选 | 本地过滤 + RPC 订阅开关 | `traceBatch.inFlightCount` 与 `liveTraces[]` |
| **单笔详情：上下文窗口构成条** | 点击请求卡打开 `RouteDetailSheet`，渲染四色窗口构成比例条与逐跳轨迹 | 打开本地抽屉 | `traceItem.contextWindow`、`intentMatched`、`attempts[]` |
| **冷却席位“立即恢复”按钮** | 解除指定账号或子模型冷却锁 | RPC `seat.unrest({ restKey })` | `snapshot.seatHealth[]` |
| **+ 新建路由组（含三套模板）** | 打开模板抽屉，一键套用 `smart / thrifty / steady` 或空白创建 | RPC `group.create({ kind, name })` | `snapshot.groupTemplates[]` |
| **路由规则、阈值、成员绑号与删除** | 编排规则链、设置意图阈值、绑定成员指定账号、保存或删除路由组 | RPC `group.update(...)` / `group.delete({ groupId })` | `snapshot.routingGroups[]` 与同供应商 `quotas[]` |

### 6.4 页面 A3：Tab 3「额度用量（Quotas & Usage）」

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **一键签到与刷新配额** | 右上角触发每日签到与实时刷新配额进度条 | RPC `account.checkin` / `quota.refresh` | `snapshot.quotas[]` |
| **重置卡操作栏与选窗抽屉** | 拨动“临期自动用”开关，或点“使用重置卡”选窗确认回血 | RPC `quota.setAutoReset` / `quota.spendReset` | `quota.resets` 与 `quota.windows[]` |
| **每日消耗柱状图（7d / 30d）** | 点击单根日期柱下钻查看当天四宫格与排行，再点恢复全周期 | 本地状态 `selectedDate` 切换数据源 | `usage[period]` 与 `usage[period].dailyBars[]` |

### 6.5 页面 A4：Tab 4「号池管理（Accounts & Device）」

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **供应商多号池策略与账号权重** | 多账号时切换池轮询策略；选 `weight` 时支持点按调整单号权重 | RPC `provider.setPoolAndPolicy` | `snapshot.providers[]` 与 `quotas[].weight` |
| **单账号“测速”按钮** | 对该账号单独发送探针请求，行内回显毫秒延迟（如 `✓ 132ms`） | RPC `account.test({ accountPin })` | `quota.accountPin` |
| **遇 429 立即重试 / 5xx 不冷却** | 切换供应商级 `limitRestOff` 与 `restCapOff` 持久开关 | RPC `provider.setPoolAndPolicy` | `snapshot.providers[].{limitRestOff, restCapOff}` |
| **账号维护与移除当前 Mac** | 启停账号、改名、粘贴 API Key（OAuth 友好引导回 Mac）及移除当前电脑 | RPC `account.update` / `provider.addApiKey` / `unbindMac` | `snapshot.quotas[]`、`providerPresets[]`、`activeMacId` |

### 6.6 全端页面矢量参考示例图集（`docs/mockups/`）

**1. Mac 端侧边栏「移动端绑定」插件页**

![Mac 端侧边栏移动端绑定页](./mockups/01-mac-sidebar-plugin.svg)

**2. Tab 1「控制台」（主/副模型槽位、`⚡ Fast` 加速胶囊、`+ 保存当前` Profile、活跃会话）与「模型切换抽屉」**

![移动端控制台与模型选择抽屉](./mockups/02-mobile-overview-and-picker.svg)

**3. Tab 2「实时路由」（实时请求瀑布流、故障转移链路、单笔请求上下文窗口四色构成抽屉）**

![移动端实时请求流与上下文窗口构成抽屉](./mockups/03-mobile-live-requests-and-context.svg)

**4. Tab 2「路由状态与规则编排」（冷却席位立即恢复、官方三模板新建、条件分流规则与成员固定绑号）**

![路由状态冷却恢复与条件分流规则编排](./mockups/04-mobile-routing-rules-and-templates.svg)

**5. Tab 3「额度用量」（一键签到、配额重置卡管理与选窗确认抽屉、近 7 天按日柱状图点击下钻）**

![额度配额重置卡与用量按日下钻](./mockups/05-mobile-quotas-resets-and-usage.svg)

**6. Tab 4「号池管理」（多账号池策略、单账号连通测速 `✓ 132ms`、遇 429 限流立即重试开关）与「顶栏多机切换抽屉」**

![号池管理测速限流策略与多机切换抽屉](./mockups/06-mobile-accounts-and-mac-switcher.svg)

## 7. 核心非功能与发行配置基线

1. **端到端密文与凭证零出端**：`magpie.dwy520ryj.xin` 中继仅在内存转发 AES-256-GCM 密文帧；`collector.ts` 采用白名单字段映射，严禁输出完整 API Key、OAuth Token 或对话 Prompt 原文，`mobile-bridge-state.json` 权限设为 `0600`。
2. **网关零阻塞与轻量采集**：`hooks.ts` 同步 `return undefined`（零异步等待）；`usage.jsonl` 采用字节偏移增量读取；实时请求流按需开启与退订。
3. **线上中继与双端发行构建对齐**：中继服务常驻部署于 `magpie.dwy520ryj.xin`；iOS 端按 `docs/IOS_RELEASE_CONFIG.md`（`xin.dwy520ryj.magpiemobile`、`teamId: UUH2XCRF4Y`、`ascAppId: 6842041094`、`ITSAppUsesNonExemptEncryption: false`）打包上传 TestFlight；Android 端编译输出独立签名安装包 `dist/magpie-mobile-release.apk`。
