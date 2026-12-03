# Magpie-mobile 连接方式验收测试与交付标准（ACCEPTANCE v1.0）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · 连接方式（局域网 / 自建 VPS / 官方 KEY） |
| **关联文档** | `docs/transport/PRD.md`（v1.0）· `docs/transport/DESIGN.md`（v1.0）· `docs/ACCEPTANCE.md`（v1.8） |
| **更新日期** | 2026-12-03 |

## 1. 验收分层与红线门禁总则

| 门禁维度 | 强制准出要求 |
| :--- | :--- |
| **NFR-T01　供应商红线** | 真实宿主联调仍只操作 `Command Code Plan`。本模块验收以连接、配对、转发为主，不借机改其他供应商。 |
| **NFR-T02　密钥与密文** | 官方 KEY 明文只在签发 CLI 的一次 stdout 与 Mac `0600` 配置中出现。配对 URI、手机存储、中继库、日志不含完整 KEY。转发帧仍为 AES-256-GCM。配额库只有哈希与字节计数。 |
| **NFR-T03　默认中继行为** | 未设置 `MAGPIE_RELAY_REQUIRE_KEY` 时，官方中继保持现网免 KEY 可连。局域网 / 自建二进制不计流量。 |
| **NFR-T04　公网明文** | 对公网主机的 `ws://` 在 `normalizeRelay` 层拒绝。iOS 含本地网络权限文案。 |
| **NFR-T05　自动化** | `bun run typecheck`、`bun test`、`git diff --check` 通过。新增协议与配额用例全部绿。 |
| **NFR-T06　双端入口** | 官方与自建可在 iOS Simulator / Android Emulator 验收。局域网配对必须 **iOS 真机 + Android 真机 + 实体 Mac 同一 Wi-Fi**；模拟器局域网结果不作为准出。 |

基线 `docs/ACCEPTANCE.md` 的 TC-01–TC-10 在官方模式（有 KEY 或开关关闭）下仍须可跑通。本文件只覆盖连接方式增量。

## 2. 单元与协议契约测试矩阵（`bun test`）

| 测试模块 | 覆盖目标与关键断言 | 对应故事 |
| :--- | :--- | :--- |
| `protocol` `normalizeRelay` | 接受官方 `wss`、loopback `ws`、`192.168/10/172.16/169.254` 的 `ws`；拒绝 `ws://example.com`、带路径或 query 的地址 | US-T03, T05 |
| `protocol` 配对 URI | 局域网 `ws://192.168.1.8:18787` 与自建 `wss://vps.example` 往返 `createPairUri` / `parsePairUri` | US-T02 |
| `protocol` 控制帧 | `relay.useKey` / `relay.quota` / `relay.quotaExceeded` 能编解码；旧客户端解析含可选 `transport` 的快照成功 | US-T06, T07, T10 |
| `relay` 默认进程 | 不设 `REQUIRE_KEY` 时，现有配对 + 密文转发单测保持通过 | US-T12 |
| `relay` 配额 | 有效 KEY 绑定房间；错误 KEY 得 4010；转发后 `used_bytes` 增加信封字节；跨过配额发 4008 并拒绝新连接；重启后已用字节保持 | US-T06, T07 |
| `relay` CLI | `key create` 打印一次 `mmk_` KEY；`list` 无明文；`revoke` 后在线连接断开 | US-T08 |
| `plugin` transport | 缺省文件 → official + `DEFAULT_RELAY`；lan 时插件连 loopback、URI 连所选 IPv4；有设备时保存前走确认 | US-T01, T03, T09 |
| `mobile` 关闭码 | 4008 / 4009 / 4010 / 4011 映射到 PRD 第 7 节文案 | US-T11 |

## 3. 功能验收用例（`TC-T01` ~ `TC-T10`）

> 真实宿主写操作仅限 `Command Code Plan`。局域网用例必须真机同网。

| 用例编号 | 关联故事 | 验证环境 | 操作步骤与通过判据 |
| :--- | :--- | :--- | :--- |
| **TC-T01** | US-T01, T12 | 官方中继 `REQUIRE_KEY` 关闭 + 双端模拟器 | 全新插件无 `mobile-transport.json`。打开绑定页默认「官方服务器」，生成二维码主机为 `magpie.dwy520ryj.xin`。iOS / Android 扫码或粘贴后进入控制台，基线 TC-01 数据可见。 |
| **TC-T02** | US-T02, T06, T07 | 官方中继 `REQUIRE_KEY` 开启 + 已签发 KEY + 双端模拟器 | Mac 填写 KEY 后胶囊为官方且显示余量。扫码页无 KEY 框，有「将通过官方中继连接」。绑定成功。转发若干快照后余量下降。手机切换器副标题含「官方 · 余」。 |
| **TC-T03** | US-T07, T11 | 同上，配额改为很小（例如 64 KiB） | 保持手机在线直到断开。双方出现「流量已用尽」。刷新二维码无法再配对。签发新 KEY 并在 Mac 保存后可重新扫码。 |
| **TC-T04** | US-T06, T11 | 官方强制 KEY | 空 KEY、随机字符串、已吊销 KEY 分别保存。绑定页提示「KEY 无效」或「需要 KEY」。手机保持未绑定或离线，无明文 KEY 出现在 URI。 |
| **TC-T05** | US-T05 | 本机或实验 VPS 跑默认（无 KEY）relay + TLS | 绑定页选自建，填 `wss://<host>`，测活成功后保存。二维码 `relay` 为该 origin。双端模拟器配对后控制台可用。测活改成错误路径或关掉进程时保存失败，文案指向证书 /health。 |
| **TC-T06** | US-T03, T04 | **实体 Mac + iPhone + Android 同一 Wi-Fi** | 选局域网，确认列出的 IPv4 正确，保存后 Mac 胶囊含该 IP。系统允许入站。两台真机扫码进入控制台，改 CCP 主模型 1 秒内 Mac 可见。手机飞行模式改蜂窝后掉线，文案指向同一 Wi-Fi。 |
| **TC-T07** | US-T04 | 真机拒绝本地网络权限 | iOS 拒绝本地网络后配对失败，文案含去系统设置。Android 同等拒绝或无法访问私网 IP 时同样可执行。 |
| **TC-T08** | US-T09, T11 | 官方已配对的模拟器 | 绑定页改到自建或局域网并确认「更换并断开」。旧手机离线，提示更换连接方式后重扫。新二维码配对成功。取消确认则中继与设备列表不变。 |
| **TC-T09** | US-T08, T12 | 官方主机 | `key create --quota 1GiB` 得到 KEY；`key list` 见 `active` 与 0 已用；打开 `REQUIRE_KEY` 后旧无 KEY 插件连不上；`key revoke` 后在线用户掉线。关闭 `REQUIRE_KEY` 后无 KEY 插件能再连（回滚演练）。 |
| **TC-T10** | US-T10 | 同一手机绑定两种方式的两台记录（可用 Mock vault + 一条真连接） | 切换抽屉两行副标题分别为不同类型。官方行在用尽后变为「官方 · 流量已用尽」。 |

## 4. 页面视觉与交互核查清单（`UI-T01` ~ `UI-T08`）

- [ ] **UI-T01（`P-T1` 结构）**：连接方式卡片在步骤条上方，不遮挡二维码与设备列表。「设备绑定 ｜ Bot 管家」页签切换后二维码与管家状态各自保持。
- [ ] **UI-T02（`P-T1` 三种草稿）**：官方显示 KEY 框与余量条，隐藏 VPS / LAN 字段；自建显示地址与测活；局域网显示网卡列表、端口与四条同网说明。深浅色下对比度可读。
- [ ] **UI-T03（顶部胶囊）**：在线态与 PRD 第 7 节文案一致（官方含余量、局域网含 IP、自建含主机名）。离线时灰点 + 原因。
- [ ] **UI-T04（KEY 掩码）**：官方 KEY 输入为 password；`/api/status` 只返回 `hasOfficialKey`，响应体无完整 KEY。
- [ ] **UI-T05（`P-T2`）**：有效链接出现中继类型标签 `pair-relay-kind`；无 KEY 输入；原扫码 / 粘贴 / 绑定按钮可用。
- [ ] **UI-T06（`P-T3`）**：切换行 `mac-relay-*` 展示类型；顶栏名称不被副信息挤出；小屏 375pt 不与 Bot 入口重叠。
- [ ] **UI-T07（`P-T4` 文案）**：流量用尽、局域网不可达、VPS 不可达、换方式待重扫四条与 PRD 第 7 节逐字可核对。
- [ ] **UI-T08（确认框）**：已有设备时改方式必须确认；主按钮破坏性（更换并断开），次按钮取消；无设备时可直接保存。

## 5. 抓包与安全抽检

| 编号 | 操作 | 合格判据 |
| :--- | :--- | :--- |
| **SEC-T01** | 官方配对 URI 解码 | `relay` 仅为 `wss://magpie.dwy520ryj.xin`，无 `key` 参数 |
| **SEC-T02** | 官方 SQLite | 表中无 `mmk_` 明文，只有 hash |
| **SEC-T03** | 局域网抓包 | 业务帧仍为 envelope JSON（`iv`/`ct`），无快照明文 |
| **SEC-T04** | 插件日志 / 绑定页 HTML | 不含完整官方 KEY |
| **SEC-T05** | 对 `ws://example.com` 的配对链接 | 手机拒绝绑定，不发起明文公网连接 |

## 6. 签收单

- [ ] 第 2 节自动化门禁全部通过。
- [ ] `TC-T01`–`TC-T05`、`TC-T08`–`TC-T10` 在约定环境通过。
- [ ] `TC-T06`、`TC-T07` 在实体 Mac + 双端真机同一 Wi-Fi 通过。
- [ ] `UI-T01`–`UI-T08`、`SEC-T01`–`SEC-T05` 勾选。
- [ ] 官方部署：配额库路径已设；KEY 已发给需要走官方的用户；`REQUIRE_KEY` 的打开时间有记录。
- [ ] `docs/INSTALL.md` 与 `docs/OPERATIONS.md` 已补三种连接与签发说明。
- [ ] 基线 `docs/ACCEPTANCE.md` TC-01–TC-10 在官方模式回归通过。
