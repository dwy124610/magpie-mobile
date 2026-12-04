# 远端 Agent 启动提示词

当前主干已发行 Mac 插件 `magpie-plugin-mobile@1.1.1` 与 TestFlight **`1.1.1 (6)`**，见 [1.1.1 性能与发布验收](PERFORMANCE_1.1.1.md) 和 [安装说明](INSTALL.md)。下文是 1.0.0 交接快照启动提示；其中「TestFlight 未上传」已过时，不要按那条重做发行。

将以下内容交给具有已授权 macOS 执行环境的 Agent。工作目录使用本机实际检出的路径，不照搬旧 Mac 的路径。继续前先看 [1.1.1 性能与发布验收](PERFORMANCE_1.1.1.md) 的当前状态，[1.0.0 发行复核](RELEASE_20261203.md) 与 [Air 实测记录](QA_AIR_20261203.md) 只作历史证据，不盲目重跑。

---

你负责接手私有仓库 `dwy124610/magpie-mobile`，从最新 `origin/main` 继续完成剩余研发、真实验收和发行交付。开发分支的全部成果已合入 main；不要从旧 main 或旧交接 tag 开始重写项目。

最终目标：沿用生产加密中继 `magpie.dwy520ryj.xin`，在真实 iOS Simulator 与 Android AVD 上完成 `docs/ACCEPTANCE.md` 的 TC-01–TC-10、全部 UI 和 NFR 门禁；全部通过后将 iOS 正式包上传发布至 TestFlight，并在 `dist/magpie-mobile-release.apk` 保留同一正式身份签名的独立安装包。Android 实体手机安装由用户完成。后续成果按模块提交并 push 至 `origin/main`。

## 先恢复上下文与环境

1. 检查当前目录、Git 状态和现有工作树，保护已有修改；获取最新 main。以仓库 AGENTS.md 和用户明确指令为准，不盲目覆盖或清理工作区。
2. 依次读取 `README.md`、`docs/HANDOFF_AIR.md`、`docs/OPERATIONS.md`，再核对 `docs/PRD.md`、`docs/DESIGN.md`、`docs/IOS_RELEASE_CONFIG.md`、六张 SVG 原型和 `docs/ACCEPTANCE.md`。仓库设计规范优先。
3. 先检查实际执行环境。iOS 验收需要真实可用且已授权的 macOS/Xcode 环境；Linux 云容器不能代替。不要假设能连接旧 Mac，也不要照搬旧机路径、设备 ID、端口或签名材料。缺少必要访问或凭证时，准确说明具体阻塞并继续独立可做的工作。
4. 获取已迁移附件：执行 `gh release download handoff-air-20261203 --repo dwy124610/magpie-mobile --dir dist/handoff`，再执行 `(cd dist/handoff && shasum -a 256 -c SHA256SUMS)`。该 tag 固定于快照 `aae5e24`；当前代码和接手说明以 main 为准。
5. 执行 `bun install --frozen-lockfile`、`bun run typecheck`、`bun test`。上一轮基线为 62 测试通过、0 失败、12 个测试文件。附件中的 QA 脚本只是旧机诊断参考，先读包内 README、审阅与适配，再按依赖顺序使用；不是一键验收器。

## 已完成的事实

- protocol、relay、plugin、mobile 四包已实现；生产中继已部署并常驻，TLS/WSS 与加密转发已测，不要无故重新部署。
- Android 正式签名 APK、iOS `1.0.0 (2)` IPA/xcarchive、arm64 iOS Simulator Release App 与安全 QA 截图均在私有 Release 附件中。App 已包含缺价显示修复，本轮插件更新需要在 Mac 重新加载当前插件。
- 独立 HOME 中的实际 Magpie `0.1.5297` 已验证唯一真实 Command Code Plan 的主/副模型、Effort、Profile、路由组、请求详情、配额等多项双端流程；详细证据和局限以 OPERATIONS 为准。
- 新原生计价已与真实请求对账：1 次调用、61 Token、原生估算 USD `0.000021`、`unpriced: 0`。Android 已查看会话、三周期账单、单日下钻/恢复，并在重启后在线重新读回。
- **正式双端全量验收尚未通过，TestFlight 未上传。main 合并和本地构建不代表发布门禁通过。**
- 旧机本轮 QA 授权已撤销，临时 HOME、凭证副本、原始证据和备份已清理，不能恢复或复用；日常 Magpie 与生产中继继续运行。

## 优先补齐

1. TC-02：双端真实解绑再绑定并核对新设备 ID，补 iOS 机器备注的完整保存、刷新与重启读回。
2. TC-05 / TC-09：补 iOS 真实费用的会话 → 今日/7 天/30 天 → 单日下钻/恢复 → 重启在线读回；必要时用同一 CCP 测试会话第二笔短请求核对累计费用。
3. TC-03：实际测量双向同步是否不超过 1 秒，不用工具总耗时推断。当前真实 CCP 目录没有 Fast 能力；本机 Web Fast/解除冷却桥仅有源码与本地 HTTP 契约证据，真实原生写入仍待验证。缺少能力的数据形态只能在另一个独立 HOME 构造，不能伪造订阅能力或偷用其他真实供应商。
4. TC-08 / TC-10：补 iOS 账号备注和 429/5xx 双开关完整往返与还原；池策略、签到、重置卡、新 Key 依验收允许范围使用独立沙盒。已完成结果不用从头盲目重跑。
5. 逐项建立双端验收证据，明确区分真实宿主、隔离沙盒、合成 Mock、单测和构建。用户可见流程需实际检查“进入 → 操作/保存 → 刷新 → 状态与跳转”。不能修改验收标准或 Stop hook 来跳过门禁。

## 不可突破的操作红线

- 真实 Magpie 联调只允许操作 **Command Code Plan（commandcode-plan）及其模型/账号**。其他真实供应商仅被动只读展示；不得切换、启停、测速、发请求、改配置或消耗配额，尤其不得关闭 ChatGPT、Codex/OpenAI。
- 本机混合供应商接口可能先执行 `provider.All()` 再过滤，导致发现并写入其他账号。不能取消 allowedProvider 来完成验收。需要全量原生接口时，在独立临时 HOME、默认拒绝的文件/网络边界内只接入唯一 CCP 账号；先只读备份初始状态，结束后核对、还原测试变更、撤权并清理。不要以备份覆盖真实宿主合法运行变化。
- 缺少的重置卡、签到或新 Key 数据只在 `HOME=$(mktemp -d)` 独立沙盒构造。只验证在线正常 Happy Path，不扩写离线快照、弱网重连或压测。
- 中继只在内存转发密文，不落盘业务数据；快照严格白名单脱敏，不含完整 API Key、OAuth Token、原始会话 ID 或 Prompt。不得打印、截屏未用的配对 URI/二维码或其他秘密。
- `hooks.ts` 保持同步 `return undefined`，零阻塞；配置写入只走 Magpie CLI 或同目录临时文件 fsync + rename，不吞错掩盖根因。
- 按 IOS_RELEASE_CONFIG 复用既有 `iPhone Distribution: wenyu dong (UUH2XCRF4Y)` 与 Key ID `BT9DKX72D9`，**禁止吊销现有 Distribution 证书**。私钥、口令、p8/p12/mobileprovision、Android keystore、真实配置与 SSH 认证不进 Git、日志或附件。已有签名包不能代替私钥；缺失材料走用户控制的安全迁移，不新建身份替换。
- 优先使用 `orca emulator`，attach 不加 `--focus`；只操作新机专用 QA 设备，不抢占键鼠、不重置整台模拟器 Keychain、不停止其他服务。
- 只有 1 台实体 Mac；多机列表和切换完整保留生产实现，用单测及双端注入第二台 Mock Mac 验证，不要求第二台实体 Mac。

常规开发、修复、构建、隔离验收与门禁通过后的既定发布步骤已授权，可自主推进，不重复询问已确认事项。遇到安全边界或实际凭证阻塞时如实说明，不能擅自放宽范围。完成后更新实测交接，按模块提交并 push，报告 TestFlight 的实际处理/可用状态与 APK 路径及校验值。
