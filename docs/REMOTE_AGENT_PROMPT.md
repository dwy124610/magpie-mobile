# 本地 / 远端 Agent 启动提示词

更新于 2026-12-04。以下是当前「连接方式」开发任务，可整段交给本地 Agent。真实联调采用 [INTEGRATION_SCOPE.md](INTEGRATION_SCOPE.md)；历史发行与交接记录供查阅，无需重跑旧待办。

---

你负责在仓库 `dwy124610/magpie-mobile` 实现「连接方式」：局域网 / 自建 VPS / 官方 KEY 流量包。这是已确认需求，直接开发，采用简单实现。

## 先读文档与现有实现

1. 同步最新 `origin/main`，在开发分支上工作，保留已有未提交改动。
2. 以 `docs/transport/PRD.md`、`DESIGN.md`、`ACCEPTANCE.md`（v1.1）和 `docs/transport/mockups/` 为准；真实联调范围以 `docs/INTEGRATION_SCOPE.md` 为准。
3. 阅读 `packages/protocol/src/wire.ts`、`packages/relay/src/server.ts`、`packages/plugin/src/bridge.ts`、`packages/plugin/page/`、`apps/mobile/src/companion.ts`、`apps/mobile/src/PairScreen.tsx`、`apps/mobile/App.tsx`。
4. 基线 `docs/PRD.md`、`DESIGN.md`、`ACCEPTANCE.md` 和 Bot 文档作上下文，保留四 Tab、Bot 与现有配对加密算法。

## 实现顺序

1. **协议与单测**：按 DESIGN 扩展 `normalizeRelay`、KEY 握手与配额控制帧、可选 `transport` 快照和关闭码。保留默认免 KEY 协议兼容。
2. **官方配额与 CLI**：SQLite 存哈希和字节计数；实现 `key create|list|revoke`。仅启用 `MAGPIE_RELAY_REQUIRE_KEY` 时强制 KEY，默认 `startRelay` 保持免 KEY。
3. **Mac 插件与绑定页**：实现 `~/.config/magpie/mobile-transport.json`（`0600`）、三种方式配置与 P-T1。LAN 监听 `0.0.0.0:18787`，Mac 自连 loopback，二维码使用所选 IPv4；绑定页 HTTP 保持 `127.0.0.1:45673`。
4. **手机端**：补 iOS 本地网络权限与 ATS 配置、Android 发布构建所需配置；完成扫码中继类型标签、多 Mac 副标题和 P-T4 文案。
5. **文档与交付**：更新 `docs/INSTALL.md`、`docs/OPERATIONS.md` 的三种连接说明、CLI、配额库路径和开关用法。

落实 R1–R6：KEY 只在 Mac 填；只计官方转发的密文帧字节；配额是一次性总量；用尽即断开并显示「流量已用尽」；换方式或实际中继地址需重扫；局域网按约定允许私网 IPv4 `ws://`，公网只允许 `wss://`。同方式、同地址只更新 KEY 时保留绑定，按 DESIGN 恢复连接。

配对 URI 继续使用 `relay=`，不含 KEY。KEY 明文仅用于签发 CLI 一次 stdout 与 Mac 的 `0600` 文件；status 只回 `hasOfficialKey`。房间、OTP 和密文只在内存，`hooks.ts` 保持同步空实现。密钥、配对 URI、签名材料不进 Git、日志或截图。

## 联调与验收

- **Command Code Plan 和 OpenAI 的 `openai/gpt-6-luna` 都可操作**；其他供应商及 OpenAI 其他模型只读。按 `INTEGRATION_SCOPE.md` 清理本次联调残留的旧 CCP 单供应商启动配置，正常使用已有宿主能力。
- 只验 `transport/ACCEPTANCE.md` 的六条正常主流程。四 Tab 和 Bot 做常规冒烟，任选一个获准目标完成一次既有配置修改与同步，无需两套重复验收。
- 运行 `bun run typecheck`、`bun test`、`git diff --check`，并完成插件打包启动验证。不自行增加弱网、故障注入、并发压测或大量异常用例。
- 官方 KEY 使用本机或实验中继验证；缺少同网真机时如实标记未测，继续完成其他部分。本任务不打开生产 `REQUIRE_KEY`，不重新部署 `magpie.dwy520ryj.xin`。

每阶段简报改了什么、验证结果和未测项。完成后按模块使用 Conventional Commits 提交，推送开发分支并创建实现 PR，不 force-push。
