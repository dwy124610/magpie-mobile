# 连接方式实现与验收记录

日期：2026-12-04。执行范围：本地开发、联调、修复、复验与实现 PR；不包含生产中继部署、强制 KEY 启用或正式版本发布。

## 基线与环境

- 开发基于 `origin/main` 的 `ee51c4e760dc3a42b6889a02a4d6ee04d8ae73d2`（1.2.0）。该基线已包含文档 PR #7。
- 将文档 PR #8 的 `8ebb652410a694d997721b585ba3544cc3e391c6` 应用到开发分支，采用 [INTEGRATION_SCOPE.md](../INTEGRATION_SCOPE.md) 的 Command Code Plan / OpenAI `gpt-6-luna` 联调范围。
- 本次使用 Linux x64、Bun 1.4.5、TypeScript 5.9.3、独立 Chromium 158。Java 构建使用 JDK 21。
- 本机无真实 Magpie、实体 Mac、iOS / Android 真机及原生模拟器。业务数据来自现有合成宿主；网络、HTTP API、TLS、WebSocket、加密与 SQLite 使用实际实现。
- 实验官方 origin 仅在测试构造参数中注入；发布代码的官方地址仍为 `DEFAULT_RELAY`。本次未调用真实推理账号。

## 实现结果

| 范围 | 已实现的行为 |
| --- | --- |
| Mac 三种方式 | 草稿选择、保存回填、VPS 测活、LAN IPv4 / 端口、本地同网与权限说明、切换确认。 |
| 内嵌 LAN | 插件启动 `0.0.0.0` 中继，Mac 连接 loopback，二维码写入所选私网 IPv4；离开 LAN 时正常结束旧中继。 |
| 官方 KEY | 仅 Mac 保存 KEY；身份和 KEY 均通过才开放配对；默认关闭强制开关，不创建配额库、不计量。 |
| 计量与 CLI | SQLite 存哈希和一次性字节配额；按实际出站密文信封计量；整帧达到配额立即关闭该 KEY 的全部连接；独立 CLI 创建、列出、吊销。 |
| 切换与手机 | 模式或地址改变清旧授权并重扫；同地址换 KEY 保留绑定；每台 Mac 保留自己的 relay；扫码先预览再绑定；配额 / KEY / 重扫原因单独保留。 |
| 既有结构 | 保留四 Tab、Bot、配对加密算法、Mac 长期身份和同步空 hooks；新增字段与默认免 KEY 协议兼容。 |

## 六条正常主流程

“本地通过”指表中明确列出的实际实现链路，不代表真机或生产环境已测。

| 编号 | 结果 | 实际环境与证据 |
| --- | --- | --- |
| TC-T01 官方默认免 KEY | **本地通过** | 默认配置与无配额 `startRelay`；真实 Bridge / Companion 完成配对、同步及既有配置修改；未显示套餐余量。见 `scripts/transport-e2e.test.ts`。 |
| TC-T02 官方 KEY 生命周期 | **本地通过** | 实验官方要求 KEY；页面保存后真实认证；手机显示配额；正常密文转发耗尽 128 KiB 小额度后双方保留“流量已用尽”；更换 KEY 后原手机凭据重新连接。另有真实本地页面 / API 联调。 |
| TC-T03 自建 VPS | **实验 TLS 通过** | 临时 CA 仅由测试子进程信任，证书校验开启并确认 `authorized=true`；真实 HTTPS 测活 / claim、WSS 配对、合成 CCP 配置修改并还原；未向 VPS 发送官方 KEY，官方用量保持不变。见 `scripts/transport-tls.test.ts`。 |
| TC-T04 局域网 | **真机未测；本机实现通过** | 内嵌中继、loopback 自连、私网二维码、本地 HTTP / WS、正常切换已验证；测试注入网卡地址，不声称实体 Mac / 手机同网已通过。iOS / Android 真机权限、同 Wi-Fi 连通性与原生发布构建均待补。 |
| TC-T05 切换与多 Mac | **本地通过，原生 UI 未测** | 官方→LAN、LAN→官方、官方→VPS 的确认、通知、清授权和重扫；Mac 长期身份不变，旧 vault 地址在重扫前保留。原多 Mac 业务测试及每台 relay / 当前连接余量展示测试通过。 |
| TC-T06 CLI 日常操作 | **本地通过** | 独立 CLI 创建 / 列出 / 吊销；真实在线空闲连接在 1 秒内断开；默认与强制 KEY 两种编译后二进制启动、`/health`、正常停服验证通过。 |

## 页面与业务冒烟

| 检查 | 实际结果 |
| --- | --- |
| P-T1 Mac 绑定页 | 独立 Chromium 访问真实本机绑定页和 API；填入仅测试进程生成的 KEY、认证、配对、配额显示、重复保存、LAN 草稿与确认切换、设备清空全部通过。页面 JavaScript 错误为 0。 |
| P-T2 手机扫码预览 | 相机回调改为填入链接并停止扫描；粘贴和相机均由“绑定 Mac”提交。三种类型解析与展示逻辑测试通过；未执行实体相机。 |
| P-T3 类型与余量 | 每条 Mac 记录带 relay；展示辅助函数及实际 Companion 元数据测试通过；未连接机器不显示实时余量。原生切换抽屉未实机查看。 |
| P-T4 明确原因 | 实际小额度正常耗尽、更新 KEY 后手动重连、加密重扫通知已验证；手机保留原因并暂停自动重试。 |
| 既有业务 | 保留并执行现有手机、业务数据、Bridge、Bot、宿主与协议测试；合成 CCP 的配置修改和回读同步通过。实际本机绑定页中的 Bot API 在切换后继续可访问。 |
| 布局 | 另以合成 API 完成 12 项正常表单和布局检查，包括未完成草稿切换后保存当前方式；390px 窗口无横向溢出。不能将浏览器窗口结果视作原生手机验收。 |

真实本地页面中，实际官方密文转发计数增加 **98,395 字节**。测试 KEY 未进入截图、状态 API 或提交；官方二维码已消费，LAN 截图已遮盖仍有效的二维码。

### 官方模式：实际本地 API 与加密客户端

![官方模式本地联调，合成 Mac](evidence/mac-official-live-local.png)

### LAN 模式：实际内嵌中继，测试网卡地址

![LAN 模式本地联调，二维码已遮盖](evidence/mac-lan-live-local.png)

## 本轮修复与复验

1. **离开 LAN 时重扫通知未送达**：旧中继强停早于已发送通知的转发，改为正常排空后关闭；补充 LAN→官方的真实本地连接回归，验证手机保留重扫原因、旧授权清空及端口释放。
2. **隐藏草稿影响当前方式保存**：前端只提交当前模式所需字段，其他模式端口使用已保存值；复验“未填完 VPS / LAN 草稿→切回官方→正常保存”。
3. **旧 WS 地址限制后续 WSS 代理**：启动层始终传入有效的既有代理配置，Bridge 按实时连接协议决定是否使用，确保用户切到官方 / VPS 时仍能沿用配置。

## 自动化与打包复验

| 命令 / 检查 | 结果 |
| --- | --- |
| `bun install --frozen-lockfile` | 通过，依赖可按锁文件安装。 |
| `bun run typecheck` | 通过。 |
| `bun test` | **138 通过、0 失败、0 跳过，37 个测试文件，1,221 次断言**。包含构建后的真实 Java Harness 既有测试；首次缺少 JAR 的两项跳过已在完整构建后补跑通过。 |
| `git diff --check` | 通过。 |
| `node --check packages/plugin/page/page.js` | 通过。 |
| `bun run plugin:pack` | 通过原有完整构建：Java 21 / Maven / AgentScope worker、两架构 Mac JRE 的固定 SHA-256 校验、Bun bundle 与 `npm pack`。未跳过构建步骤。 |
| `bun run plugin:verify` | 通过。解包完整产物，对比打包 JS / 页面与当前源码，加载包入口、启动本地绑定页和真实内嵌 LAN 中继，完成 Mac 握手、`/health` 与二维码生成；验证二维码使用私网地址。 |
| relay 编译与启动 | `bun build packages/relay/src/cli.ts --compile --outfile packages/relay/dist/magpie-mobile-relay` 通过；编译产物在默认 / 强制 KEY 两种实验配置下启动与正常退出均通过。 |

插件产物：`dist/npm/magpie-plugin-mobile-1.2.0.tgz`，120,449,081 字节，537 个文件。沿用当前版本号仅用于本地构建，没有发布或推送 npm tag。

SHA-256：`ae8e15e3e458422b18d79d9c7d7c5f63500b653b394b4b8f598ba736ad8f32ea`。

包启动验证使用临时配置目录，并为 Linux 进程提供测试网卡枚举。网络服务、插件入口、打包资产与二维码均来自完整产物；实际 macOS 宿主及实体 LAN 权限仍列为未测。该包验证不连接真实 Magpie，业务冒烟由上表的实际 Bridge / Companion 加合成宿主分别完成。

复验顺序：先运行 `bun run plugin:pack`，再运行 `bun run plugin:verify`；也可将待验证 `.tgz` 的路径传给 `bun scripts/verify-plugin-package.ts <package.tgz>`。原生设备上的后续验证仍按 ACCEPTANCE 的原六条流程执行。

## 未测项与交付范围

- 实体 Mac 与 iOS / Android 手机同 Wi-Fi，系统本地网络权限、Mac 入站防火墙与实际 LAN 连通性。
- iOS Simulator / Android Emulator 的原生 UI 操作，以及 iOS / Android 原生发布构建。
- 真实 Magpie 中 Command Code Plan 或 OpenAI `gpt-6-luna` 的账号配置同步。本次只使用合成宿主，没有将历史真实联调记录计入本轮通过项。
- macOS 上打包产物的原生宿主加载。Linux 上的包加载与内嵌 LAN 验证在本记录的构建部分单列。

上述缺环境项目按 ACCEPTANCE 标记未测，不影响实现 PR 交付。生产中继部署、生产 KEY 签发或强制启用、npm / TestFlight / APK 正式发布均未执行。
