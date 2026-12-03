# Magpie-mobile Bot 管家系统与页面详细设计（DESIGN v1.0）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · Bot 管家扩展 |
| **关联文档** | `docs/bot/PRD.md`（v1.0）· `docs/bot/ACCEPTANCE.md`（v1.0）· `docs/DESIGN.md`（v1.8） |
| **技术栈选型** | TypeScript Monorepo（Bun Workspaces）· Zod Schema · React Native（Expo）· 端到端加密中继透传 |
| **更新日期** | 2026-12-03 |

## 1. 模块架构扩展与防死锁双轨拓扑

本扩展完全复用 `packages/relay` 的在线端到端加密转发通道（**零修改 `packages/relay`**），在 `packages/protocol`、`packages/plugin` 与 `apps/mobile` 三端增量扩展。插件内部采用**确定性巡检轨（`BotMonitor` + `BotAdvisor`）**与**大模型工具推理轨（`BotAgent`）**物理隔离的双轨设计，彻底杜绝“限流时 Bot 自身失联”或“路由改坏导致 Bot 无法救火”。

### 1.1 Monorepo 新增文件与职责划分

| 路径 | 职责边界 |
| :--- | :--- |
| `packages/protocol/src/bot.ts` | 定义 `BotConfig`、五类标准化卡片 `BotCard`、`BotMessage` 及新增 RPC / Event 的 Zod Schema。 |
| `packages/plugin/src/bot/store.ts` | 持久化 `~/.config/magpie/mobile-bot-state.json`（权限 `0600`，`fsync + rename` 原子写）：保存 Bot 配置、去重水位表 `dedupeMap`（上限 200 条）、环形消息流 `messages`（上限 50 条）及待确认动作表 `pendingApprovals`。 |
| `packages/plugin/src/bot/monitor.ts` | **独立后台巡检器**：无论手机是否在线，每 `30s` 执行一次纯本地被动读取（手机在线时复用 `MobileBridge.refresh()` 快照免重复采集），按五大规则边沿去重后写入提醒卡、触发 Mac 系统通知并向在线手机广播 `bot.event`。 |
| `packages/plugin/src/bot/advisor.ts` | **确定性快捷诊断器**：处理四大底部快捷胶囊（体检给建议、查全号额度、测速排行、查当前配置）及卡片上的确定性快捷按钮，毫秒级直出结构化卡片，零模型依赖。 |
| `packages/plugin/src/bot/tools.ts` | **安全工具层与短别名映射**：将脱敏快照中的长哈希 `opaquePin` 在单轮会话内映射为短编号（如 `acc_1`、`grp_1`）防模型抄写出错；实行 **L0 只读 / L1 单步对比 / L2 高危挂起确认** 三级门禁。 |
| `packages/plugin/src/bot/agent.ts` | **防自锁推理循环**：携带 `X-Magpie-Account` 与专属 `User-Agent: Magpie-Mobile-Bot` 直连本机网关 `/v1/chat/completions`（最多 3 轮 Tool Calling，单轮 `15s` 超时，遇 `429 / 5xx` 自动切 `fallbackModel`）。 |
| `packages/plugin/page/` | 扩展 `page.html / page.js` 顶部切换页签 `P-M2`，本地 `page.ts` 新增 `/api/bot/state`、`/api/bot/config`、`/api/bot/self-test`。 |
| `apps/mobile/src/bot/` | 新增 `BotTopPill.tsx` & `BotAlertBanner.tsx`（`P-H2`）、`BotSheet.tsx`（`P-B1` 一体流）、`BotSettingsSheet.tsx`（`P-B2`）与 `BotCards.tsx`（五类卡片渲染器）。 |

## 2. 协议与数据契约扩展（`packages/protocol/src/bot.ts`）

在 `MagpieStateSnapshot` 中仅挂载轻量摘要 `botSummary: { enabled: boolean; unreadCount: number; primaryModel?: string; latestUnreadAlert?: { id: string; title: string; severity: 'warning' | 'danger' | 'info' } }`，保障高频 `state.sync` 极小体积；完整消息流通过打开面板时的 `bot.getState` 与增量事件 `bot.event` 同步。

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
  | { kind: "rpc"; label: string; tone?: "primary" | "warning" | "danger"; method: string; params: Record<string, unknown>; highRisk?: boolean }
  | { kind: "prompt"; label: string; query: string };

export type BotCard =
  | {
      cardType: "alert";
      category: "cooldown" | "quota_low" | "reset_waste" | "account_expired" | "reset_card_expiring" | "checkin_missed";
      severity: "warning" | "danger" | "info";
      title: string;
      summary: string;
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
    }
  | {
      cardType: "speed_rank";
      title: string;
      testedAt: string;
      items: Array<{ accountPin: string; displayLabel: string; model: string; ok: boolean; latencyMs: number; fastest?: boolean; errorText?: string }>;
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
      status: "applied" | "pending_confirm" | "confirmed" | "cancelled" | "failed";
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
| **手机 → Mac** | `bot.getState` | `{}` | 拉取完整 `BotConfig`、最近 50 条 `BotMessage[]` 及可选供应商模型列表 | US-B01, B02 |
| **手机 → Mac** | `bot.configure` | `Partial<BotConfig>` | 原子更新 Bot 供应商模型、备用模型或五类巡检规则阈值，双端同步 | US-B01 |
| **手机 → Mac** | `bot.selfTest` | `{ target: "primary" \| "fallback" }` | 对当前选定的主/备推理模型发送探针请求，返回 `{ ok, latencyMs, errorText }` | US-B01 |
| **手机 → Mac** | `bot.ask` | `{ text, preset?: "healthcheck" \| "quotas" \| "speed" \| "config" }` | 提交快捷预设（走 `advisor` 确定性引擎）或自然语言问题（走 `BotAgent` 推理） | US-B08~B14 |
| **手机 → Mac** | `bot.runQuickAction` | `{ messageId, actionIndex }` | 执行提醒卡/建议卡上的确定性动作（高危动作自动转为生成确认卡） | US-B03~B07, B12 |
| **手机 → Mac** | `bot.confirmAction` | `{ approvalId, decision: "confirm" \| "cancel" }` | 用户点击确认卡上的“确认执行”或“取消”，校验 5 分钟有效期后落盘 | US-B14 |
| **手机 → Mac** | `bot.markRead` / `clear` | `{ upToMessageId? }` | 清零未读提醒计数并隐藏横条 / 清空历史对话气泡 | US-B02 |
| **Mac → 手机** | `bot.event`（Event） | `{ kind: "message.appended" \| "message.updated" \| "config.updated", ... }` | 新主动提醒产生、问答回复完成或确认卡状态变更时实时加密推送至在线手机 | 全量故事 |

## 3. 防死锁巡检规则表与推理四重保险

### 3.1 五大主动提醒判定条件与去重指纹（`BotMonitor`）

| 规则类别 | 触发判定逻辑 | 边沿去重指纹（`dedupeKey`） | 卡片自带确定性快捷按钮 |
| :--- | :--- | :--- | :--- |
| **1. 冷却/限流**（US-B03） | 启用账号席位在 `seatHealth` 中出现 `state === "resting"` | `rest:${restKey}:${restUntil ?? "indef"}` | `[立即解除冷却]`（若 `canUnrest`）、`[给替代建议]` |
| **2. 额度见底**（US-B04） | 启用账号任一非附加窗口 `usedPercent` 达 `90%`（预警档）或 `100%`（耗尽档） | `quota:${accountPin}:${windowName}:${resetsAt}:${90\|100}` | 若 `resets.count > 0` 附带 `[使用重置卡]`（高危确认），否则 `[切省额度建议]` |
| **3. 快重置余量**（US-B05） | 启用账号窗口距 `resetsAt` 大于 0 且不足 `30 分钟`，同时 `usedPercent` 低于 `70%` | `waste:${accountPin}:${windowName}:${resetsAt}` | `[切为 pace-drain 排空]`、`[把子代理切至该号]` |
| **4a. 登录过期**（US-B06） | 启用账号（`enabled === true`）出现 `signInStatus === "expired"` | `expired:${accountPin}`（重新变为 `ok` 或被停用后清除） | `[先停用该故障号]`（`account.update`），正文提示回 Mac 完成 OAuth 重登 |
| **4b. 重置卡临期**（US-B06） | `resets.nearestExpiresAt` 距当前不足 `24 小时` 且 `autoSpendExpiring === false` | `resetcard:${accountPin}:${nearestExpiresAt}` | `[开启临期自动用卡]`、`[立即使用重置卡]`（高危确认） |
| **5. 每日漏签**（US-B07） | `checkin.enabled === true` 且 `checkedInToday === false`（过设定整点或 `lastMessage === "上次签到失败"`） | `checkin:${accountPin}:${beijingDate}` | `[一键全部签到]`（`account.checkin`） |

### 3.2 推理链路防死锁四重保险（`BotAgent`）

1. **席位直连跳过业务路由组**：`BotConfig.primaryModel` 校验器强制要求格式为真实供应商模型 `providerId/modelId`（拒绝 `group/*` 与 `auto`）；发往本机网关 `/v1/chat/completions` 时若指定了 `primaryAccountPin`，自动附加 `X-Magpie-Account: <pin>` 直达该账号。
2. **自身流量染色隔离**：Bot 发起的所有推理与自检请求统一携带 `User-Agent: Magpie-Mobile-Bot`；`collectTraces` 与慢请求归因工具自动剔除该 `User-Agent` 的记录，防止循环归因。
3. **主备模型自动切换**：主模型单轮请求设 `15s` 硬超时；若捕获 HTTP `429 / 5xx`、网络超时或该席位正在 `resting`，立即切换 `fallbackModel` 重试一次，并在 `BotMessage` 上标记 `fallbackUsed: true`。
4. **快捷预设免模型直出**：点击底部 4 个高频胶囊及卡片上的 `kind: "rpc"` 按钮时，直接由 `advisor.ts` 或 `executor.ts` 在本机完成，零 Token 开销。

## 4. 大模型 Tool 映射表与三级安全门禁（`tools.ts`）

| 安全级别 | Tool 名称 | 底层复用接口 | 门禁行为与卡片输出 | 对应故事 |
| :--- | :--- | :--- | :--- | :--- |
| **L0 只读** | `get_overview_config` | `collector.collect()` | 直接返回脱敏 `agents / profiles / routingGroups / providers` | US-B08 |
| **L0 只读** | `get_quotas_and_usage` | `quota.refresh`（可选）+ `collect()` | 按需先刷指定供应商最新配额，返回窗口余量、重置时间与三周期 `usage` | US-B09 |
| **L0 只读** | `diagnose_recent_traces` | `collector.traces()` + `seatHealth` | 聚合最近 20 条业务请求的 `ttftMs`、`attempts` 跳转链与上下文填充率 | US-B11 |
| **L0 探针** | `run_speed_benchmark` | `executeAccountTest`（串行/限并发 2） | 对目标供应商启用账号逐一发 `max_tokens: 1` 探针，生成 `speed_rank` 卡 | US-B10 |
| **L0 诊断** | `generate_health_advice` | `advisor.analyze()` | 扫描过期号、副槽未分流、临期余量、慢号与漏签，生成 `advice` 建议卡 | US-B12 |
| **L1 可逆写** | `update_pool_policy` | `provider.setPoolAndPolicy` | 记录修改前策略/权重/`429` 开关 → 串行写入 → 输出 `applied` 对比卡 | US-B13 |
| **L1 可逆写** | `toggle_account_or_unrest` | `account.update` / `seat.unrest` | 启停故障/过期账号或解除席位冷却 → 输出 `applied` 对比卡 | US-B06, B13 |
| **L1 可逆写** | `set_agent_slot_config` | `agent.setModel / setEffort / setServiceTier` | 切换主模型、子代理/轻量副槽、Effort 或 `⚡ Fast` → 输出 `applied` 对比卡 | US-B13 |
| **L1 可逆写** | `switch_profile_or_group_mode` | `profile.apply` / `group.create` / 单规则启停 | 切换 Profile、套用三套官方路由模板、改路由组主策略或启停单条已有规则 | US-B13 |
| **L1 福利写** | `run_daily_checkin_or_autoreset` | `account.checkin` / `quota.setAutoReset` | 执行一键签到或开关临期自动用重置卡 → 输出结果对比卡 | US-B06, B07 |
| **L2 高危拦截** | `request_spend_reset_card` | **挂起** `quota.spendReset` | **不直接执行**；生成 5 分钟有效 `approvalId`，输出 `pending_confirm` 确认卡 | US-B14 |
| **L2 高危拦截** | `request_delete_resource` | **挂起** `group.delete` / `profile.delete` | **不直接执行**；生成 `approvalId`，展示待删除名称与影响范围确认卡 | US-B14 |

## 5. 双端页面详细 UI 与控件映射

### 5.1 页面 `P-M2`：Mac 侧边栏插件页「Bot 管家」页签
在 `packages/plugin/page/page.html` 标题下方新增分段切换栏 `设备绑定 ｜ Bot 管家`，切换至 `Bot 管家` 时展示三张紧凑卡片：引擎与供应商绑定卡（总开关、主/备模型下拉、连通自检与保存）、五大主动巡检规则开关卡、本机最近巡检日志卡。

### 5.2 页面 `P-H2` & `P-B1` & `P-B2`：移动端控件与数据源映射

| 页面区域 | 控件名称与 `testID` | 交互行为 | 触发 RPC / 本地状态 | 精确数据源映射 |
| :--- | :--- | :--- | :--- | :--- |
| **P-H2 顶栏右** | `Bot 管家` 胶囊（`bot-entry`） | 圆点指示开启状态；未读数大于 0 时渲染红底数字徽标；点击打开 `P-B1` 并调 `bot.markRead` | 打开 `BotSheet` + `bot.markRead` | `snapshot.botSummary.{enabled, unreadCount}` |
| **P-H2 顶栏下** | 主动提醒横条（`bot-alert-banner`） | 存在未读提醒时在顶栏下浮现单行色块条，点正文进 `P-B1`，点 `×` 收起横条 | 打开 `BotSheet` | `snapshot.botSummary.latestUnreadAlert` |
| **P-B1 头部** | 标题栏 + `设置`（`bot-open-settings`）+ `清空`（`bot-clear`） | 副标题展示当前驱动模型名；点设置滑出 `P-B2` | 打开 `BotSettingsSheet` / `bot.clear` | `botState.config.primaryModel` |
| **P-B1 消息区** | 融合时间流 `ScrollView`（`bot-stream`） | 按时间正序渲染用户提问气泡、文本回复与 **5 类标准卡片** | 卡片内按钮调 `bot.runQuickAction` 或 `bot.confirmAction` | `botState.messages[]` |
| **P-B1 快捷栏** | 横向胶囊条（`bot-preset-health` / `quotas` / `speed` / `config`） | 单手点按秒发 `🩺 体检建议`、`💰 查全号额度`、`⚡ 测速排行`、`📋 查配置` | `bot.ask({ text, preset })` | 静态常量（在线即启用） |
| **P-B1 输入栏** | 输入框（`bot-input`）+ 发送按钮（`bot-send`） | 未绑定 `primaryModel` 时显示引导条；已绑定时提交自然语言问题 | `bot.ask({ text })` | `Boolean(botState.config.primaryModel)` |
| **P-B2 设置层** | 主/备模型选择、自检（`bot-self-test`）与 5 类开关 | 复用 `ModelPicker` 选本机供应商模型，点“连通自检”回显延迟，拨动开关实时调用 `bot.configure` | `bot.configure` / `bot.selfTest` | `botState.config` 与 `snapshot.quotas[].models` |

## 6. 视觉原型参考图集（`docs/bot/mockups/`）

1. **Mac 侧边栏插件「Bot 管家」页签（`P-M2`）**

![Mac 侧边栏插件 Bot 管家页签](./mockups/07-mac-sidebar-bot.svg)

2. **手机端顶栏提醒横条（`P-H2`）与一体流（`P-B1` · 主动提醒卡 ① & 测速排行卡 ③）**

![手机端顶栏横条与一体流卡片](./mockups/08-mobile-bot-alerts-and-speed.svg)

3. **手机端五类卡片全览（透视卡 ②、智能体检建议卡 ④、变更对比与高危确认卡 ⑤）**

![手机端透视建议与高危确认卡片](./mockups/09-mobile-bot-cards-and-confirm.svg)
