# Magpie-mobile 连接方式系统与页面详细设计（DESIGN v1.1）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · 连接方式（局域网 / 自建 VPS / 官方 KEY） |
| **关联文档** | `docs/transport/PRD.md`（v1.1）· `docs/transport/ACCEPTANCE.md`（v1.1）· `docs/DESIGN.md`（v1.8） |
| **技术栈选型** | 现有四包 Monorepo · Bun 内嵌 `startRelay` · SQLite 仅官方配额 · Expo ATS / 本地网络权限 |
| **更新日期** | 2026-12-04 |

## 1. 关键决策

| 决策 | 说明 |
| :--- | :--- |
| **一种协议，三个入口** | 继续用现有配对 URI 的 `relay`、房间认证和密文转发。三种方式只决定插件连哪台中继、二维码写什么地址。 |
| **模式选择只在 Mac** | 手机 vault 已按 Mac 存 `relay`。KEY、VPS URL、LAN 端口都在插件本机配置。 |
| **Mac 自连 loopback，二维码写局域网 IP** | 局域网模式下内嵌中继绑 `0.0.0.0`。插件 WSS 走 `ws://127.0.0.1:<port>`，避免本机选错网卡。 |
| **KEY 通过后才就绪** | 保留 Ed25519 challenge；强制模式下先完成身份与 KEY 校验，再发送原有 `relay.authenticated`。手机不提交 KEY。 |
| **只给官方进程加配额库** | 官方 CLI 按 `MAGPIE_RELAY_REQUIRE_KEY` 注入可选配额适配器；默认 `startRelay`、自建和 LAN 不计量。 |
| **换方式 = 重新配对** | `mode` 或二维码 `relay` 地址变化时确认切换，清旧手机授权及 OTP，重扫更新 vault；同地址换 KEY 只重连。 |
| **快照可选 `transport`** | `snapshotSchema` 为非 strict object，新增可选字段。旧客户端忽略该字段仍能解析。 |

本期以单 relay 进程和现有插件结构完成正常主流程；验收范围以 `ACCEPTANCE.md` 为准。保留必要校验与错误提示，不增加复杂恢复框架或专项异常验收。

## 2. 模块边界与数据流

```mermaid
flowchart LR
    subgraph Mac["macOS 插件"]
        Page["P-T1 绑定页"]
        Cfg["mobile-transport.json 0600"]
        Bridge["MobileBridge"]
        LanRelay["内嵌 startRelay 仅 LAN"]
        Page --> Cfg --> Bridge
        Bridge -->|"lan: ws://127.0.0.1"| LanRelay
        Bridge -->|"vps/official: 出站 WSS"| Remote
    end

    subgraph Official["magpie.dwy520ryj.xin"]
        Remote["Relay 进程"]
        Db["quota.sqlite KEY 哈希与字节"]
        Remote --> Db
    end

    subgraph Phone["iOS / Android"]
        QR["P-T2 扫码"]
        Vault["SecureStore relay per Mac"]
        UI["P-T3 类型与余量"]
        QR --> Vault --> UI
    end

    LanRelay -->|"ws://LAN-IP 密文转发"| Phone
    Remote -->|"wss 密文转发"| Phone
```

### 2.1 新增与修改文件

| 路径 | 职责 |
| :--- | :--- |
| `packages/protocol/src/wire.ts` | 放宽 `normalizeRelay`；新增 `relay.keyRequired` / `relay.useKey` / `relay.quota` / `relay.quotaExceeded`。 |
| `packages/protocol/src/state.ts` / `rpc.ts` | 全量快照及增量可选 `transport`；新增加密事件 `transport.rebindRequired`，现有业务 RPC 不变。 |
| `packages/relay/src/server.ts` | 保持默认无 KEY。可选 `quota` 适配器：校验 KEY、累加转发字节、超限关闭。 |
| `packages/relay/src/quota.ts` | SQLite 表、哈希比对、刷盘、签发/列出/吊销。 |
| `packages/relay/src/cli.ts` | `key create \| list \| revoke`；环境变量见第 6 节。 |
| `packages/plugin/src/transport.ts` | 读写 `mobile-transport.json`，探测 IPv4，启动/停止内嵌中继。 |
| `packages/plugin/src/index.ts` / `bridge.ts` | 管理连接与 LAN relay 生命周期；区分自连地址与二维码地址；收到 `keyRequired` 后提交 KEY，`authenticated` 后才就绪；同步配额。 |
| `packages/plugin/src/page.ts` / `page/` | `P-T1` 连接方式卡片、测活、确认切换。 |
| `apps/mobile/app.json` / `scripts/with-native-build.cjs` | iOS 本地网络权限和 ATS；更新 Android 实际生成的 release `networkSecurityConfig`。 |
| `apps/mobile/src/PairScreen.tsx` | 解析 URI 后展示中继类型标签。 |
| `apps/mobile/src/companion.ts` / `companionVault.ts` | 连接原因与重试策略；每台 Mac 的 relay 元数据；处理重新绑定通知。 |
| `apps/mobile/App.tsx` | 切换器副标题；按关闭原因展示 `P-T4` 文案。 |
| `packages/plugin/package.json` / `scripts/package-plugin.ts` | 内嵌 relay 的依赖与打包产物验证。 |
| `packages/relay/deploy/magpie-mobile-relay.service` | 为后续配额库运行准备持久化可写目录，不在本次部署生产。 |
| `docs/OPERATIONS.md` / `docs/INSTALL.md` | 实现阶段补签发、局域网权限与 VPS 部署说明。 |

## 3. 配置与身份落盘

插件配置文件：`~/.config/magpie/mobile-transport.json`，权限 `0600`，`fsync + rename` 原子写。

```typescript
type TransportMode = 'official' | 'vps' | 'lan';

interface TransportConfig {
  v: 1;
  mode: TransportMode;
  officialKey?: string;   // 仅本机；禁止写入二维码或日志
  vpsUrl?: string;        // wss://host[:port]
  lanPort: number;        // 默认 18787
  lanHost?: string;       // 用户选中的 IPv4
}
```

无配置文件且无旧 `relayUrl` 选项时：`mode = official`，中继为 `DEFAULT_RELAY`（`wss://magpie.dwy520ryj.xin`）。已有显式 `magpie.options.relayUrl` 时继续沿用，并按规范化地址推导展示类型；该选项只在无配置文件时作为后备。绑定页保存后以本文件为准。

解析后的运行时中继：

| mode | 插件自己连 | 写入二维码的 `relay` |
| :--- | :--- | :--- |
| `official` | `DEFAULT_RELAY` | 同左 |
| `vps` | `normalizeRelay(vpsUrl)` | 同左 |
| `lan` | `ws://127.0.0.1:${lanPort}` | `ws://${lanHost}:${lanPort}` |

运行时分别保留 `connectRelay` 与 `pairRelay`，避免 LAN 二维码误写 loopback。配置写入复用现有 `atomicWrite`；`officialKey` 不进入返回页面的配置对象。LAN 地址在启动及生成二维码时确认仍属于本机，失效时提示重新选择即可。

## 4. 协议扩展

### 4.1 `normalizeRelay`

允许：

1. `wss://` 任意主机，路径 `/`，无用户名密码、无 query/hash（现有规则）。
2. `ws://` 且主机为 `localhost` / `127.0.0.1` / `[::1]`（现有规则）。
3. **新增** `ws://` 且主机为 IPv4，并属于 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`，其余约束同 1。

本期局域网只支持 IPv4。公网 `ws://` 继续拒绝。

### 4.2 Mac 控制帧（仅官方、仅 Mac → 中继）

在 `macControlSchema` 增加：

```typescript
{ type: 'relay.useKey'; key: string } // 8–128 字符，可见 ASCII，禁止空白
```

两种就绪时序：

| 模式 | 时序 |
| :--- | :--- |
| 默认免 KEY（含自建、LAN） | 原有 challenge → `mac.authenticate` → `relay.authenticated`；无需额外响应，不计量。 |
| 官方强制 KEY | 原有 challenge → `mac.authenticate` 身份通过 → `relay.keyRequired` → `relay.useKey` → KEY 通过后建立可用房间 → `relay.authenticated` → `relay.quota`。 |

等待 KEY 时只保留当前连接的身份校验状态，不发布可用房间、不接收配对/设备授权/密文转发。8 秒内未提交有效 KEY 则以 4009 `key_required` 关闭；已提交但无效的 KEY 使用 4010，耗尽的 KEY 使用 4008。

插件只在 `official` 模式、连接官方 origin 且收到 `relay.keyRequired` 时发送已存 KEY。发布版官方 origin 固定为 `DEFAULT_RELAY`。原有 `relay.authenticated` 保持格式不变，继续作为设置 `connected=true`、同步手机授权和开放二维码的唯一就绪信号。免 KEY 模式不主动发送 KEY，也不等待 `relay.quota`。

官方测试夹具或测试构建可注入明确的测试官方 origin，插件与手机使用相同测试值识别官方模式，且只使用测试 KEY；不新增面向用户的官方地址配置。这样可在本机或实验中继验证完整 KEY 流程，无需操作生产。

局域网 / 自建进程不实现该帧，忽略或保持现有“未知控制帧丢弃”行为。

### 4.3 中继 → Mac 控制帧

在 `relayControlSchema` 增加：

```typescript
{ type: 'relay.keyRequired' }
{ type: 'relay.quota'; usedBytes: number; quotaBytes: number }
{ type: 'relay.quotaExceeded' }
```

`relay.quota` 在 KEY 绑定成功时发一次，之后每累计 1 MiB 或每 30 秒发一次。超限先发 `relay.quotaExceeded`，再以 WebSocket **4008** `quota_exceeded` 关闭该 KEY 下所有 Mac / 手机套接字。

### 4.4 快照可选字段

```typescript
transport: z.object({
  kind: z.enum(['lan', 'vps', 'official']),
  host: z.string().max(256),          // 展示用：IPv4、VPS 主机名或官方域名
  quota: z.object({
    usedBytes: z.number().int().min(0),
    quotaBytes: z.number().int().positive(),
  }).optional(),
}).optional()
```

手机用它渲染当前连接的 `P-T3`。旧客户端解析时丢弃未知字段。其他 Mac 的类型从已保存的 relay 元数据派生，不需要同时连接全部 Mac，见第 8.3 节。

### 4.5 关闭码

| 码 | reason | 含义 |
| :--- | :--- | :--- |
| 4008 | `quota_exceeded` | 官方流量用尽 |
| 4009 | `key_required` | 官方强制 KEY 但未绑定 |
| 4010 | `key_invalid` | KEY 不存在、哈希不匹配或已吊销 |
| 4011 | `key_revoked` | 运维吊销 |

Mac 与手机均读取 `onclose` 的关闭码，按 PRD 第 7 节映射文案。4008–4011 是需要用户处理的状态：保存原因并暂停自动重试，用户更新 KEY、手动重连或重新绑定后再连接；普通网络中断沿用现有重连。手机原因独立于快照保存，`onerror` 不提前清掉后续 `onclose` 处理器。

### 4.6 切换通知

新增加密业务事件 `{ method: 'transport.rebindRequired', params: {} }`。Mac 在确认切换、断开旧连接前通知当前在线手机；收到后手机断开旧会话并暂停自动重试，保留「换方式待重扫」状态和原 vault 记录，重扫时再替换。未收到通知的手机显示一般离线及有条件的重扫说明，不要求离线手机获知具体原因，不增加中继迁移目录或通知确认协议。

## 5. 局域网设计

1. `transport.ts` 在 `mode === 'lan'` 时调用 `startRelay({ hostname: '0.0.0.0', port: lanPort })`。端口被占用则在绑定页报错，不自动改端口（避免二维码与监听不一致）。
2. 探测 `os.networkInterfaces()`：过滤 internal、非 IPv4、非第 4.1 节私网范围。多地址时绑定页单选。
3. macOS 入站防火墙由系统弹窗处理；绑定页说明「请允许 Magpie 接受传入连接」。
4. 绑定页 HTTP 服务仍只监听 `127.0.0.1:45673`，供 Magpie WebView 使用，不暴露到局域网。

### 5.1 客户端本地网络

| 平台 | 配置 |
| :--- | :--- |
| iOS | `NSLocalNetworkUsageDescription` = `用于在同一 Wi-Fi 下直连你的 Mac。`；`NSAppTransportSecurity.NSAllowsLocalNetworking` = `true` |
| Android | 修改 `apps/mobile/scripts/with-native-build.cjs` 生成的 release `networkSecurityConfig`，使私网 HTTP/WS 能使用；仅修改 `app.json` 不够。应用发起请求前仍用 `normalizeRelay` 拒绝公网 `ws://`，不改成全局信任任意配对地址。 |

正常绑定包含 HTTP `POST /pair/claim` 和后续 WebSocket 两段，均需使用所选地址。权限与连接提示覆盖首次 HTTP 请求；系统允许权限后可继续或点击重试。真机环境不具备时按验收文档标记未测，不用模拟器结果替代真实权限验证。

## 6. 官方 KEY 与计量

`startRelay({ hostname, port, quota? })` 只接收显式配额适配器，不自行读取全局计费环境变量。官方 CLI 根据下列变量注入适配器；插件内嵌 LAN 和自建默认不注入。开关关闭时不创建配额库、不校验 KEY、不计量，已保存 KEY 留在 Mac，页面不显示余量。

| 变量 | 作用 |
| :--- | :--- |
| `MAGPIE_RELAY_REQUIRE_KEY` | 为 `1` / `true` 时强制 `relay.useKey` |
| `MAGPIE_RELAY_QUOTA_DB` | SQLite 路径，默认 `/var/lib/magpie-mobile-relay/quota.sqlite` |

### 6.1 表结构

```sql
CREATE TABLE keys (
  key_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  quota_bytes INTEGER NOT NULL,
  used_bytes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'exhausted')),
  label TEXT,
  created_at TEXT NOT NULL
);
```

KEY 格式：`mmk_` + 32 字节 base64url（43 字符），共约 47 字符。磁盘存 `sha256(key)` 的 hex。签发命令只在 stdout 打印一次明文。

### 6.2 计量规则

- 计数对象：通过校验且有在线目标的 WebSocket `EncryptedEnvelope`。对实际发送的 `JSON.stringify(envelope)` 计算 UTF-8 字节；双向均计，每次中继转发只计一次，不重复累加入站字节。
- Bun `send()` 返回非零表示已发送或已入队，记一次；返回 0 表示丢弃，不计。回压队列后续排空不重复计量。这里的成功指中继提交发送，不承诺对端应用已处理。参见 [Bun WebSocket 发送语义](https://bun.sh/docs/runtime/http/websockets#backpressure)。
- 不计：`/health`、`/pair/claim` 及其加密欢迎包、认证、presence 与其他控制帧。
- 单进程内同一 `key_id` 的所有房间共用累计值，每 2 秒或累计增加 1 MiB 刷盘，连接关闭及正常停服时再刷一次。刷盘只更新计数字段，不覆盖 CLI 写入的吊销状态。
- 剩余量大于 0 时允许发送完整一帧；该帧使 `used_bytes >= quota_bytes` 后，在当前帧处理内立即标记耗尽并落库，停止后续转发、通知并关闭该 KEY 下全部连接。最后一帧可以跨过配额，余量显示最低为 0；不按各房间分别提供宽限。
- 正常重启从 SQLite 恢复累计值；房间、OTP、业务密文仍只在内存。采用上述批量刷盘，不承诺异常停机时尚未刷盘的字节零损失，也不增加强杀/断电验收。

### 6.3 CLI

```sh
magpie-mobile-relay key create --quota 10GiB [--label "core-testers"]
magpie-mobile-relay key list
magpie-mobile-relay key revoke <key_id>
```

`quota` 接受整数字节或 `KiB` / `MiB` / `GiB` 后缀。`list` 输出 `key_id`、标签、已用/总量、状态，不输出明文 KEY。

`key` 子命令直接操作 `MAGPIE_RELAY_QUOTA_DB` 指定的同一库，不启动中继，也不依赖强制 KEY 开关已开启。`revoke` 写入 `revoked`；运行中的配额适配器每秒检查已连接 KEY 的状态，发现吊销立即关闭所有相关连接（4011），含空闲连接。正常运行下从吊销到断开不超过 1 秒，无需增加 IPC 或管理接口；配额耗尽仍按第 6.2 节在当前帧处理内立即生效。

### 6.4 后续运行准备

默认数据库目录需由服务模板提供：`StateDirectory=magpie-mobile-relay`、`StateDirectoryMode=0700`，保留既有 `DynamicUser`、`ProtectSystem`、`UMask=0077`。运维文档写清 CLI 与服务使用的相同库路径及访问权限，目录同时容纳 SQLite 附属文件。本次只提交模板和操作说明；生产启用另行安排，不自动部署或打开开关。

## 7. 自建 VPS

沿用 `packages/relay` 的中继实现。手动部署可用 `deploy/` 的 Nginx 模板，无需打开 `REQUIRE_KEY`。点勾保存时，绑定页自动测活：

```
GET https://<host>/health
→ { ok: true, service: "magpie-mobile-relay" }
```

`wss:` 对应 `https:`。超时 5 秒。测活通过后保存并重连 Bridge，返回本机完成这次 HTTPS 健康检查的毫秒数。检测失败保留填写的地址与当前连接。已授权设备的切换确认发生在测活前。

「如何配置」中的 Agent 安装分别选择 Magpie 供应商、该供应商的模型和本机 CLI。执行时使用单次配置，将所选模型的推理请求送到本机 Magpie 网关。所选 CLI 通过受限工具触发插件内置安装器。表单提交 IP 或域名以及供应商、模型和 CLI ID。SSH 沿用本机配置，要求可信主机指纹、密钥登录以及 root 或免密 sudo。安装器在支持 systemd 的 Debian、Ubuntu 和 CentOS 上建立独立 Docker 中继和 Caddy 代理。CentOS Stream 9/10 可自动安装 Docker，较旧 CentOS 需预装可运行的 Docker，使用公网 80/443；遇到已占用端口或不属于本安装器的同名服务会停止。域名需要正确的公网 DNS，裸 IP 需要公网地址，可用 Let's Encrypt 的短期证书。安装完成前会从本机复测 TLS 和 `/health`，地址回填后由用户保存连接。

| 本机绑定页 API | 请求 | 成功响应 |
| --- | --- | --- |
| `GET /api/relay-setup/catalog` | 无 | `{ providers: [{ id, name, models }], clis: [{ id, name }] }` |
| `POST /api/relay-setup/check` | `{ host }`，自动识别 IP 或域名 | `{ reachable: true }` |
| `POST /api/relay-setup/install` | 同上加 `providerId`、`model` 和 `cliId` | HTTP 202，`{ job }` |
| `GET /api/relay-setup/job` | 无 | `{ job }`，尚无任务时为 `null` |
| `POST /api/relay-setup/stop` | `{ id }` | `{ job }`，先显示正在终止，随后读回结果 |

接口复用绑定页的会话校验。同一宿主只运行一个安装任务，终端刷新后可恢复查看正在运行的任务。终止会关闭本次安装的 SSH 流，已完成的服务器变更保留。

## 8. 页面详细 UI 与控件映射

沿用绑定页现有 token 色、卡片圆角、主次按钮。连接方式卡片放在「设备绑定」页签内、步骤条上方。

### 8.1 `P-T1` Mac 绑定页

| 区域 | 控件与 `id` / `testID` | 交互 | 数据源 |
| :--- | :--- | :--- | :--- |
| 顶部胶囊 | `#relay` | 在线绿点 + 第 7 节 PRD 文案 | `GET /api/status` 的 `connected` / `transport` |
| 方式分段 | `#transport-mode` 三个按钮 `official` / `vps` / `lan` | 切换仅改草稿；字段内点勾保存才生效 | `transport.mode` |
| 官方 KEY | `#official-key` `type=password` | 显示为掩码；空则保留已存 KEY | `officialKey` 只回显是否已保存，不回显明文 |
| 官方余量 | `#official-quota` 进度条 | 只读；未计量时隐藏 | `status.transport.quota` |
| 自建地址 | `#vps-url` | 占位 `wss://` | `vpsUrl` |
| 自建测活 | `#vps-feedback` | 点勾后自动测活，显示结果和延迟 | 保存响应和中继状态 |
| 局域网地址 | `#lan-host` 单选 | 刷新网卡列表 | `os.networkInterfaces` |
| 局域网端口 | `#lan-port` | 默认 18787，范围 1024–65535 | `lanPort` |
| 同网说明 | `#lan-hint` | 只读四条约束 | 静态文案 |
| 保存 / 取消 | 字段内的勾与叉 | 方式或配对地址变化且有授权设备时先确认；仅换 KEY 不要求重扫 | `POST /api/transport` |
| 原二维码区 | 现有 `#qr` 等 | 中继未连上时禁用刷新 | 现有 `createPairing` |

`GET /api/status` 扩展：

```typescript
{
  connected: boolean;
  hostname: string;
  relay: string;          // 展示用主机名或 IP
  transport: {
    mode: TransportMode;
    host: string;
    vpsUrl?: string;
    lanHost?: string;
    lanPort: number;
    quota?: { usedBytes: number; quotaBytes: number };
    hasOfficialKey: boolean;
    lanHosts: string[];
  };
  issue: string;
  devices: ...;           // 现有
}
```

`POST /api/transport` 体为草稿配置；KEY 空值沿用已保存值，返回配置中的 KEY 信息只含 `hasOfficialKey`。`vpsUrl`、`lanHost`、`lanPort` 用于刷新后的回填。新增 API 沿用现有本机监听、Host/Origin 和 CSRF 校验。

保存时先校验地址、确认对应 VPS 测活或准备 LAN 监听，再写配置并提交切换；未保存成功保留原设置。已有的 400/409 和 `#message` 足够表达输入或端口问题，不新增恢复流程页面。

### 8.2 `P-T2` 手机扫码页

在「AES-256-GCM」胶囊下增加只读标签 `testID="pair-relay-kind"`。根据 `parsePairUri(link).relay`：

| 条件 | 标签 |
| :--- | :--- |
| 规范化后的 `relay` 等于官方 origin（发布版为 `DEFAULT_RELAY`） | `将通过官方中继连接` |
| `ws:` 且私网 IPv4 | `将通过局域网连接` |
| 其他 `wss:` | `将通过自建中继连接` |

相机识别和粘贴都先更新 `link`、停止扫描并展示标签，再通过现有「绑定 Mac」按钮提交；相机回调不再直接调用 `bind(data)`。链接无效时不展示标签。页面无 KEY 输入。

### 8.3 `P-T3` 顶栏与切换抽屉

| 区域 | `testID` | 展示 |
| :--- | :--- | :--- |
| 顶栏胶囊 | 现有 `mac-switcher` | 名称不变；无障碍标签追加中继类型 |
| 切换行副标题 | `mac-relay-${index}` | `局域网 · IP` / `自建 · host` / `官方`；当前在线官方连接有配额时追加余量 |
| 离线主文案 | 现有空状态 | 按 4.5 关闭码替换 `state.error` |

在 `PairedMac` 元数据中带上已有记录里的非敏感 `relay`，打开列表即可派生每台 Mac 的类型与主机。当前在线连接优先用快照 `transport`；未连接的其他 Mac 不显示实时余量，不为此建立后台多连接。

余量格式：`余 ${(Math.max(0, quotaBytes - usedBytes) / 1024**3).toFixed(1)} GiB`。已确认用尽时副标题为 `官方 · 流量已用尽`，主标题同步突出「流量已用尽」，说明去 Mac 更新 KEY 后手动重连；改变连接方式才需要重扫。

### 8.4 换方式确认

`#transport-confirm`：标题「更换连接方式？」；正文「已绑定的手机会离线，需要重新扫描新的二维码。」；主按钮「更换并断开」；次按钮「取消」。是否切换按 `mode` 或规范化后的 `pairRelay` 变化判断。

准备完成并保存成功后：通知当前在线手机 → 清除旧手机授权及当前 OTP → 停止旧连接/不再使用的 LAN relay → 连接新中继 → 就绪后生成新二维码。Mac 的 signingKey、exchangeKey、macId 保持不变；切回原中继也需要重新扫码，避免保留无用旧授权。

仅更新官方 KEY 时保留手机授权并重新认证；相同配置重复保存不重连。保持绑定页和 Bot 服务引用稳定，连接切换只更新传输相关对象、socket 和定时器。

## 9. 视觉原型

三张 SVG 用作布局示意；以本版控件与文案为准，统一 GiB 单位、同地址换 KEY 后重连说明，并保留两种 Mac 模式下相同的「设备绑定 ｜ Bot 管家」页签结构。

1. **官方模式：KEY 与余量条（`P-T1`）**

![Mac 绑定页官方 KEY](./mockups/10-mac-transport-official.svg)

2. **局域网模式：地址选择与同网说明（`P-T1`）**

![Mac 绑定页局域网](./mockups/11-mac-transport-lan.svg)

3. **手机切换器：中继类型、余量与用尽态（`P-T3` / `P-T4`）**

![手机中继状态](./mockups/12-mobile-relay-switcher.svg)

## 10. 实现顺序

1. 协议：`normalizeRelay` 私网规则、控制帧、快照 `transport`、单测。
2. 官方配额：SQLite + CLI + `REQUIRE_KEY` 适配器 + 超限关闭单测（不改默认 `startRelay` 行为）。
3. 插件：`mobile-transport.json`、内嵌 LAN relay、绑定页 `P-T1`、status API、切换与旧授权处理。
4. 客户端：原生网络配置、扫码预览、每台 Mac 元数据、关闭码与重新绑定通知。
5. 文档与交付：补 `OPERATIONS.md`、`INSTALL.md` 及服务模板；按 `ACCEPTANCE.md` 跑正常主流程，并验证插件打包产物可启动 LAN relay。

每阶段简报改了什么、如何验证、尚未验证的环境即可。生产发 KEY、开启 `REQUIRE_KEY` 与重新部署 `magpie.dwy520ryj.xin` 不属于本次开发完成要求，不自动执行。

## 11. 实现与验收边界

- 本次验收覆盖三种连接、官方配额生命周期、切换重扫、CLI 和正常页面展示；不增加弱网、故障注入、并发压测或全量异常回归。
- 配额库或配置读写报错沿用正常错误处理，不静默降级为免 KEY；无需新增多实例计费、复杂补偿或自动恢复系统。
- LAN 真机同网环境缺失时如实标记未测，继续完成可验证部分。生产启用前再补真实设备验证。

