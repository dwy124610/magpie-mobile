#!/usr/bin/env bash
set -euo pipefail

REPO="${GITHUB_REPO:-dwy124610/magpie-mobile}"

if ! command -v gh >/dev/null 2>&1; then
  echo "未找到 gh CLI，请先安装并执行 gh auth login" >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "gh 尚未登录 GitHub，请先执行: gh auth login" >&2
  exit 1
fi

ensure_label() {
  local name="$1"
  local color="$2"
  local desc="$3"
  if ! gh label list --repo "$REPO" --limit 200 --json name --jq '.[].name' | grep -Fxq "$name"; then
    gh label create "$name" --repo "$REPO" --color "$color" --description "$desc" >/dev/null
  fi
}

create_issue_if_missing() {
  local title="$1"
  local labels="$2"
  local body="$3"
  local existing
  existing="$(gh issue list --repo "$REPO" --state all --limit 200 --json title,number --jq ".[] | select(.title == \"$title\") | .number" | head -n 1 || true)"
  if [[ -n "$existing" ]]; then
    echo "跳过已存在 Issue #$existing: $title"
    return 0
  fi
  gh issue create --repo "$REPO" --title "$title" --label "$labels" --body "$body"
}

ensure_label "bot" "2159E5" "Bot 管家功能扩展"
ensure_label "parallel-ready" "077B59" "支持多 Agent Worktree 并行开发"
ensure_label "wave-0" "64748B" "前置共享契约（阻塞后续 Wave）"
ensure_label "wave-1" "0EA5E9" "Wave 1 并行任务（文件零冲突）"
ensure_label "wave-2" "F59E0B" "Wave 2 集成与验收"

create_issue_if_missing \
  "[Bot][Wave-0] 协议层与共享契约扩展 (packages/protocol)" \
  "bot,wave-0" \
  "$(cat <<'EOF'
## 背景与目标
为 Bot 管家提供全端共享的 TypeScript 类型、Zod 校验与双向 RPC/Event 契约，作为后续并行开发的前置基线。

## 参考文档
- \`docs/bot/PRD.md\`（US-B01, US-B02）
- \`docs/bot/DESIGN.md\`（第 2 节）
- \`docs/bot/ACCEPTANCE.md\`（\`protocol/src/bot.test.ts\`）

## 改动范围（独占文件边界）
- 新增 \`packages/protocol/src/bot.ts\`：\`BotConfig\`、\`BotQuickAction\`、5 类 \`BotCard\`、\`BotMessage\` 及 Zod Schema（拒绝 \`group/*\` 与 \`auto\`）
- 修改 \`packages/protocol/src/state.ts\`：在 \`snapshotSchema\` 增补轻量 \`botSummary\`
- 修改 \`packages/protocol/src/rpc.ts\`：增补 \`bot.getState\` / \`bot.configure\` / \`bot.selfTest\` / \`bot.ask\` / \`bot.runQuickAction\` / \`bot.confirmAction\` / \`bot.markRead\` / \`bot.clear\` 与 \`bot.event\`
- 新增 \`packages/protocol/src/bot.test.ts\`

## 验收标准
- \`bun run typecheck\` 与 \`bun test packages/protocol\` 全绿
- 50 条环形消息体积与非法模型格式校验通过
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-1] 插件后台存储、零模型巡检引擎与确定性诊断" \
  "bot,wave-1,parallel-ready" \
  "$(cat <<'EOF'
## 前置依赖
依赖 Wave-0（\`packages/protocol\`）合入 \`main\`。

## 参考文档
- \`docs/bot/PRD.md\`（US-B03 ~ US-B07, US-B12）
- \`docs/bot/DESIGN.md\`（第 1.1、3.1 节）
- \`docs/bot/ACCEPTANCE.md\`（\`monitor.test.ts\`, \`advisor.test.ts\`, DR-B01）

## 改动范围（独占文件边界，与 #Wave-1 其他任务零冲突）
- \`packages/plugin/src/bot/store.ts\`：\`0600\` 权限原子持久化 \`mobile-bot-state.json\`（配置、200 条去重水位表、50 条环形消息、5 分钟有效期 \`pendingApprovals\`）
- \`packages/plugin/src/bot/monitor.ts\`：五大零模型巡检规则（冷却、90%/100% 低额度、30m/70% 快重置余量、登录过期与 24h 重置卡临期、过午漏签）+ 边沿防抖 + Mac 桌面系统通知
- \`packages/plugin/src/bot/advisor.ts\`：4 大高频快捷胶囊（体检建议、全号额度、测速排行、配置透视）确定性生成
- \`packages/plugin/src/bot/{store,monitor,advisor}.test.ts\`

## 验收标准
- Mock 大模型全挂死（HTTP 429）时，巡检器与 \`advisor\` 100% 正常工作
- \`bun test packages/plugin/src/bot/monitor.test.ts packages/plugin/src/bot/advisor.test.ts\` 全绿
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-1] 安全工具门禁与防死锁推理代理 (tools + agent)" \
  "bot,wave-1,parallel-ready" \
  "$(cat <<'EOF'
## 前置依赖
依赖 Wave-0（\`packages/protocol\`）合入 \`main\`。

## 参考文档
- \`docs/bot/PRD.md\`（US-B08 ~ US-B14）
- \`docs/bot/DESIGN.md\`（第 3.2、4 节）
- \`docs/bot/ACCEPTANCE.md\`（\`tools.test.ts\`, \`agent.test.ts\`, DR-B02 ~ DR-B04）

## 改动范围（独占文件边界，与 #Wave-1 其他任务零冲突）
- \`packages/plugin/src/bot/tools.ts\`：\`acc_1 / grp_1\` 单轮短引用映射、L0 只读/探针/诊断、L1 对比写、L2 高危操作挂起（\`quota.spendReset\` / \`group.delete\` / \`profile.delete\`）、\`allowedProvider\` 硬拦截
- \`packages/plugin/src/bot/agent.ts\`：直连本机网关 \`/v1/chat/completions\`（携带 \`X-Magpie-Account\` 与 \`User-Agent: Magpie-Mobile-Bot\`）、最多 3 轮 Tool Calling、15s 超时自动切 \`fallbackModel\`
- \`packages/plugin/src/bot/{tools,agent}.test.ts\`

## 验收标准
- \`diagnose_recent_traces\` 自动剔除 \`Magpie-Mobile-Bot\` 自身流量
- \`bun test packages/plugin/src/bot/tools.test.ts packages/plugin/src/bot/agent.test.ts\` 全绿
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-1] 移动端顶栏入口、一体流、五类卡片与设置抽屉" \
  "bot,wave-1,parallel-ready" \
  "$(cat <<'EOF'
## 前置依赖
依赖 Wave-0（\`packages/protocol\`）合入 \`main\`（UI 开发期可先配合本地 Mock 数据调试）。

## 参考文档
- \`docs/bot/PRD.md\`（P-H2, P-B1, P-B2）
- \`docs/bot/DESIGN.md\`（第 5.2、6 节）
- \`docs/bot/mockups/08-mobile-bot-alerts-and-speed.svg\`
- \`docs/bot/mockups/09-mobile-bot-cards-and-confirm.svg\`
- \`docs/bot/ACCEPTANCE.md\`（UI-B01 ~ UI-B06）

## 改动范围（独占文件边界，与 #Wave-1 其他任务零冲突）
- \`apps/mobile/src/bot/BotTopPill.tsx\` & \`BotAlertBanner.tsx\`（P-H2 顶栏角标与提醒横条）
- \`apps/mobile/src/bot/BotSheet.tsx\`（P-B1 提醒与对话一体流、4 个高频快捷胶囊、输入框）
- \`apps/mobile/src/bot/BotSettingsSheet.tsx\`（P-B2 供应商主备模型选择、连通自检与 5 类阈值开关）
- \`apps/mobile/src/bot/BotCards.tsx\`（5 类标准卡片组件：alert / insight / speed_rank / advice / mutation）

## 验收标准
- 浅色/深色主题严格对齐 \`apps/mobile/src/ui.tsx\` 语义色，触控热区 >= 44pt
- 375pt 小屏顶栏不挤压，高危确认卡具备琥珀警示框与 \`取消 / 确认执行\` 双按钮
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-2] 插件桥接集成与 Mac 侧边栏「Bot 管家」页签" \
  "bot,wave-2" \
  "$(cat <<'EOF'
## 前置依赖
依赖 Wave-1（后台巡检诊断 + 安全工具与推理代理）合入 \`main\`。

## 参考文档
- \`docs/bot/DESIGN.md\`（第 1.1、5.1 节）
- \`docs/bot/mockups/07-mac-sidebar-bot.svg\`
- \`docs/bot/ACCEPTANCE.md\`（TC-B01, UI-B07）

## 改动范围
- \`packages/plugin/src/bridge.ts\` & \`index.ts\`：接入 \`BotMonitor\` / \`BotAdvisor\` / \`BotAgent\`，分发 \`bot.*\` RPC 并广播 \`bot.event\`
- \`packages/plugin/src/page.ts\` & \`packages/plugin/page/{page.html,page.js,page.css}\`：新增 \`设备绑定 | Bot 管家\` 分段页签、\`/api/bot/{state,config,self-test}\` 接口与最近巡检时间线

## 验收标准
- 原有配对二维码生成与设备解绑功能零回归
- Mac 侧边栏切换页签流畅且配置在 1 秒内同步至在线手机
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-2] 双端集成联调、Command Code Plan 实测与防死锁验收" \
  "bot,wave-2" \
  "$(cat <<'EOF'
## 前置依赖
依赖 Wave-1 移动端组件与 Wave-2 插件桥接全部合入 \`main\`。

## 参考文档
- \`docs/bot/ACCEPTANCE.md\`（NFR-B01 ~ NFR-B04, TC-B01 ~ TC-B10, DR-B01 ~ DR-B04, UI-B01 ~ UI-B07）

## 改动范围
- \`apps/mobile/App.tsx\` 顶栏挂载 \`BotTopPill\`、\`BotAlertBanner\` 与 \`BotSheet\`，在 \`companion.ts\` 接入 \`bot.event\`
- 跑通 \`bun run typecheck\`、\`bun test\` 与 \`git diff --check\`
- 隔离 \`HOME\` 沙盒 + 双端模拟器（Xcode iOS Simulator & Android Emulator，使用 \`orca emulator\` 无 \`--focus\`）跑通 \`TC-B01 ~ TC-B10\` 与 \`DR-B01 ~ DR-B04\`
- 真实白名单宿主仅针对唯一 \`Command Code Plan\` 验证绑定、自检、问答与策略切换并完整还原

## 验收标准
- 全量单测与双端模拟器核查通过，真实环境其他供应商零改动
EOF
)"

echo "Bot 管家 Issues 同步完成。"
