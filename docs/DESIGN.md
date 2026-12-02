# Magpie-mobile 系统与页面详细设计文档（DESIGN v1.6 · 封板定稿版）

| 属性 | 内容 |
| :--- | :--- |
| **项目名称** | Magpie-mobile |
| **代码仓库** | `dwy124610/magpie-mobile`（Private） |
| **关联文档** | `docs/PRD.md`（v1.3 需求规范）· `docs/ACCEPTANCE.md`（v1.4 验收规范） |
| **技术栈选型** | TypeScript Monorepo（Bun Workspaces）· `@noble` 密码学套件 · Cloudflare Workers & Durable Objects · Expo（React Native） |
| **文档版本** | v1.6（封板定稿版：完整覆盖副模型槽位、⚡ Fast 开关、Profile 保存、路由组模板与绑号、上下文窗口条、按日下钻、多号池策略与单号测速） |
| **更新日期** | 2026-12-02 |

## 1. 系统总体架构与模块边界

系统由 **共享协议层（`packages/protocol`）**、**Mac 端 Magpie 插件（`packages/plugin`）**、**云端轻量加密中继（`packages/relay`）** 与 **跨平台移动客户端（`apps/mobile`）** 四个模块组成。全栈统一使用 TypeScript 编写，共享同一份类型契约与端到端加密实现。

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

    subgraph Cloud["Cloudflare 边缘网络"]
        Worker["Relay Worker 路由入口"]
        RoomDO["RelayRoom Durable Object (按 macId 隔离)"]
        SnapStore["最新密文快照缓存 (<= 256 KB)"]
        Worker <--> RoomDO
        RoomDO <--> SnapStore
    end

    subgraph Phone["iOS / Android 客户端 (Expo)"]
        SecureStore["系统安全存储 (多台 Mac 密钥列表)"]
        MobileStore["Zustand 多机状态仓 + 按需实时流缓冲"]
        MobileUI["黄金 4-Tab UI (控制台 / 实时路由 / 额度用量 / 号池管理)"]
        SecureStore <--> MobileStore
        MobileStore <--> MobileUI
    end

    PluginHost <-->|"Outbound WSS (AES-256-GCM 密文帧)"| Worker
    Worker <-->|"WSS (快照 + 按需实时路由流)"| MobileStore
```

### 1.1 Monorepo 目录结构与职责划分

| 路径 | 包名 | 运行时环境 | 核心职责边界 |
| :--- | :--- | :--- | :--- |
| `packages/protocol/` | `@magpie-mobile/protocol` | 纯标准 TS（全端通用） | Zod 消息与规则 Schema、状态快照类型、`X25519 + HKDF + AES-256-GCM` 加解密、`fflate` 压缩与防重放序号器 |
| `packages/relay/` | `@magpie-mobile/relay` | Cloudflare Workers + DO | 配对 OTP 交换路由、按 `macId` 隔离的 WebSocket Hibernation 房间转发、离线密文快照存取与设备吊销踢断 |
| `packages/plugin/` | `magpie-plugin-mobile` | Magpie 内置 Bun 宿主 + WebView | `flock` 单实例锁、空网关 Hook 自启动、配对二维码服务、全量状态/会话/实时流采集、单号测速与 CLI 原子执行器 |
| `apps/mobile/` | `@magpie-mobile/app` | Expo（iOS & Android） | 扫码握手、多台 Mac 顶栏切换、乐观更新状态机、按需实时流订阅及四大业务 Tab 与操作抽屉 |
| `docs/` | 文档目录 | Markdown / SVG | 存放 `PRD.md`、`DESIGN.md`、`ACCEPTANCE.md` 与 `mockups/` 视觉示例图 |

## 2. 零信任扫码配对与端到端加密设计

1. **跨端密码学套件**：统一采用 `@noble/curves`（`x25519`、`ed25519`）、`@noble/hashes`（`hkdf`、`sha256`）与 `@noble/ciphers`（`gcm`）。
2. **双层密钥机制**：
   - 每台扫码手机与 Mac 通过 `X25519 + HKDF-SHA256` 派生专属 `sessionKey`（加密点对点 RPC 指令及实时请求流 `trace.batch`）。
   - Mac 维护房间级 32 字节对称密钥 `snapshotKey`（加密广播快照与离线缓存），在配对成功时经 `sessionKey` 加密下发；任一手机解绑时立即生成新 `snapshotKey` 同步给剩余合法手机，确保被解绑手机无法再解密后续离线快照。
3. **扫码配对协议与防重放封装**：
   - 二维码编码紧凑 URI：`magpie-mobile://pair?v=1&relay=<encoded_wss_url>&macId=<id>&otp=<random_otp>&pub=<base64url_macPub>&name=<hostname>`（有效期 60 秒，单次核销）。
   - 密文帧（`EncryptedEnvelope`）包含：`v: 1`、`kind: "rpc" | "snapshot"`、`senderId`、`targetId`、单调递增 `seq`、12 字节随机 `iv` 及绑定完整路由头 AAD（`${v}:${kind}:${macId}:${senderId}:${targetId}:${seq}`）的 `AES-256-GCM` 密文 `ct`。

```mermaid
sequenceDiagram
    participant Page as Mac 侧边栏 Page UI
    participant Host as Mac Bun Host 服务
    participant Relay as Cloudflare Relay (Room DO)
    participant App as 手机 App (Expo)

    Page->>Host: POST /api/pair/create (经 _magpie/service/ 本地代理)
    Host->>Relay: WSS { type: "pair.registerOtp", otpHash, ttlSec: 60 }
    Relay-->>Host: { ok: true, expiresAt }
    Host-->>Page: 返回配对 URI 与 60s 倒计时渲染二维码

    App->>App: 相机扫描二维码，生成本机 X25519 密钥对存入 SecureStore
    App->>Relay: HTTPS POST /pair/claim { macId, otp, mobileId, deviceName, mobilePubKey }
    Relay->>Relay: 校验 SHA256(otp) 未过期且未使用，立即单次核销删除
    Relay->>Host: WSS 转发 { type: "pair.request", mobileId, deviceName, mobilePubKey }
    Host->>Host: 派生该手机 sessionKey，写入 pairedMobiles 列表
    Host->>Relay: WSS { type: "pair.accept", mobileId, encryptedWelcome (含 snapshotKey + 首帧快照) }
    Relay-->>App: 返回 200 { accepted: true, encryptedWelcome }
    App->>App: 派生 sessionKey 解密 Welcome，保存 PairedMacProfile，直达控制台首页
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
    id: string;                 // 如 "claude", "codex", "claude#work"
    name: string;
    installed: boolean;
    connected: boolean;
    currentModel: string;       // 主槽模型，空字符串代表原生默认
    effort?: string;
    supportedEfforts: string[];
    serviceTier: "off" | "priority" | "ultrafast"; // ⚡ Fast / Ultrafast 加速状态
    supportedServiceTiers: Array<"priority" | "ultrafast">;
    extraSlots: AgentModelSlot[]; // 子代理与轻量后台副模型槽位列表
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
    accountPin: string;         // 如 "claude/a1b2c3d4"（供路由绑号与单号测速复用）
    kind: "account" | "key";
    displayLabel: string;
    enabled: boolean;
    weight?: number;            // 在同供应商 weight 池策略下的权重（默认 1）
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
  providers: Array<{            // 供应商级多账号池策略与限流容错策略
    providerId: string;
    providerName: string;
    accountCount: number;
    poolStrategy: string;       // "smart" | "order" | "rotate" | "usage" | "pace" | "weight" | 插件策略
    availablePoolStrategies: string[];
    limitRestOff: boolean;      // 遇 429 或限额拒绝立即重试（不进冷却）
    restCapOff: boolean;        // 遇 5xx 或未知闪断不进冷却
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
      target: string;           // provider/model
      pinnedAccountPin?: string;// 可选固定走某一个具体账号（Member Account Pin）
      pinnedAccountLabel?: string;
      enabled: boolean;
      weight?: number;
    }>;
  }>;
  groupTemplates: Array<{       // 新建路由组三套官方智能模板可用性状态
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
  serviceTier?: "priority" | "ultrafast"; // 本次实际执行的加速档位标记
  intentMatched?: string;
  attempts: Array<{
    provider: string;
    accountLabel?: string;
    model: string;
    status: number | "in_flight";
    reason?: string;
    ms?: number;
  }>;
  contextWindow?: {             // 单笔请求上下文窗口占用与组成（纯 Token 计数，不含正文）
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

### 3.3 双向加密 RPC 指令集（完整封板列表）

| 方向 | 方法名（`method`） | 请求参数（`params`） | 执行逻辑与返回结果 | 对应故事 |
| :--- | :--- | :--- | :--- | :--- |
| **Mac → 手机** | `state.sync` | `{ full?, patch?, revision }` | 状态变化推送并更新 Relay 密文快照 | US-05, US-11 |
| **Mac → 手机** | `trace.batch` | `{ inFlightCount, items: LiveRouteTraceItem[] }` | 向已订阅手机每 `500ms` 合并推送在途与新完成请求 | US-13 |
| **手机 → Mac** | `trace.subscribe` / `unsubscribe` | `{}` | 进入/离开“实时路由”Tab 按需开关实时流轮询 | US-13 |
| **手机 → Mac** | `agent.setModel` | `{ agentId, model, slotId? }` | 切换主模型或指定副槽（`subagent` / `quiet`）模型 | US-04 |
| **手机 → Mac** | `agent.setEffort` | `{ agentId, effort, slotId? }` | 更新主模型或副槽推理强度档位 | US-04 |
| **手机 → Mac** | `agent.setServiceTier` | `{ agentId, tier: "off" \| "priority" \| "ultrafast" }` | 开关指定 Agent 当前模型的 ⚡ Fast / Ultrafast 极速档 | US-04 |
| **手机 → Mac** | `profile.apply` | `{ name }` | 一键应用指定全局 Profile 快照 | US-06 |
| **手机 → Mac** | `profile.saveCurrent` | `{ name }` | 将当前整机各 Agent 配置另存为新 Profile | US-06 |
| **手机 → Mac** | `profile.delete` | `{ name }` | 删除指定的已存 Profile | US-06 |
| **手机 → Mac** | `seat.unrest` | `{ restKey }` | 立即解除指定账号或指定子模型（`restID`）冷却锁 | US-14 |
| **手机 → Mac** | `group.create` | `{ kind: "smart" \| "thrifty" \| "steady" \| "blank", name? }` | 套用官方模板或空白新建路由组并返回新 `groupId` 与快照 | US-09 |
| **手机 → Mac** | `group.update` | `{ groupId, name?, strategy, classifierModel?, intentSureThreshold?, rules, members }` | 原子保存路由组的条件分流规则、意图阈值、兜底策略及成员（含绑号） | US-09 |
| **手机 → Mac** | `group.delete` | `{ groupId }` | 删除指定路由组 | US-09 |
| **手机 → Mac** | `quota.spendReset` | `{ accountPin, window?, cardId? }` | 消耗一张最快到期的指定窗口重置卡并立即刷新配额 | US-16 |
| **手机 → Mac** | `quota.setAutoReset` | `{ accountPin, enabled }` | 切换指定账号的临期自动用卡开关 | US-16 |
| **手机 → Mac** | `account.checkin` | `{ accountPin? }` | 执行全量一键签到或单账号签到 | US-15 |
| **手机 → Mac** | `quota.refresh` | `{ providerId? }` | 触发本机实时拉取最新配额窗口与重置卡余量 | US-07 |
| **手机 → Mac** | `provider.setPoolAndPolicy` | `{ providerId, poolStrategy?, accountWeights?, limitRestOff?, restCapOff? }` | 原子更新同供应商多号池轮询策略、权重及 429/5xx 不冷却开关 | US-10 |
| **手机 → Mac** | `account.test` | `{ accountPin, model? }` | 携带 `X-Magpie-Account: <accountPin>` 发送最小探针请求（支持测关闭态账号），返回 `{ ok, latencyMs, testedModel, errorText }` | US-10 |
| **手机 → Mac** | `account.update` | `{ accountPin, enabled?, alias? }` | 启用/停用单个账号或修改备注别名 | US-10 |
| **手机 → Mac** | `provider.addApiKey` | `{ presetId, apiKey, alias? }` | 新增 API Key 供应商并立即销毁内存明文 | US-10 |
| **手机 → Mac** | `device.unbindSelf` | `{ mobileId }` | 手机端主动解绑时移除授权并轮换 `snapshotKey` | US-03 |

## 4. Mac 端插件后台采集与执行机制（`packages/plugin`）

1. **单实例锁与零开销自启动**：`flock` 锁定 `~/.config/magpie/mobile-bridge.lock`；`hooks.ts` 同步 `return undefined` 借网关启动自动上线。
2. **增量与按需采集**：
   - `usage.jsonl` 字节偏移增量聚合，按本地自然日分桶生成最近 30 天 `dailyBars[]`，直接支撑前端点击单日柱状图零延迟下钻。
   - `trace-streamer.ts` 仅当 `traceSubscribers.size > 0` 时以 `500ms` 轮询本机网关 `/v1/magpie/trace`，提取 `Route.Prompt` 中的数值型窗口填充与组成 Token 数构造 `contextWindow`。
3. **单号固定测速（`account.test`）**：
   - 直接向本机回环网关推理端点发送 `max_tokens: 1` 的最小探针请求，请求头附带 `X-Magpie-Account: encodeURIComponent(accountPin)`（利用 Magpie 原生单账号固定试跑机制，即使 `enabled: false` 的账号也能独立测通且失败不触发冷却惩罚），统计端到端耗时 `latencyMs` 返回给手机。
4. **串行原子执行队列（`executor.ts`）**：通过 Async Mutex 串行调用 `magpie` CLI（如 `magpie group template ...`、`magpie profiles ...`、`magpie provider pool ...`）或执行同目录临时文件 `fsync + rename` 原子更新，彻底规避 0 字节文件回滚。

## 5. 云端轻量加密中继设计（`packages/relay`）

基于 **Cloudflare Workers + Durable Objects（WebSocket Hibernation API）**：`/ws/mac/:macId`（Ed25519 时间窗验签）、`/pair/claim`（60 秒单次核销、连错 5 次销毁 OTP）、`/ws/mobile/:macId`（白名单接入即下发 `presence` 与 `latestSnapshotEnvelope`）。`snapshot` 覆盖写入 `<= 256 KB` 密文；`rpc` 纯内存透传零存储写。

## 6. 全端页面视觉、控件行为与数据源映射规范（UI Specification）

移动端保持最舒适的底部 **4-Tab 一级导航**：**`控制台`**、**`实时路由`**、**`额度用量`**、**`号池管理`**。

### 6.1 页面 M1 & A0 & H1：Mac 侧边栏绑定页、扫码页与顶栏机器切换器
- **Mac 侧边栏页 M1**：展示中继在线胶囊与 `hostname`、60s 倒计时二维码（归零遮罩提示刷新）及已授权手机列表与二次确认“解绑”按钮。
- **手机扫码页 A0 & 顶栏 H1**：扫码页兼具相机扫描与“粘贴配对链接绑定”；顶栏机器胶囊弹出 `MacSwitcherSheet` 支持多台 Mac 切换、改备注名与新增扫码；离线时展开琥珀色只读横幅并将全部写控件降为 `45%` 不透明度锁定。

### 6.2 页面 A1：Tab 1「控制台（Overview）」

- **页面长什么样**：
  1. **顶部“工作流快照（Profiles）”横向栏**：激活胶囊实心高亮带 `✓`，长按任意胶囊弹出“删除预设档”确认框；横栏最右侧固定一枚虚线描边胶囊 **`+ 保存当前`**（点击输入名字将当前整机主/副模型配置存为新 Profile）。
  2. **中部“AI 编程代理（Agents）”卡片流**：
     - 卡片主区展示工具名、接管徽标与**主模型选择框**；主模型框下方左侧为 `low | medium | high` 推理档位分段条，右侧紧挨一枚 **`⚡ Fast`** 加速胶囊按钮（支持 `ultrafast` 时支持切换 `Off / ⚡ Fast / ⚡⚡ Ultra`）。
     - **副模型槽位折叠/展开区**：当 `agent.extraSlots.length > 0`（如 Claude Code、Codex）时，卡片下半部渲染精致缩进的副槽位行（如 `↳ 子代理模型: deepseek/deepseek-v4 ›`、`↳ 轻量后台槽: claude-haiku-4 ›`），点击弹出 `ModelPickerSheet`（置顶增加“跟随主模型”选项）。
  3. **底部“最近活跃项目会话（Sessions）”列表**：紧凑只读展示在跑脉冲蓝点、`projectFolder`、`agentName`、模型、相对时间与花费。

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **Profile 胶囊 / `+ 保存当前`** | 点按切换、点按末尾 `+ 保存当前` 新建快照、长按已有项删除 | RPC `profile.apply` / `saveCurrent` / `delete` | `snapshot.profiles[]` |
| **主模型框与副模型槽位行** | 点击弹出 `ModelPickerSheet` 搜索切换对应槽位模型 | RPC `agent.setModel({ agentId, model, slotId })` | 主槽取 `agent.currentModel`，副槽取 `agent.extraSlots[]` |
| **Effort 分段条与 `⚡ Fast` 胶囊** | 分段切换推理档位；点击闪电胶囊开关加速服务档 | RPC `agent.setEffort` / `agent.setServiceTier` | `agent.supportedEfforts`、`agent.serviceTier`、`supportedServiceTiers` |
| **最近活跃会话列表行** | 只读展示最近最多 20 条项目会话状态与消耗 | 无（纯只读展示） | `snapshot.recentSessions[]` |

### 6.3 页面 A2：Tab 2「实时路由（Live & Routing）」与抽屉套件

- **页面长什么样**：顶部分段切换 **`实时请求 | 路由状态`**：
  1. **子视图一「实时请求」与「单笔路由详情抽屉（`RouteDetailSheet`）」**：
     - 列表卡片展示在途脉冲或状态码、`Agent · folder`、应答模型、琥珀色 429 故障转移链路、TTFT、总耗时、花费，以及 `⚡ Fast` 加速微章和 `🛡️ 脱敏 N 处` 盾牌标。
     - **点击卡片弹出 `RouteDetailSheet`**：顶部展示 **「上下文窗口占用与构成卡」**——显示总填充进度（如 `142k / 200k · 71%`）与四色水平比例条（`系统提示词` / `工具定义` / `缓存命中读取` / `对话历史`），下方依次展示意图分类命中详情与 `attempts[]` 逐跳耗时明细。
  2. **子视图二「路由状态」与「新建/编辑路由组抽屉」**：
     - 上半区 **异常与冷却席位**：按账号或受限子模型展示恢复倒计时与 **`立即恢复`** 按钮。
     - 下半区 **路由组列表**：区块右上角新增 **`+ 新建路由组`** 按钮——点击弹出模板选择抽屉，列出三张官方智能模板卡片（`⚡ smart · 难易智能分流`、`💰 thrifty · 省钱优先`、`🛡️ steady · 多厂商高可用容灾`）及 `空白自定义创建`。
     - **路由组编辑抽屉（`RoutingGroupEditorSheet`）**：分区 A 为按序匹配的 `条件分流规则链`（支持启停、排序、增删改条件与目标模型）；分区 B 为 `意图分类器与把握度阈值`；分区 C 为 `兜底策略与成员列表`——每个成员行支持点按小标签**“固定绑定账号”**（选择特定 `accountPin` 或默认“任意可用账号”）；抽屉最底部附二次确认红色按钮“删除该路由组”。

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **单笔详情：上下文窗口构成条** | 四色分段比例条展示本次请求窗口填充度与缓存结构 | 点击请求卡打开本地 `RouteDetailSheet` | `traceItem.contextWindow.{usedTokens, limitTokens, systemTokens, toolsTokens, cachedTokens, historyTokens}` |
| **冷却席位“立即恢复”按钮** | 解除整号或单子模型冷却锁 | RPC `seat.unrest({ restKey })` | `snapshot.seatHealth[]` |
| **+ 新建路由组（含三套模板）** | 打开模板抽屉，一键生成智能路由组或空白组 | RPC `group.create({ kind, name })` | 模板可用性源自 `snapshot.groupTemplates[]` |
| **路由规则、阈值、成员绑号与删除** | 编排规则链、设置成员固定账号、保存或底部二次确认删除路由组 | RPC `group.update(...)` / `group.delete({ groupId })` | `snapshot.routingGroups[]`；绑号候选源自同 `providerId` 下的 `quotas[]` |

### 6.4 页面 A3：Tab 3「额度用量（Quotas & Usage）」

- **页面长什么样**：顶部分段切换 **`订阅配额 | 用量账单`**：
  1. **子视图一「订阅配额」**：右上角并排 `一键签到` 与 `刷新`；每张卡片展示三色窗口进度条、倒计时、签到微章，以及底部内嵌的 **重置卡操作栏**（余卡明细、最快到期日、`临期自动用` 开关、`使用重置卡` 按钮及底部选窗二次确认抽屉 `SpendResetSheet`）。
  2. **子视图二「用量账单（含按日柱状图点击下钻）」**：选中 `近 7 天` 或 `近 30 天` 时，四宫格上方展开可交互的 **每日消耗柱状图卡片**：点击某天柱子高亮该日并将四宫格与模型/Agent 排行榜切换为单日明细，再次点击同一柱子恢复全周期汇总。

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **重置卡操作栏与选窗抽屉** | 拨动自动用卡开关，或点“使用重置卡”选定窗口二次确认回血 | RPC `quota.setAutoReset` / `quota.spendReset` | `quota.resets` 与 `quota.windows[]` |
| **每日消耗柱状图（7d / 30d）** | 点击单根日期柱下钻查看单日四宫格与排行，再点恢复全周期 | 本地状态 `selectedDate` 切换数据源（零网络等待） | 全周期取 `usage[period]`，单日下钻取 `usage[period].dailyBars.find(...)` |

### 6.5 页面 A4：Tab 4「号池管理（Accounts & Device）」

- **页面长什么样**：
  1. **上半区“供应商与多账号池管理”**：右上角 `+ 添加供应商` 按钮；按供应商渲染分组卡片：
     - **供应商卡头**：在 `accountCount >= 2` 时直接展示 **池轮询策略胶囊选择器**（如 `池策略: smart ▾`）。
     - **旗下账号/Key 列表行**：展示备注名或掩码、铅笔改名图标（`weight` 策略下附 `权重 ×N` 微章）、轻量 **`测速`** 按钮（点击原位回显 `✓ 132ms` 或 `✗ 401`）与启用 Switch。
     - **卡片底部容错策略区**：并列展示 **`遇 429 限流立即重试（不进冷却）`** Switch 与 **`遇 5xx 闪断不进冷却`** Switch。
  2. **下半区“当前连接电脑”**：展示当前绑定 Mac 的 `hostname`、Magpie 版本号及底部红色描边按钮“移除当前绑定的 Mac”。

| 页面元素 / 按钮 | 控件类型与点击功能 | 触发接口 / 动作 | 元素值精确数据来源 |
| :--- | :--- | :--- | :--- |
| **供应商多号池策略与账号权重** | 多账号时切换池轮询策略；选 `weight` 时支持点按调整单号权重 | RPC `provider.setPoolAndPolicy({ providerId, poolStrategy, accountWeights })` | `snapshot.providers[].{poolStrategy, availablePoolStrategies}` 与 `quotas[].weight` |
| **单账号“测速”按钮** | 对该账号（含停用态账号）单独发送探针请求，行内回显毫秒延迟或错误码 | RPC `account.test({ accountPin })` | 主键 `quota.accountPin`；临时测试结果保存在本地 `testResults[accountPin]` |
| **遇 429 立即重试 / 5xx 不冷却** | 切换供应商级 `limitRestOff` 与 `restCapOff` 持久开关 | RPC `provider.setPoolAndPolicy({ providerId, limitRestOff, restCapOff })` | `snapshot.providers[].{limitRestOff, restCapOff}` |
| **账号 Switch、改名与添加供应商** | 启停账号、改备注名、粘贴 API Key 或引导回 Mac 完成浏览器 OAuth | RPC `account.update` / `provider.addApiKey` | `snapshot.quotas[]` 与 `snapshot.providerPresets[]` |

### 6.6 全端页面矢量参考示例图集（`docs/mockups/`）

**1. Mac 端侧边栏「移动端绑定」插件页（M1：中继在线状态、60s 倒计时二维码与已授权设备解绑）**

![Mac 端侧边栏移动端绑定页](./mockups/01-mac-sidebar-plugin.svg)

**2. Tab 1「控制台」（主/副模型槽位、`⚡ Fast` 加速胶囊、`+ 保存当前` Profile、活跃会话）与「模型切换抽屉」**

![移动端控制台与模型选择抽屉](./mockups/02-mobile-overview-and-picker.svg)

**3. Tab 2「实时路由」（实时请求瀑布流、429 故障转移链路、单笔请求上下文窗口四色构成抽屉）**

![移动端实时请求流与上下文窗口构成抽屉](./mockups/03-mobile-live-requests-and-context.svg)

**4. Tab 2「路由状态与规则编排」（冷却席位立即恢复、官方三模板新建、条件分流规则与成员固定绑号）**

![路由状态冷却恢复与条件分流规则编排](./mockups/04-mobile-routing-rules-and-templates.svg)

**5. Tab 3「额度用量」（一键签到、配额重置卡管理与选窗二次确认抽屉、近 7 天按日柱状图点击下钻）**

![额度配额重置卡与用量按日下钻](./mockups/05-mobile-quotas-resets-and-usage.svg)

**6. Tab 4「号池管理」（多账号池策略、单账号连通测速 `✓ 132ms`、遇 429 限流立即重试开关）与「Mac 休眠离线只读态」**

![号池管理测速限流策略与离线只读态](./mockups/06-mobile-accounts-test-and-offline.svg)

## 7. 非功能性架构专项设计（NFR Design）

1. **纵深安全与零明文边界**：TOFU 绑定 Mac `Ed25519` 签名防房间劫持；`AES-256-GCM` AAD 绑定完整路由头与递增 `seq` 防重放；OTP 连错 5 次作废；全链路白名单字段投影，严禁采集原始 API Key、OAuth Token 或对话 Prompt 正文（`contextWindow` 仅采集分段 Token 整数）。
2. **网关零阻塞与按需流控性能**：`hooks.ts` 同步 `return undefined`（`< 0.05ms`）；`usage.jsonl` 字节游标增量聚合单日桶；`recentSessions` 每 `15s` 轻量提取摘要；`trace.batch` 严格按需开启且 Relay 纯内存透传零磁盘写入。
3. **不可逆操作防误触与串行写队列**：消耗重置卡、删除路由组、删除 Profile、解绑设备四类操作强制二次确认；Mac 端 `executor.ts` 通过单进程 Async Mutex 串行执行 CLI / 同目录临时文件原子 `rename`。
4. **成本控制与防腐层降级**：`RelayRoomDO` 启用 WebSocket Hibernation 零闲置计费；`magpie-adapter.ts` 分模块独立 `try/catch` 降级隔离上游高频发版影响。

## 8. 交付与测试验证边界

详细自动化门禁、功能验收用例、页面视觉控件验收表与安全红线核验以 `docs/ACCEPTANCE.md` 为准。实机验收基于现有的**单台实体 Mac** + 模拟器闭环；多台 Mac 绑定与顶栏切换完整交付设计与代码，通过 Store 单测与 UI Mock 验证逻辑，免除多台实体 Mac 物理联调。
