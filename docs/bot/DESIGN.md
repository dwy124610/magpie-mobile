# Magpie-mobile Bot 管家系统与页面详细设计（DESIGN v1.1）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · Bot 管家扩展 |
| **关联文档** | `docs/bot/PRD.md`（v1.1）· `docs/bot/ACCEPTANCE.md`（v1.1）· `docs/DESIGN.md`（v1.8） |
| **技术栈选型** | TypeScript Monorepo（Bun Workspaces）· Zod Schema · React Native（Expo）· 端到端加密中继透传 |
| **更新日期** | 2026-12-03 |

## 1. 模块架构扩展与防死锁双轨拓扑

### 移动端多会话与 ReAct

- 升级后的移动端用 `bot.chat` 查询与变更会话，按需分页拉取消息。成功读取会话列表的通道订阅 `bot.chat.event`，重连后重新读取列表和当前会话。原有问答出现在「原有对话」，提醒在「管家提醒」中继续使用原卡。旧协议继续读取原有消息格式。
- 自由问答由桌面 Magpie 的 Bun 插件通过 Pi Agent Core 执行 ReAct 循环。模型流、工具权限和业务回执由宿主提供。`todo_write` 提供计划，`agent_spawn` 委派额度与用量分析、路由与性能诊断、账号与配置巡检，最多两个只读子任务并行。插件按任务隔离执行状态和回执。
- 随包 Skill 为「额度与成本」「账号体检与备选」「慢请求诊断」「配置恢复与复核」。模型经本机网关直连已配置席位。宿主以本轮指令和业务权限校验写入，每一步执行后读回。重置卡、删除路由组和删除 Profile 使用原有确认卡。重答只开放读工具。
- 运行时随 macOS 插件交付，包含 arm64 与 x64 的 Temurin 21。源代码联调可执行 `bun run test:harness` 用 Maven 构建 worker 并运行隔离样本。打包时可通过 `MAGPIE_PLUGIN_OUTPUT_DIR` 指定候选包目录。

扩展复用 `packages/relay` 的端到端加密转发通道。`BotMonitor` 和 `BotAdvisor` 独立运行巡检与快捷查询。新版自由问答由 Harness 执行，旧版问答请求继续由 `BotAgent` 处理。

### 1.1 Monorepo 新增文件与职责划分

| 路径 | 职责边界 |
| :--- | :--- |
| `packages/protocol/src/bot.ts` | 定义 `BotConfig`、五类标准化卡片 `BotCard`、`BotMessage` 及新增 RPC / Event 的 Zod Schema。 |
| `packages/plugin/src/bot/store.ts` | 持久化 `~/.config/magpie/mobile-bot-state.json`（权限 `0600`，`fsync + rename` 原子写）：保存 Bot 配置、去重水位表 `dedupeMap`（上限 200 条）、环形消息流 `messages`（上限 50 条）、最近测速样本及 5 分钟有效的待确认动作表 `pendingApprovals`。 |
| `packages/plugin/src/bot/monitor.ts` | 每 30 秒按账号与窗口巡检。在线复用桥接采样，手机离线时仍能被动读取。同一事件更新原卡，通知与广播由桥接投递。 |
| `packages/plugin/src/bot/advisor.ts` | 从本机快照与带时间的已测样本生成体检、额度、测速与配置卡。给出兼容模型的可用账号、判断依据与下一步。现场探针交给执行器。 |
| `packages/plugin/src/bot/tools.ts` | 将本轮短引用解析为真实目标，核对宿主能力，复用现有执行器。查询、普通修改、消耗重置卡和两类删除分别遵循第 4 节。 |
| `packages/plugin/src/bot/agent.ts` | 直连选定的供应商模型。固定席位时先解析网关原生席位标识。含切备在内共最多 3 轮工具调用，单次等待主模型最多 15 秒，已执行的写入只记一次。 |
| `packages/plugin/page/` | `P-M2` 增加管家页签，沿用现有本地页面访问校验。Mac 和手机共用配置、自检和消息服务。 |
| `apps/mobile/src/bot/` | `BotTopPill`、`BotAlertBanner`、`BotSheet`、`BotSettingsSheet` 和 `BotCards`。移动端任务同时在 `App.tsx` 挂载真实入口，在 `src/companion.ts` 接入对应会话。 |

交付顺序为共享契约 [#1](https://github.com/dwy124610/magpie-mobile/issues/1) 完成后，巡检 [#2](https://github.com/dwy124610/magpie-mobile/issues/2)、工具与推理 [#3](https://github.com/dwy124610/magpie-mobile/issues/3)、手机 [#4](https://github.com/dwy124610/magpie-mobile/issues/4) 可并行。插件桥接等待巡检与工具，双端联调等待手机与桥接。[插件桥接](https://github.com/dwy124610/magpie-mobile/issues/5) · [双端联调](https://github.com/dwy124610/magpie-mobile/issues/6)

## 2. 协议与数据契约扩展（`packages/protocol/src/bot.ts`）

在 `MagpieStateSnapshot` 增加可选 `botSummary`，只包含启用状态、未读数量及最新需立即处理的未读提醒摘要。历史、配置和模型目录在 `bot.getState` 中返回。插件仅对本连接已成功调用 `bot.getState` 的客户端发送新事件，避免老手机因严格的帧序号检查丢失后续业务更新。重新连接时按消息 ID 合并全量与增量。

```typescript
export interface BotConfig {
  enabled: boolean;
  primaryModel?: string;          // 格式 "providerId/modelId"，禁止选 "group/*" 或 "auto"
  primaryAccountPin?: string;     // 可选固定某健康席位 opaquePin，彻底绕开路由组
  fallbackModel?: string;         // 备用 "providerId/modelId"
  fallbackAccountPin?: string;
  macSystemNotify: boolean;       // Mac 本机系统通知开关
  rules: {
    cooldownAlert: boolean;       // 规则1：429/5xx 冷却提醒（默认 true）
    quotaLowAlert: boolean;       // 规则2：低额度/耗尽提醒（默认 true）
    quotaLowThreshold: number;    // 默认 90（90% 与 100% 两档水位）
    resetWasteAlert: boolean;     // 规则3：快重置余量防浪费提醒（默认 true）
    resetLeadMinutes: number;     // 默认 30（距重置不足 30 分钟）
    resetUnderusedMax: number;    // 默认 70（已用低于 70%）
    expiryAlert: boolean;         // 规则4：账号登录过期与重置卡临期提醒（默认 true）
    resetCardLeadHours: number;   // 默认 24（重置卡距过期不足 24 小时）
    checkinAlert: boolean;        // 规则5：每日漏签与签到失败提醒（默认 true）
    checkinRemindHour: number;    // 默认 13（北京时间 13:00 后未签提醒）
  };
}

export type BotQuickAction =
  | { id: string; kind: "rpc"; label: string; tone?: "primary" | "warning" | "danger" }
  | { id: string; kind: "prompt"; label: string; query: string }
  | { id: string; kind: "navigate"; label: string; to: "quotas"; accountPin: string };

export type BotCard =
  | {
      cardType: "alert";
      category: "cooldown" | "quota_low" | "reset_waste" | "account_expired" | "reset_card_expiring" | "checkin_missed";
      severity: "warning" | "danger" | "info";
      title: string;
      summary: string;
      status: "active" | "handled" | "recovered";
      metrics?: Array<{ label: string; value: string }>;
      actions: BotQuickAction[];
    }
  | {
      cardType: "insight";
      topic: "config" | "quota" | "usage" | "trace_diagnosis";
      title: string;
      sections: Array<{
        heading: string;
        rows: Array<{ label: string; value: string; subtext?: string; percent?: number; tone?: "success" | "warning" | "danger" }>;
      }>;
      actions?: BotQuickAction[];  // 例如定位到备用号的额度页
    }
  | {
      cardType: "speed_rank";
      title: string;
      testedAt?: string;  // 有真实样本时填写
      items: Array<{ accountPin: string; displayLabel: string; model: string } & (
        { ok: true; latencyMs: number; fastest?: boolean } | { ok: false; errorText: string }
      )>;
      actions: BotQuickAction[];
    }
  | {
      cardType: "advice";
      title: string;
      scoreSummary: string;
      items: Array<{
        id: string;
        category: "stop_loss" | "save_quota" | "speed_up";
        problem: string;
        suggestion: string;
        benefit: string;
        applyAction?: BotQuickAction;
      }>;
    }
  | {
      cardType: "mutation";
      status: "applied" | "pending_confirm" | "confirmed" | "cancelled" | "expired" | "failed";
      title: string;
      approvalId?: string;
      expiresAt?: string;
      diffs: Array<{ label: string; before: string; after: string }>;
      errorText?: string;
    };

export interface BotMessage {
  id: string;
  createdAt: string;
  role: "user" | "assistant" | "system_alert";
  text?: string;
  card?: BotCard;
  servedModel?: string;
  fallbackUsed?: boolean;
}
```

### 2.1 新增加密 RPC 指令与服务端推送事件

| 方向 | 方法名（`method`） | 请求参数 | 核心职责与返回 | 对应故事 |
| :--- | :--- | :--- | :--- | :--- |
| 手机 → Mac | `bot.getState` | `{}` | 返回配置、最近 50 条消息、已接入账号的直连模型目录与已读位置 | US-B01, B02 |
| 手机 → Mac | `bot.configure` | 配置的改动字段 | 校验后增量合并，支持独立修改一项规则 | US-B01 |
| 手机 → Mac | `bot.selfTest` | 主/备目标，可附候选模型和席位 | 对选定草稿自检，返回连通结果和真实延迟，已保存配置仍由保存动作更新 | US-B01 |
| 手机 → Mac | `bot.ask` | `{ text, preset?, messageId? }` | 四种快捷预设读快照，也支持沿用当前提醒提问。耗时操作先回消息 ID，再更新原卡 | US-B08～B14 |
| 手机 → Mac | `bot.runQuickAction` | `{ messageId, actionId, window? }` | 按宿主保存的稳定动作 ID 解析对象，可选窗口须匹配宿主给出的选项。普通写入回显结果，高风险动作生成确认卡 | US-B03～B07, B12 |
| 手机 → Mac | `bot.confirmAction` | `{ approvalId, decision: "confirm" \| "cancel" }` | 用户点「使用 1 张重置卡」等具体动作或取消。宿主核对 5 分钟有效期与当前状态，回执和持久化的终态一致 | US-B14 |
| 手机 → Mac | `bot.markRead` / `bot.clear` | `{ upToMessageId }` / `{}` | 前者按当前 Mac 推进到已展示位置。后者清理问答和关联的待确认动作，保留主动提醒、配置与去重记录 | US-B02 |
| **Mac → 手机** | `bot.event`（Event） | `{ kind: "message.appended" \| "message.updated" \| "config.updated", ... }` | 新主动提醒产生、问答回复完成或确认卡状态变更时实时加密推送至在线手机 | 全量故事 |

## 3. 防死锁巡检规则表与推理四重保险

### 3.1 五大主动提醒判定条件与去重指纹（`BotMonitor`）

| 规则类别 | 触发判定逻辑 | 边沿去重指纹（`dedupeKey`） | 卡片自带确定性快捷按钮 |
| :--- | :--- | :--- | :--- |
| **1. 冷却/限流**（US-B03） | 启用账号席位在 `seatHealth` 中出现 `state === "resting"` 且允许提醒。服务异常冷却需要有同一冷却周期内的终态 5xx 证据 | `rest:${restKey}:${restUntil ?? "indef"}` | `[立即解除冷却]`（若 `canUnrest`）、`[给替代建议]` |
| **2. 额度见底**（US-B04） | 启用账号的业务窗口达到预警值（默认 90%）或耗尽 | 账号、窗口、周期标识同一张卡，90% → 100% 只升级一次 | 有可用卡和执行能力时提供用卡入口，也可查看其他可用账号 |
| **3. 快重置余量**（US-B05） | 距重置大于 0 且不足 30 分钟，同时已用低于 70% | 账号、窗口、重置时间 | 查看该号额度。池支持 `pace-drain` 时可选择「将此号池切为临期优先」 |
| **4a. 登录过期**（US-B06） | 启用账号（`enabled === true`）出现 `signInStatus === "expired"` | `expired:${accountPin}`（重新变为 `ok` 或被停用后清除） | `[先停用该故障号]`（`account.update`），正文提示回 Mac 完成 OAuth 重登 |
| **4b. 重置卡临期**（US-B06） | `resets.nearestExpiresAt` 距当前不足 `24 小时` 且 `autoSpendExpiring === false` | `resetcard:${accountPin}:${nearestExpiresAt}` | `[开启临期自动用卡]`、`[立即使用重置卡]`（高危确认） |
| **5. 每日漏签**（US-B07） | 支持签到且当日未签，到设定北京时间或已知签到失败 | 每账号与北京日期去重，合并待签数量 | 宿主允许时提供「为所有支持的账号签到」 |

### 3.2 推理链路防死锁四重保险（`BotAgent`）

1. **直连指定目标**。模型取自宿主账号目录，格式为 `providerId/modelId`。如固定席位，执行前将 `opaquePin` 唯一解析为网关接受的原生席位标识，写入 `X-Magpie-Account`。
2. **业务轨迹归因**。推理、自检和 Bot 发起的测速携带来源标识。用宿主真正保留的来源或请求关联字段筛出业务请求。无法可靠区分时给出已知事实，保持归因未知。
3. **主备模型切换**。主模型 429、5xx、冷却或单次等待 15 秒超时时，有合格备用模型可切一次。15 秒是单次等待预算。已经执行的动作不因切备重放。
4. **快捷查询**。体检、额度、配置和最近测速取本机数据。用户明确要求现场测速才发探针，接收办理回执后仍可继续使用其他页面。

## 4. 大模型 Tool 映射表与三级安全门禁（`tools.ts`）

| 安全级别 | Tool 名称 | 底层复用接口 | 门禁行为与卡片输出 | 对应故事 |
| :--- | :--- | :--- | :--- | :--- |
| **L0 只读** | `get_overview_config` | `collector.collect()` | 直接返回脱敏 `agents / profiles / routingGroups / providers` | US-B08 |
| **L0 只读** | `get_quotas_and_usage` | `quota.refresh`（可选）+ `collect()` | 按需先刷指定供应商最新配额，返回窗口余量、重置时间与三周期 `usage` | US-B09 |
| **L0 只读** | `diagnose_recent_traces` | `collector.traces()` + `seatHealth` | 聚合最近 20 条业务请求的 `ttftMs`、`attempts` 跳转链与上下文填充率 | US-B11 |
| **L0 探针** | `run_speed_benchmark` | `account.test` | 逐个测试获准的启用账号。返回真实样本和时间，单号展示延迟，多号按可比成功项排序 | US-B10 |
| **L0 诊断** | `generate_health_advice` | `advisor.analyze()` | 扫描过期号、副槽未分流、临期余量、慢号与漏签，生成 `advice` 建议卡 | US-B12 |
| **L1 可逆写** | `update_pool_policy` | `provider.setPoolAndPolicy` | 记录修改前策略/权重/`429` 开关 → 串行写入 → 输出 `applied` 对比卡 | US-B13 |
| **L1 可逆写** | `toggle_account_or_unrest` | `account.update` / `seat.unrest` | 启停故障/过期账号或解除席位冷却 → 输出 `applied` 对比卡 | US-B06, B13 |
| **L1 可逆写** | `set_agent_slot_config` | `agent.setModel / setEffort / setServiceTier` | 切换主模型、子代理/轻量副槽、Effort 或 `⚡ Fast` → 输出 `applied` 对比卡 | US-B13 |
| **L1 可逆写** | `switch_profile_or_group_mode` | `profile.apply` / `group.create` / 单规则启停 | 切换 Profile、套用三套官方路由模板、改路由组主策略或启停单条已有规则 | US-B13 |
| **L1 福利写** | `run_daily_checkin_or_autoreset` | `account.checkin` / `quota.setAutoReset` | 执行一键签到或开关临期自动用重置卡 → 输出结果对比卡 | US-B06, B07 |
| **L2 高危拦截** | `request_spend_reset_card` | **挂起** `quota.spendReset` | **不直接执行**；生成 5 分钟有效 `approvalId`，输出 `pending_confirm` 确认卡 | US-B14 |
| **L2 高危拦截** | `request_delete_resource` | **挂起** `group.delete` / `profile.delete` | **不直接执行**；生成 `approvalId`，展示待删除名称与影响范围确认卡 | US-B14 |

## 5. 双端页面详细 UI 与控件映射

### 5.0 桌面聊天与双端共享附件

「移动端操控 → 管家配置 → 与管家聊」使用 Mac 上同一个 Bot 服务。桌面在绑定页会话内调用 `POST /api/bot/chat`，通过 `GET /api/bot/chat/events` 的游标读取变化。手机继续通过已配对的加密 RPC。两端可分页搜索会话标题、可见消息和附件名，命中后按消息 ID 打开历史窗口。

`bot.chat({kind: 'capabilities'})` 返回搜索和附件支持。旧版 `open` 响应沿用原格式，主动请求 `includeAttachments` 时才附带文件元数据。`bot.attachment` 提供分块上传和原件读回。附件每条最多 3 个，单个 10 MiB、合计 20 MiB。原件及校验索引留在 Mac 的私有目录，删除会话后回收，未提交的上传一小时后回收。模型只接收发送时选定的附件内容，附件问答仅能调用查询工具。

### 5.1 页面 `P-M2`：Mac 侧边栏插件页「Bot 管家」页签
在绑定页设置「设备绑定 ｜ Bot 管家」页签。管家首屏展示开关、主模型和最近需处理事项。模型可先试测再保存。备用模型、提醒阈值和巡检记录按需展开，规则开关即时保存。

### 5.2 页面 `P-H2` & `P-B1` & `P-B2`：移动端控件与数据源映射

| 页面区域 | 控件名称与 `testID` | 交互行为 | 触发 RPC / 本地状态 | 精确数据源映射 |
| :--- | :--- | :--- | :--- | :--- |
| **P-H2 顶栏右** | `bot-entry` | 四个业务 Tab 共用入口，仅有未读时显示数量，保留机器切换和连接状态 | 打开 `BotSheet` | `snapshot.botSummary` |
| **P-H2 顶栏下** | `bot-alert-banner` | 只展开一条需立即处理的提醒。点正文直达原卡，收起只作用于这条横条 | 打开指定消息 | `botSummary.latestUnreadAlert` |
| **P-B1 头部** | `bot-open-settings`、`bot-clear` | 顶部保留标题与设置，清空对话在更多操作里 | `BotSettingsSheet` / `bot.clear` | 当前 Mac |
| **P-B1 消息区** | `bot-stream` | 卡片优先给出账号、事实和一个具体动作。可追问或定位额度页，返回保留原卡位置。按实际展示位置标已读 | `bot.markRead`、`bot.runQuickAction`、`bot.confirmAction` | `botState.messages[]` |
| **P-B1 快捷栏** | 横向胶囊条（`bot-preset-health` / `quotas` / `speed` / `config`） | 单手点按秒发 `🩺 体检建议`、`💰 查全号额度`、`⚡ 测速排行`、`📋 查配置` | `bot.ask({ text, preset })` | 静态常量（在线即启用） |
| **P-B1 输入栏** | 输入框（`bot-input`）+ 发送按钮（`bot-send`） | 未绑定 `primaryModel` 时显示引导条；已绑定时提交自然语言问题 | `bot.ask({ text })` | `Boolean(botState.config.primaryModel)` |
| **P-B2 设置层** | 模型选择、`bot-self-test`、规则开关 | 复用 `ScreenModelPicker.tsx` 的选择控件。试测当前草稿并在行内反馈，点保存提交模型，提醒开关独立即时保存 | `bot.selfTest` / `bot.configure` | `bot.getState` 返回的配置与宿主模型目录 |

静态图用于对照布局。横条触发、文案、按钮主次和阅读位置按上表与双端验收执行。

## 6. 视觉原型参考图集（`docs/bot/mockups/`）

1. **Mac 侧边栏插件「Bot 管家」页签（`P-M2`）**

![Mac 侧边栏插件 Bot 管家页签](./mockups/07-mac-sidebar-bot.svg)

2. **手机端顶栏提醒横条（`P-H2`）与一体流（`P-B1` · 主动提醒卡 ① & 测速排行卡 ③）**

![手机端顶栏横条与一体流卡片](./mockups/08-mobile-bot-alerts-and-speed.svg)

3. **手机端五类卡片全览（透视卡 ②、智能体检建议卡 ④、变更对比与高危确认卡 ⑤）**

![手机端透视建议与高危确认卡片](./mockups/09-mobile-bot-cards-and-confirm.svg)
