# Air 交接（2026-12-03）

Air 接手后的历史实测见 [Air 实测记录](QA_AIR_20261203.md)，后续 1.0.0 范围与 TestFlight 状态见 [1.0.0 发行复核](RELEASE_20261203.md)。下文保留交接快照时的进度；交接时尚未上传 TestFlight。

**当前联调范围（2026-12-04）**：按 [联调范围与验收原则](INTEGRATION_SCOPE.md)，可操作 Command Code Plan 及其模型/账号，以及 OpenAI 的 `openai/gpt-6-luna`；其他供应商和 OpenAI 其他模型只读。历史实测仍按当时结果记录，不代表已验证 Luna。

## 1. 代码与附件

- 私有仓库：`dwy124610/magpie-mobile`。
- 接手分支：`main`。按用户后续要求，开发分支的全部成果已合入主分支；原 `implement/mobile-companion` 保留。合入主分支不代表正式验收或发布通过。
- 远端 Agent 启动提示词：[REMOTE_AGENT_PROMPT.md](REMOTE_AGENT_PROMPT.md)。
- 本轮插件实现提交：`4ae9ab1`（原生有效费用、累计会话、本机 Web 动作与审查修正）。协议、移动端、生产中继和此前验收记录的模块提交均在此分支历史中。
- 交接附件：[私有 Release / handoff-air-20261203](https://github.com/dwy124610/magpie-mobile/releases/tag/handoff-air-20261203)。该 tag 固定于交接快照 `aae5e24`，不移动；最新接手说明与代码以 `main` 为准。标为预发布交接快照，不代表 App Store 或 TestFlight 发布。

在 Air 登录有该私有仓库权限的 GitHub 账号后：

```sh
gh repo clone dwy124610/magpie-mobile -- --branch main
cd magpie-mobile
bun install --frozen-lockfile
bun run typecheck
bun test
gh release download handoff-air-20261203 \
  --repo dwy124610/magpie-mobile --dir dist/handoff
(cd dist/handoff && shasum -a 256 -c SHA256SUMS)
```

已有仓库时，先保护 Air 的本地修改，再 fetch 并同步 `origin/main`；不要停留在旧机合并前的本地 `main`。

| 附件 | 用途与限制 |
| --- | --- |
| `magpie-mobile-release.apk` | Android `1.0.0 (1)` 独立正式签名包，91,432,457 字节。支持 arm64-v8a / armeabi-v7a / x86 / x86_64，已核对 v2/v3 签名与 16 KB 对齐；实体手机由用户安装。 |
| `MagpieMobile.ipa` | iOS `1.0.0 (2)` App Store Distribution 导出包，12,325,330 字节。不能安装进模拟器；尚未上传 TestFlight。 |
| `MagpieMobile-iOS-simulator-arm64.zip` | iOS `1.0.0 (1)` Release 模拟器 App，供 Apple Silicon Air 解压后安装至专用 iOS Simulator；不依赖 Metro。 |
| `MagpieMobile-iOS-build-2.xcarchive.zip` | Distribution 原始归档与符号，供核查或重新导出；沿用既有签名身份。 |
| `magpie-native-qa-reference.zip` | 已检查的临时 QA 脚本和 4 张安全页面截图。脚本含旧机器路径、设备 ID 与初始化顺序依赖，只作调查参考，必须先读包内 README，不能直接批量运行。 |
| `SHA256SUMS` | 上述五项附件的完整 SHA-256，下载后先校验。 |

已构建 App 包含缺价显示修复。本轮新增改动只涉及 Mac 插件和文档，使用新原生费用采集需要部署当前插件；单独重装相同 App 不会更新 Mac 插件。模拟器 App build 1 与 Distribution build 2 的编号用途不同。

APK SHA-256：`a7b7cea5c94722cacb926d2a6bc385dcd146fa90631d9bae8ee43ca90937f64e`。

IPA SHA-256：`1754605f5b49c379c160e94605a7fa49bae3efe8b9b2457bbc9631b378305b0c`。

## 2. 交接时验证进度（历史）

交接时自动化：**62 测试通过、0 失败，12 个测试文件；TypeScript 与 `git diff --check` 通过。**

生产 `magpie.dwy520ryj.xin` 中继已部署，systemd 常驻并开机自启，TLS/WSS 和加密转发已测。服务只在内存转发密文，没有因本次交接重新部署或停机。

| 范围 | 实测证据 |
| --- | --- |
| 实际宿主 | Magpie `0.1.5297`，对照公开源码提交 `9547dade6e81c2d05e5bf5d719109768efc4072f`。隔离 HOME 中安装插件，Web/网关同进程，空账号和唯一 Command Code Plan 账号检查通过。 |
| 原生双端主流程 | 之前已测真实配对、主/副模型、Effort、Profile 保存/应用/删除、路由组及规则/阈值/固定账号保存与删除、真实请求详情、配额和用量周期交互。具体局限见 OPERATIONS，不能据此推导全部用例通过。 |
| 新原生费用 | 唯一 Command Code Plan 账号的一笔实际请求 HTTP 200，58 输入 + 3 输出 = 61 Token，原生估算费用 USD `0.000021`，`unpriced: 0`。真实采集器及同一 Seatbelt 下的采集器均核对费用、会话、日排行与隐私投影。 |
| Android 新费用 UI | 生产 WSS 在线查看会话、今日/7 天/30 天、单日下钻/恢复；App 重启后独立确认在线并重读费用。截图在 QA 参考附件中。组合脚本曾在 AX 或固定重连等待处退出非零，后续独立核查补齐。 |
| iOS 新费用 UI | 未完成。旧专用设备发生 simctl/AX/输入超时；新专用设备在交接前 AX 已恢复并能打开 App 配对页，尚未继续新增真实计价验收。 |
| 合成费用回归 | 双端已核对未计价、明确零、已知金额、周期排行、单日选择与重启。它不替代真实费用验收。 |
| 号池写入 | 双端真实测速有回显。Android 备注、429/5xx 开关已写入、读回、还原；iOS 完整备注/双开关往返仍缺。只有一个真实席位，真实池策略数据不足。 |

本轮修正了独立审查发现的 4 项问题：Web trace 没有顶层 PID 导致动作全部被拒；Codex 关闭加速后遗留 pick；映射 Agent 的会话重复携带累计费用；用量别名变化后日排行缓存不失效。均有回归测试。Web 写入身份改用 `providers.gateway.mine/running/url` 与当前网关 PID；Fast 关闭会清理 Agent pick，遇到模型全局加速则在写前明确拒绝，避免修改其他 Agent 的模型级策略。

## 3. 交接时待办（历史）

以下是 2026-12-03 交接时的缺项，后续进展见上方实测与发行记录。当前任务按统一联调规范验证正常主流程，不把这些历史缺项重新列为新增门禁。

1. **TC-02**：当时 Android 已确认解绑，随后重绑入口定位失败，尚不能记为完整通过；iOS 真主机备注的完整保存、刷新和重启读回仍待补齐。
2. **TC-05 / TC-09**：当时尚缺 iOS 实际费用的会话、三周期账单、单日下钻/恢复与重启在线读回；拟用同一 Command Code Plan 测试会话第二笔短请求核对累计费用。
3. **TC-03**：当时含自动化开销的观测尚未证明双向同步不超过 1 秒。真实 CCP 模型未声明 Fast；新增本机 Web 桥只有源码与本地 HTTP 契约证据，尚无真实原生 Fast 写入或解除冷却成功证据。
4. **TC-08 / TC-10**：当时已有真实配额刷新证据，iOS 备注/双开关完整往返和策略数据形态仍待验证；签到、重置卡与新 Key 的合成证据不代表真实订阅操作已通过。
5. 当时尚未完成发行复核与 TestFlight 上传；后续上传结果以 [1.0.0 发行复核](RELEASE_20261203.md) 为准。

当前用量缓存为 10 秒；活跃日按 `YYYY-MM-DD..YYYY-MM-DD` 查询并校验 period 回显，裸日期会在原生静默退到 30 天。费用排行缓存还跟踪 `usageAliases`。这些宿主契约已通过针对性回归，不要退回从 JSONL/trace 猜测原生计算金额。

## 4. 当前联调指引

- 真实写入、测速、请求与模型切换按 [联调范围与验收原则](INTEGRATION_SCOPE.md)：Command Code Plan 及其模型/账号、OpenAI 的 `openai/gpt-6-luna` 可联调；其余供应商和 OpenAI 其他模型只读。
- 使用现有可用宿主与账号，按需修改目标范围内的配置并记录结果。独立 HOME 可用于需要的测试数据；验证后还原本次临时配置改动，清理本轮测试数据。
- 验证本次改动的正常主流程，复用已有有效证据；不新增弱网、异常、压测门禁，也不要求在两个获准供应商上重复整套验收。遇到采集或操作失败，记录实际结果并修复相关问题。
- `hooks.ts` 保持同步 `return undefined`。配置写入走 Magpie CLI 或同目录临时文件 fsync + rename。
- 模拟器优先复用本机可用设备，按实际环境更新 UDID/serial；可使用 `orca emulator`、`simctl` 或 `adb`，避免占用用户正在操作的设备。

## 5. 旧 Mac 清理与不能随 Git 迁移的内容

本批次已撤销所有测试手机授权，iOS/Android 重启均回到配对页，浏览器配对入口清空。仅停止本批次隔离 Magpie、邀请页与 TLS 隧道；`45680–45684` 均关闭，私有目录无打开文件后才删除。本批次临时 HOME、真实账号副本、Web/Admin key、手机身份、原始会话证据与含密钥基线备份均已删除。

真实供应商、认证、插件、Profile、网关键文件与初始备份逐字节一致，真实 `settings.json` 的差异只有 `window/windowAt`。36 个备份 JSON 中 13 个有运行期变化，未覆盖真实宿主合法运行状态。已产生的上游推理/测速用量无法回滚。用户日常 Magpie 与其他服务保持运行。

以下内容**没有进入 Git 或 Release 附件**：

| 本机材料 | Air 需要怎样处理 |
| --- | --- |
| iOS Distribution 私钥 | 使用系统钥匙串迁移或用户控制的加密 `.p12` 经 AirDrop/加密本机传输；Air 若缺私钥，不能只靠证书重新签名。禁止吊销现有证书。 |
| App Store Connect `.p8` | 从用户现有安全副本迁移到 Air 的文档指定位置，保持 0600。API Key ID、Issuer 等非秘密参数见 IOS_RELEASE_CONFIG。 |
| Android 正式 keystore 与口令 | 通过用户控制的安全渠道迁移到 Air 的仓库外；继续使用同一身份和构建脚本的 `MAGPIE_ANDROID_*` 环境变量。不要新建身份替换现有签名。 |
| SSH/服务器认证 | 使用 Air 已配置的 SSH 或独立安全迁移；不复制旧机 SSH 私钥到项目或附件。生产中继已运行，无需为迁移重部署。 |
| 模拟器状态、SecureStore、真实 Magpie HOME | 不迁移。使用附件安装 App，在 Air 的可用设备与宿主上按当前联调范围重新绑定。 |
| node_modules / Pods / Gradle / DerivedData | 不迁移，按源码重新安装；安装包、归档和 arm64 模拟器 App 已单独提供。 |

当前会话没有 Air 的直接 SSH/共享目录通道，附件通过同一私有 GitHub 仓库提供，Air 不必在旧 Mac 在线时下载。私钥与口令保留在原有安全位置，未尝试导出或上传。

本机已验证工具版本参考：Bun `1.4.5`、Expo SDK `58.1.1`、React Native `0.88.1`、CocoaPods `1.17.0`；Android JDK `21`、Build-Tools `37.0.0`。原生构建命令见 [OPERATIONS](OPERATIONS.md)，签名和发布配置以 [IOS_RELEASE_CONFIG](IOS_RELEASE_CONFIG.md) 为准。
