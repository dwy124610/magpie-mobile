# 连接方式验收记录

验收日期为 2026-12-04。开发基线为 `origin/main` 的 `ee51c4e`，包含文档 PR #7，并纳入 PR #8 的文档提交 `8ebb652`。

## 六条正常主流程

| 编号 | 结果 | 实际环境与观察 |
| --- | --- | --- |
| TC-T01 官方免 KEY | 通过 | 从本地 tarball 安装插件，隔离运行真实 Magpie `0.1.5297`。默认官方 WSS 已连接且无配额，Android API 35 模拟器打开配对链接，iOS 27.2 模拟器从系统剪贴板粘贴，两端均进入在线控制台。另用合成身份在同一官方中继验证 HTTPS、配对、加密 RPC、trace 订阅和解绑。 |
| TC-T02 官方 KEY | 通过 | 本机实验中继启用 KEY 校验。Mac 保存测试 KEY 后刷新并检查掩码、配置回填与余量，Android 模拟器预览官方类型、绑定并查看当前余量。48 KiB 配额按正常业务帧从 48,922 增至 49,164 字节后用尽，双方显示「流量已用尽」。在 Mac 换 1 GiB KEY 后，Android 用原授权手动重连成功。 |
| TC-T03 自建 VPS | 通过 | 本机实验中继由 TLS 代理接入，测试 CA 仅供隔离插件进程和 iOS 27.2 模拟器信任。Mac 输入 `wss://`、测活、保存并刷新确认回填。iOS 从配对链接预览自建中继，确认后完成 HTTPS 配对、WSS 加密连接和控制台数据同步。该连接无官方配额。 |
| TC-T04 局域网真机 | 未测 | iPhone 真机不可用，未连接 Android 真机。补充验证了 Mac 插件经 loopback 连内嵌中继、二维码写入实际局域网 IPv4，以及 Android Release 模拟器经该 IPv4 完成 HTTP 配对和 WS 同步。实体手机同网、入站防火墙和 iOS 本地网络权限弹窗仍待真机验收。 |
| TC-T05 更换连接与多 Mac | 通过 | Android 上把已绑定的实验 Mac 从官方切到局域网，确认后原授权清空，重新绑定并恢复数据。切换器中另一个 Mac 保留官方类型，实验 Mac 显示局域网及 IPv4，只有在线计量连接显示余量。补测同一 LAN 模式改端口，手机收到「重新扫码绑定」，按新地址绑定后恢复在线。 |
| TC-T06 CLI | 通过 | 实际启动本机中继，并用编译后的独立 CLI 签发、列出和吊销测试 KEY。列表无明文，持有效 KEY 的空闲 Mac 和手机协议客户端都关闭。一次实测在吊销命令完成后约 550 毫秒观察到两端断开。 |

## 页面与业务冒烟

- Mac 绑定页验证三种方式字段、草稿未保存时的当前连接、KEY 掩码和留空保留、VPS TLS 测活、带授权设备的更换确认、保存后的二维码与设备列表。
- 原生模拟器验证配对链接预览、点击「绑定 Mac」后接入、切换器与用尽提示。iOS 原有程序读取剪贴板的路径返回空值，改用系统粘贴控件后复验了粘贴、官方类型预览、授权和在线数据同步。实体相机扫码待补。 [Expo Clipboard](https://docs.expo.dev/versions/v58.0.0/sdk/clipboard/)
- 在真实隔离 Magpie 上经官方中继打开 Android 四个 Tab 与 Bot 管家。用移动端加密 RPC 修改已获准的 Command Code Plan 账号备注，读回后还原。宿主用的是当前版本中识别为 `commandcode` 的 GOAT 计划账号。原 Magpie 的供应商配置文件哈希核对一致。
- Android 实测复现过改 LAN 端口后手机只显示一般离线。旧内嵌中继关得太早，吞掉了已入队的重扫事件。已修复关闭顺序，回归测试先失败后通过，原生 App 复验显示重扫提示并重新上线。

## 代码检查与构建

| 检查 | 结果 |
| --- | --- |
| `bun install --frozen-lockfile`、`bun run typecheck`、`bun test`、`git diff --check` | 通过，123 项测试通过，0 失败。 |
| `bun run plugin:pack`、实际启动 | 通过。隔离 Magpie 加载的插件入口与最终 tarball 一致，回环绑定页、状态、官方中继和 Bot 状态接口可用。 |
| `bun build --compile packages/relay/src/cli.ts` | 本机编译、启动和 `/health` 通过，免 KEY 启动未创建配额库。 |
| iOS | Xcode 27.2 构建 Simulator Release 并运行。实体 Release 本地签名归档和导出 IPA 通过。 |
| Android | `assembleRelease` 通过，API 35 模拟器运行本地测试签名包，target SDK 36。正式 Android 签名环境未配置。 |

配置权限检查为 `0600`。确认 status 只包含 `hasOfficialKey`，二维码和手机绑定记录无官方 KEY，签发只输出一次明文，配额文件使用 KEY 哈希。绑定页保持回环监听，`hooks.ts` 保持同步空实现。

验收使用现有线上免 KEY 中继及独立实验中继。交付范围为代码 PR 和本地构建产物。
