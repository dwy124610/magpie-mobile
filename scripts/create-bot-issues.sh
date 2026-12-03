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
让手机和 Mac 对同一件事给出同一个结果。先定下账号、卡片和操作回执的契约，再由 #2、#3、#4 并行开发。

### 共享契约

- 在 `packages/protocol/src/{bot,state,rpc,index}.ts` 定义并导出 `BotConfig`、`BotQuickAction`、`BotMessage`、提醒 / 透视 / 测速 / 建议 / 变更五类卡片的类型和 Zod 校验。账号操作携带稳定的目标引用，卡内动作有稳定 ID，列表重排后仍指向原账号、原窗口、原动作。
- `state.sync` 只带可选 `botSummary`，供顶栏显示未读数和一条值得立即处理的提醒。`bot.getState` 返回配置、可选的直连模型和最近 50 条消息。配置限定 `providerId/modelId`，拒绝 `group/*`、`auto`、`same`，固定席位可选。`bot.configure` 只合并改动字段。`bot.selfTest` 可试测尚未保存的候选模型与席位。
- 补齐 8 个方法的请求和 `rpc.ts` 的严格返回值校验。`bot.ask` 可引用当前提醒。`bot.runQuickAction` 传消息 ID 和动作 ID。有多个可用重置窗口时，宿主给出可选项。耗时问答或实测先回消息 ID，再由 `bot.event` 更新同一张卡。`bot.confirmAction` 的结果可区分已执行、取消、到期和失败。
- `bot.markRead` 只推进到当前 Mac 实际已展示的消息，同一台 Mac 共用已读进度。`bot.clear` 清理该 Mac 的问答和关联的待确认动作，保留主动提醒、配置与去重记录。
- 老版手机遇到未知事件会停在原通道序号。插件只向本次连接已成功调用 `bot.getState` 的手机推送 `bot.event`。打开面板和断线重连时按消息 ID 合并全量与增量。#2 提供状态存取、快照诊断，#3 提供动作执行、探针与推理，#5 接线。Wave 0 同时约定这两侧需要注入的最小接口，方便独立测试。

### 验收

- [ ] `bun run typecheck`、`bun test packages/protocol` 通过。覆盖五类卡片、8 个方法的参数和返回值、非法模型格式及旧快照。固定席位与供应商是否匹配由 #3 按宿主目录校验，第 51 条消息的淘汰由 #2 验证。
- [ ] 带 50 条边界样本的完整回复经序列化、加密后仍在 `MAX_ENVELOPE_BYTES` 内。用旧版协议解码器回放未打开管家时应收到的连续帧，原有状态与路由事件均能解析。真实桥接的发帧顺序由 #5 验证。

对应 US-B01、B02、B14。[协议设计](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/DESIGN.md) · [验收矩阵](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/ACCEPTANCE.md)
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-1] 插件后台存储、零模型巡检引擎与确定性诊断" \
  "bot,wave-1,parallel-ready" \
  "$(cat <<'EOF'
依赖 #1，与 #3、#4 并行。用户打开管家应能直接判断「谁还能接活」「哪个窗口快重置」「哪件事值得现在处理」。这些答案来自本机数据，未选对话模型也能获得。

### 账号巡检与快捷查询

- `packages/plugin/src/bot/monitor.ts` 在手机离线时也每 30 秒被动巡检，手机在线时复用同一轮快照。覆盖启用账号的席位冷却、额度已用 90% / 100%、距重置不足 30 分钟且已用低于 70%、登录过期 / 重置卡 24 小时内到期、北京时间过设定整点（默认 13 点）漏签或签到失败。使用已知的业务窗口，缺失的百分比、到期时间和签到状态保持未知。
- 同一账号、同一窗口、同一周期复用一张提醒卡。额度从预警升到耗尽时升级一次，恢复后原卡标记已恢复，新周期独立判断。需要立即处理的变化可触发一条横条和已开启的 Mac 通知。临期余量等优化机会留在消息流。多账号漏签合并显示数量，按钮「为所有支持的账号签到」与宿主的批量范围一致。
- `advisor.ts` 产出体检、额度、测速、配置四种快捷结果。体检优先列影响可用性的事项。回答「还有哪个号能用」时，在目标供应商与模型的可用席位中对照启停、登录、冷却、已知窗口余量和重置时间，给出候选、依据和一个可办动作。账号窗口和整机账单分开展示，未完整计价时沿用额度页的「未计价」。
- 「测速排行」先给出本机保存的最近结果与测量时间。首次进入显示「开始测速」，已有结果可「重新测速」。明确要求现场测速时直接交给 #3。单号显示本次延迟，多号仅在可比对象中排序。失败项单列。#2 保存样本并渲染结果，#3 执行真实探针，#5 接入通知与更新广播。
- `store.ts` 按现有原子写入方式和 `0600` 权限保存配置、50 条消息、最多 200 条去重记录、最近测速样本及 5 分钟有效的待确认动作。主机重启后，同一事件不会重新轰炸用户。清空对话不会重置提醒规则或去重记录。

### 验收

- [ ] 三个同模型账号中，A 已用 92%，B 可用且有余量，C 余量更多但仍在冷却。点「体检建议」能找到 B，C 有恢复时间时显示该时间。只查询时没有写操作。条件变化后旧卡能显示最新处置状态。
- [ ] 单测覆盖五类规则的阈值、升级、恢复、过午漏签及重启去重，覆盖第 51 条消息淘汰。推理服务全返回 429 时仍能查额度、配置、体检和历史测速。50ms 宿主预算只计已有快照的纯计算，现场探针另测。
- [ ] `bun test packages/plugin/src/bot/store.test.ts packages/plugin/src/bot/monitor.test.ts packages/plugin/src/bot/advisor.test.ts` 通过。

对应 US-B03～B10、B12 和 DR-B01。[业务故事](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/PRD.md) · [巡检与验收](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/ACCEPTANCE.md)
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-1] 安全工具门禁与防死锁推理代理 (tools + agent)" \
  "bot,wave-1,parallel-ready" \
  "$(cat <<'EOF'
依赖 #1，与 #2、#4 并行。用户可以接着一张提醒问「还有哪个号能用」，也可以直接说「把工作号停用」。管家应能区分查询、建议和已明确要求执行的动作。

### 问答与执行

- `packages/plugin/src/bot/tools.ts` 复用宿主采集器和执行器。一次提问及其工具轮次使用一致的短引用，账号、窗口或重名目标确实有歧义时只问一个选择题。查询与体检只读。明确指令或点卡片上的具体按钮才改配置。宿主从保存的动作 ID 解析目标和权限。普通修改直接执行，读回后在原卡显示目标和「原值 → 新值」。
- 覆盖池策略/权重、限流开关、账号启停/解冷却、Agent 槽位、Profile 和路由组。按钮写清实际修改的是账号、整个供应商池还是槽位模型。「临期优先」只在池支持 `pace-drain` 时提供。`agent.setModel` 只能承诺切换模型。用重置卡、删路由组、删 Profile 使用同一套确认。只有一个可用重置窗口时自动选中，多个窗口让用户点选。卡上写清对象和影响，5 分钟内可确认一次。取消、到期、重复点击和模型切备均不会重放已执行的写入。
- 依照宿主实际能力生成按钮并执行校验。宿主签到是面向所有支持账号的批量操作。询问单号签到时须先说明可办范围。`allowedProvider` 生效时连同模型输入、探针和读写一起限定范围，保留现有 `FORBIDDEN` / `UNAVAILABLE`。整机账单不能归属到单号时如实返回可用口径。给模型的资料只含必要指标与短引用，账号显示名中的邮箱、凭据和原始会话正文均排除。
- `agent.ts` 走本机 `/v1/chat/completions`，使用宿主目录里的直连主/备模型及 `Magpie-Mobile-Bot` 标识。固定席位时将 `opaquePin` 解析为宿主网关接受的原生席位，再设置 `X-Magpie-Account`。总计至多 3 轮工具调用。主模型 429、5xx、冷却或单次等待 15 秒超时后，有可用备用模型时切一次。已绑定的席位不能悄悄改走别的号。
- 用户点「开始测速」或明确说「现在测」时调用 `account.test`，把真实延迟或失败交给 #2 保存。问「刚才为什么慢」时只解释能识别的业务轨迹。用宿主实际保留的来源或请求关联标识排除 Bot 推理、自检与测速流量。无可靠来源时保持原因未知。

### 验收

- [ ] 输入「哪个号可用」全程零写入。输入明确的常规变更只写一次，读回值与业务页一致。对有两个同名账号的指令只澄清目标。重置卡和两类删除均覆盖确认、取消、过期和连点。
- [ ] 坏业务路由组下仍能直连。主模型 503 后备用模型可以接续。两者均失败仍能使用 #2 的快捷查询。带真实关联字段的混合样本中，慢请求结论只引用业务请求。
- [ ] `bun test packages/plugin/src/bot/tools.test.ts packages/plugin/src/bot/agent.test.ts` 通过。用注入的状态存取、诊断与执行接口测试，最终接线归 #5。

对应 US-B08～B14、DR-B02～B04。[工具映射](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/DESIGN.md) · [验收矩阵](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/ACCEPTANCE.md)
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-1] 移动端顶栏入口、一体流、五类卡片与设置抽屉" \
  "bot,wave-1,parallel-ready" \
  "$(cat <<'EOF'
依赖 #1。负责整条手机操作路径，包括 `apps/mobile/App.tsx` 的顶栏入口、`src/companion.ts` 的会话和事件，以及 `src/bot/` 下的组件。#6 使用这里交付的真实入口验收。

### 从提醒到处理

- 四个业务 Tab 都能打开「Bot 管家」。顶栏保留机器切换与连接状态。通常只显示管家入口，有未读才出现数字。需要当下处理时最多展开一条横条，点正文直达对应提醒，收起仅收起这一条。读历史时保留滚动位置，有新消息时可点回最新。
- 卡片把账号名称、发生的事和下一步放在一起，沿用号池里的账号名称。每张卡突出一个具体动作，例如「停用工作号」或「查看备用号额度」。其余账号、窗口和诊断依据按需展开。点提醒里的追问沿用账号与供应商，点「查看额度」能定位对应账号，回来仍是原来的卡片。
- 一体流使用提醒、透视、测速、建议、变更五类卡。「体检建议 / 查全号额度 / 测速排行 / 查配置」无需绑定对话模型。没有待处理事项时给一句简短结论。未绑定模型时只在提问入口给出「选择模型」。设置里选择主模型，备用模型与自定义阈值按需展开。模型名放在设置里，清空对话放在更多操作里。
- 普通操作一次点击，原卡显示办理中及真实的前后变化。只有用重置卡、删路由组、删 Profile 进入一次确认，按钮写明「使用 1 张重置卡」等具体后果，并保留取消。失败只在该动作处给出下一步。技术标签、重复的成功提示和常驻说明省去。测速中能继续使用页面，部分失败也能看已测结果。

### 验收

- [ ] 从任一 Tab 打开 → 点提醒 → 查看对应账号或完成一个受支持操作 → 返回原卡 → 刷新仍能核对结果。两条未读抵达后打开面板，仅标记本次已展示到的位置。切换 Mac 时，前一台的历史、角标和待执行动作随会话退出。
- [ ] 在 375pt 小屏、系统大字、浅色和深色模式下能读清账号、影响和动作，键盘不会遮住输入和发送。复用 `ui.tsx` 语义色和 `ScreenModelPicker.tsx` 的可复用选择控件，使用 #1 的宿主模型目录。iOS 点按区域至少 44×44pt，Android 至少 48×48dp，状态有文字可供读屏辨认。
- [ ] 用 #1 的契约样本验证未选模型、连续收到提醒、部分测速失败、确认到期及重新连接。按钮反馈和面板位置可通过 `bot-entry`、`bot-stream`、`bot-input` 等现有设计中的 testID 核查。

对应 P-H2、P-B1、P-B2 和 UI-B01～B06。设计图提供布局参考，交互与文案按上面的业务路径验收。[顶栏与消息流](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/mockups/08-mobile-bot-alerts-and-speed.svg) · [卡片](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/mockups/09-mobile-bot-cards-and-confirm.svg)
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-2] 插件桥接集成与 Mac 侧边栏「Bot 管家」页签" \
  "bot,wave-2" \
  "$(cat <<'EOF'
依赖 #2、#3。用户在 Mac 选好管家模型和提醒偏好后，拿起手机就能继续处理同一台 Mac 的账号事务。

### 桌面入口和桥接

- `packages/plugin/page/{page.html,page.js,page.css}` 保留「设备绑定」，新增「Bot 管家」。首屏给出管家开关、主模型和最近需要处理的事项。备用模型、自定义阈值和巡检记录按需展开。模型草稿可点「测试连接」看所选目标与延迟，点「保存」才生效。五类提醒开关单独即时保存。只有当前操作需要处理时才在该控件旁显示原因。
- `packages/plugin/src/page.ts` 的 `/api/bot/state`、`/api/bot/config`、`/api/bot/self-test` 复用现有本地页面访问校验，与手机 RPC 共用同一份配置和服务。候选模型来自宿主已接入账号的模型目录，经供应商与健康/能力约束过滤。`snapshot.quotas[]` 本身没有模型列表。设置允许先开启本地巡检，稍后再为自由问答选择模型。
- `packages/plugin/src/{bridge,index}.ts` 负责创建/停止巡检、接入状态存储、诊断、探针、推理和 Mac 通知。手机全离线时仍按 #2 的规则巡检，重新连上即可看到期间的提醒。在线时复用现有采样，Mac 通知只发给已开启通知且需立即处理的事件。Bot 关闭后停止主动巡检。
- 分发 8 个 `bot.*` 方法，落实 #1 的响应与事件订阅约定。耗时问答/测速先回执，任务完成再更新原卡。长时间等待供应商不能占住桥接的串行队列，业务写仍走现有宿主执行器。配置从两端修改不同字段时都能保留，在线可见的保存结果从宿主提交完成开始计时。

### 验收

- [ ] 打开「设备绑定」生成二维码 → 切到「Bot 管家」试测候选模型 → 保存 → 刷新仍是已保存目标。另一次试测后直接退出，已保存的模型保持原值。配对和解绑照常可用。
- [ ] 在线协议客户端能在保存后 1 秒内看到配置。手机改提醒开关时保留 Mac 刚保存的模型。测试主模型迟迟无响应时，仍能读状态、处理本地提醒并切换页签。
- [ ] 手机断开期间产生一条需处理的提醒，重连后只出现一次。旧版手机持续接收原业务事件。Mac 与双端模拟器的真实入口联调由 #6 验收。

对应 P-M2、TC-B01、UI-B07。[桌面布局](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/mockups/07-mac-sidebar-bot.svg) · [页面与桥接设计](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/DESIGN.md)
EOF
)"

create_issue_if_missing \
  "[Bot][Wave-2] 双端集成联调、Command Code Plan 实测与防死锁验收" \
  "bot,wave-2" \
  "$(cat <<'EOF'
依赖 #4 的手机真实入口和 #5 的插件桥接。这是 Wave 2 的最后验收。手机入口与 `companion.ts` 接线由 #4 交付，本单从用户看到的结果验收整条链路。

### 三条业务路径

1. **找到还能用的账号。** 沙盒中同一模型有三个号，工作号 A 已用 92%，B 健康有余量，C 正在冷却。在任一业务 Tab 点提醒 → 问「还有哪个号能用」→ 看到 B 及对应窗口 → 点「查看额度」定位 B → 返回原卡。A 升到 100% 时只升级原提醒。同周期多次巡检保持安静。
2. **从建议办完一件事。** 制造已过期但仍启用的账号 → 点一次「停用工作号」→ 原卡显示结果 → 在号池页核对 → 重开应用仍已停用。在沙盒对用重置卡、删组、删 Profile 分别验证待确认时零变更、取消、到期和确认一次。签到按宿主真实的批量范围验收。
3. **助手遇到故障仍有用。** 未选模型和推理全 429 时照常查体检、额度、配置和历史测速。实测上游也失败时显示真实失败结果。另用可控样本核对单号延迟和多号部分成功。业务路由损坏时验证直连，主模型 503 或单次等待满 15 秒时验证切备。现场探针和备用模型回答按实际耗时记录，300ms 只用于已有快照的快捷反馈。Mac 保存模型、手机改提醒后，已在线对端在宿主提交后 1 秒内同步。断线重连后只显示一份结果。

### 环境与证据

- [ ] 用隔离宿主目录、本地中继和受控上游构造多号、故障、不可逆操作，运行 `bun run typecheck`、`bun test`、`git diff --check`。iOS Simulator 与 Android Emulator 从实际入口走 TC-B01～B10、DR-B01～B04、UI-B01～B07。使用 `orca emulator`，attach 不加 `--focus`。
- [ ] 区分真实单供应商宿主与 `allowedProvider` 限制模式。沿用已验证的单供应商隔离方式和既定在线加密中继，仅对唯一 `Command Code Plan` 验证绑定、自检、问答、单号测速，以及宿主支持的一项可还原改配。前后核对并还原。多号池策略切换放沙盒。限制模式另测既有禁止项（含现场探针、刷新、改名和池策略写入）会按原能力报告，其他真实供应商无调用或改动。
- [ ] 记录两端各条路径的实际结果、耗时和必要的脱敏证据，核对 NFR-B01～B04。能在结果卡、对应业务页和刷新后的状态上核实同一变更。若环境只提供合成数据或无法确认轨迹来源，在相应用例标明，真实用例单独记录。

[Bot 验收矩阵](https://github.com/dwy124610/magpie-mobile/blob/main/docs/bot/ACCEPTANCE.md) · [既有实测环境](https://github.com/dwy124610/magpie-mobile/blob/main/docs/OPERATIONS.md)
EOF
)"

echo "Bot 管家 Issues 同步完成。"
