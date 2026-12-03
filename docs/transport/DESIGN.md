# Magpie-mobile 连接方式系统与页面详细设计（DESIGN v1.0）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · 连接方式（局域网 / 自建 VPS / 官方 KEY） |
| **关联文档** | `docs/transport/PRD.md`（v1.0）· `docs/transport/ACCEPTANCE.md`（v1.0）· `docs/DESIGN.md`（v1.8） |
| **技术栈选型** | 现有四包 Monorepo · Bun 内嵌 `startRelay` · SQLite 仅官方配额 · Expo ATS / 本地网络权限 |
| **更新日期** | 2026-12-03 |

## 1. 关键决策

| 决策 | 说明 |
| :--- | :--- |
| **一种协议，三个入口** | 继续用现有配对 URI 的 `relay`、房间认证和密文转发。三种方式只决定插件连哪台中继、二维码写什么地址。 |
| **模式选择只在 Mac** | 手机 vault 已按 Mac 存 `relay`。KEY、VPS URL、LAN 端口都在插件本机配置。 |
| **Mac 自连 loopback，二维码写局域网 IP** | 局域网模式下内嵌中继绑 `0.0.0.0`。插件 WSS 走 `ws://127.0.0.1:<port>`，避免本机选错网卡。 |
| **官方 KEY 在认证之后绑定房间** | 保留现有 Ed25519 challenge。`REQUIRE_KEY=1` 时，Mac 再发 `relay.useKey`。手机协议不增加字段。 |
| **只给官方进程加配额库** | 自建 / 局域网继续跑现在的无状态 `startRelay`。官方部署打开 `MAGPIE_RELAY_REQUIRE_KEY` 与 SQLite。 |
| **换方式 = 重新配对** | 不迁移 vault 里的旧 `relay`。绑定页在已有设备时弹出确认。 |
| **快照可选 `transport`** | `snapshotSchema` 为非 strict object，新增可选字段。旧客户端忽略该字段仍能解析。 |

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
| `packages/protocol/src/wire.ts` | 放宽 `normalizeRelay`；新增 `relay.useKey` / `relay.quota` / `relay.quotaExceeded`；可选 `transport` 快照字段。 |
| `packages/relay/src/server.ts` | 保持默认无 KEY。可选 `quota` 适配器：校验 KEY、累加转发字节、超限关闭。 |
| `packages/relay/src/quota.ts` | SQLite 表、哈希比对、刷盘、签发/列出/吊销。 |
| `packages/relay/src/cli.ts` | `key create \| list \| revoke`；环境变量见第 6 节。 |
| `packages/plugin/src/transport.ts` | 读写 `mobile-transport.json`，探测 IPv4，启动/停止内嵌中继。 |
| `packages/plugin/src/bridge.ts` | 按配置选择 `relay` URL；官方模式在 `relay.authenticated` 后发 `useKey`；把配额写入 status 与快照。 |
| `packages/plugin/src/page.ts` / `page/` | `P-T1` 连接方式卡片、测活、确认切换。 |
| `apps/mobile/app.json` | iOS `NSLocalNetworkUsageDescription`、`NSAllowsLocalNetworking`；Android 私网明文。 |
| `apps/mobile/src/PairScreen.tsx` | 解析 URI 后展示中继类型标签。 |
| `apps/mobile/App.tsx` | 切换器副标题；按关闭原因展示 `P-T4` 文案。 |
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

缺省文件时：`mode = official`，中继 `DEFAULT_RELAY`（`wss://magpie.dwy520ryj.xin`），与现网一致。`package.json` 的 `magpie.options.relayUrl` 只作为无配置文件时的后备，绑定页保存后以本文件为准。

解析后的运行时中继：

| mode | 插件自己连 | 写入二维码的 `relay` |
| :--- | :--- | :--- |
| `official` | `DEFAULT_RELAY` | 同左 |
| `vps` | `normalizeRelay(vpsUrl)` | 同左 |
| `lan` | `ws://127.0.0.1:${lanPort}` | `ws://${lanHost}:${lanPort}` |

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

时序：现有 `mac.authenticate` 成功并收到 `relay.authenticated` 之后立刻发送。`REQUIRE_KEY=1` 且 8 秒内未绑定有效 KEY，中继关闭连接，原因 `key_required`。

局域网 / 自建进程不实现该帧，忽略或保持现有“未知控制帧丢弃”行为。

### 4.3 中继 → Mac 控制帧

在 `relayControlSchema` 增加：

```typescript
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

手机用它渲染 `P-T3`。旧客户端解析时丢弃未知字段。

### 4.5 关闭码

| 码 | reason | 含义 |
| :--- | :--- | :--- |
| 4008 | `quota_exceeded` | 官方流量用尽 |
| 4009 | `key_required` | 官方强制 KEY 但未绑定 |
| 4010 | `key_invalid` | KEY 不存在、哈希不匹配或已吊销 |
| 4011 | `key_revoked` | 运维吊销 |

手机 `onclose` 按码映射 `P-T4` 文案；无法识别时保持现有「Mac 暂未连接」。

## 5. 局域网设计

1. `transport.ts` 在 `mode === 'lan'` 时调用 `startRelay({ hostname: '0.0.0.0', port: lanPort })`。端口被占用则在绑定页报错，不自动改端口（避免二维码与监听不一致）。
2. 探测 `os.networkInterfaces()`：过滤 internal、非 IPv4、非第 4.1 节私网范围。多地址时绑定页单选。
3. macOS 入站防火墙由系统弹窗处理；绑定页说明「请允许 Magpie 接受传入连接」。
4. 绑定页 HTTP 服务仍只监听 `127.0.0.1:45673`，供 Magpie WebView 使用，不暴露到局域网。

### 5.1 客户端本地网络

| 平台 | 配置 |
| :--- | :--- |
| iOS | `NSLocalNetworkUsageDescription` = `用于在同一 Wi-Fi 下直连你的 Mac。`；`NSAppTransportSecurity.NSAllowsLocalNetworking` = `true` |
| Android | 应用仅对通过 `normalizeRelay` 的地址发起明文 `ws://`。因系统 `domain-config` 无法按 CIDR 放行 IP，使用 `networkSecurityConfig` 允许明文，连接前仍由协议层拒绝公网 `ws://` |

## 6. 官方 KEY 与计量

仅当进程环境满足以下条件时启用配额适配器：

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

- 计数对象：成功转发的 `EncryptedEnvelope` 文本帧，`usedBytes += Buffer.byteLength(raw, 'utf8')`。
- 不计：`/health`、`/pair/claim`、认证与 presence 等控制帧。
- 内存累加，每 2 秒或每 1 MiB `UPDATE keys SET used_bytes`；连接关闭时再刷一次。
- `used_bytes >= quota_bytes` 时 `status = 'exhausted'`，广播 `relay.quotaExceeded`，关闭该 `key_id` 下全部套接字。
- 重启进程后从数据库恢复 `used_bytes`，房间表仍只在内存。

### 6.3 CLI

```sh
magpie-mobile-relay key create --quota 10GiB [--label "core-testers"]
magpie-mobile-relay key list
magpie-mobile-relay key revoke <key_id>
```

`quota` 接受整数字节或 `KiB` / `MiB` / `GiB` 后缀。`list` 输出 `key_id`、标签、已用/总量、状态，不输出明文 KEY。

## 7. 自建 VPS

沿用 `packages/relay` 现有二进制与 `deploy/` Nginx 模板，**不**打开 `REQUIRE_KEY`。绑定页测活：

```
GET https://<host>/health
→ { ok: true, service: "magpie-mobile-relay" }
```

`wss:` 对应 `https:`。超时 5 秒。测活通过后才允许保存并重连 Bridge。

## 8. 页面详细 UI 与控件映射

沿用绑定页现有 token 色、卡片圆角、主次按钮。连接方式卡片放在「设备绑定」页签内、步骤条上方。

### 8.1 `P-T1` Mac 绑定页

| 区域 | 控件与 `id` / `testID` | 交互 | 数据源 |
| :--- | :--- | :--- | :--- |
| 顶部胶囊 | `#relay` | 在线绿点 + 第 7 节 PRD 文案 | `GET /api/status` 的 `connected` / `transport` |
| 方式分段 | `#transport-mode` 三个按钮 `official` / `vps` / `lan` | 切换仅改草稿；点「保存连接方式」才生效 | `transport.mode` |
| 官方 KEY | `#official-key` `type=password` | 显示为掩码；空则保留已存 KEY | `officialKey` 只回显是否已保存，不回显明文 |
| 官方余量 | `#official-quota` 进度条 | 只读 | `status.quota` |
| 自建地址 | `#vps-url` | 占位 `wss://` | `vpsUrl` |
| 自建测活 | `#vps-probe` | 调 `POST /api/transport/probe` | `/health` 结果 |
| 局域网地址 | `#lan-host` 单选 | 刷新网卡列表 | `os.networkInterfaces` |
| 局域网端口 | `#lan-port` | 默认 18787，范围 1024–65535 | `lanPort` |
| 同网说明 | `#lan-hint` | 只读四条约束 | 静态文案 |
| 保存 | `#transport-save` | 有已授权设备时先 `#transport-confirm` | `POST /api/transport` |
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
    quota?: { usedBytes: number; quotaBytes: number };
    hasOfficialKey: boolean;
    lanHosts: string[];
  };
  issue: string;
  devices: ...;           // 现有
}
```

`POST /api/transport` 体为草稿配置。服务端 `normalizeRelay` 失败或局域网端口占用时返回 400/409，页面写入 `#message`。

### 8.2 `P-T2` 手机扫码页

在「AES-256-GCM」胶囊下增加只读标签 `testID="pair-relay-kind"`。根据 `parsePairUri(link).relay`：

| 条件 | 标签 |
| :--- | :--- |
| 主机等于官方域名 | `将通过官方中继连接` |
| `ws:` 且私网 IPv4 | `将通过局域网连接` |
| 其他 `wss:` | `将通过自建中继连接` |

链接无效时不展示该标签。页面无 KEY 输入。

### 8.3 `P-T3` 顶栏与切换抽屉

| 区域 | `testID` | 展示 |
| :--- | :--- | :--- |
| 顶栏胶囊 | 现有 `mac-switcher` | 名称不变；无障碍标签追加中继类型 |
| 切换行副标题 | `mac-relay-${index}` | `局域网 · IP` / `自建 · host` / `官方 · 余 x.x GB` |
| 离线主文案 | 现有空状态 | 按 4.5 关闭码替换 `state.error` |

余量格式：`余 ${bytes/1024**3}`，保留 1 位小数，单位 `GB`。用尽时副标题 `官方 · 流量已用尽`。

### 8.4 换方式确认

`#transport-confirm`：标题「更换连接方式？」；正文「已绑定的手机会离线，需要重新扫描新的二维码。」；主按钮「更换并断开」；次按钮「取消」。确认后写入配置、重连 Bridge、清空当前 OTP 二维码。

## 9. 视觉原型

1. **官方模式：KEY 与余量条（`P-T1`）**

![Mac 绑定页官方 KEY](./mockups/10-mac-transport-official.svg)

2. **局域网模式：地址选择与同网说明（`P-T1`）**

![Mac 绑定页局域网](./mockups/11-mac-transport-lan.svg)

3. **手机切换器：中继类型、余量与用尽态（`P-T3` / `P-T4`）**

![手机中继状态](./mockups/12-mobile-relay-switcher.svg)

## 10. 实现顺序

1. 协议：`normalizeRelay` 私网规则、控制帧、快照 `transport`、单测。
2. 官方配额：SQLite + CLI + `REQUIRE_KEY` 适配器 + 超限关闭单测（不改默认 `startRelay` 行为）。
3. 插件：`transport.json`、内嵌 LAN relay、绑定页 `P-T1`、status API。
4. 客户端：权限、扫码标签、切换器副标题、关闭码文案。
5. 文档：`OPERATIONS.md` 签发与开关；`INSTALL.md` 三种连接说明。
6. 官方部署：写入配额库路径、先发 KEY，再打开 `REQUIRE_KEY`。

## 11. 风险与回滚

| 风险 | 处理 |
| :--- | :--- |
| 现网用户突然要 KEY | 默认 `REQUIRE_KEY` 关闭；与插件发版一起再打开。 |
| 公司 Wi-Fi AP 隔离 | 文案说明；用户改 VPS 或官方。 |
| iOS 模拟器局域网 | 验收用真机同一 Wi-Fi；模拟器只测官方 / 本机 loopback。 |
| 实时 trace 500ms 推流耗流量 | 官方套餐按密文带宽定价；绑定页展示余量。 |
| 配额库故障 | 官方进程拒绝新的 `useKey` 并记错误；不回退成免 KEY。 |
