# Magpie Mac 端页面重构与深浅双色设计文档（DESIGN v1.0）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · Mac 端插件页面（`packages/plugin/page` & `packages/plugin/src/page.ts`） |
| **关联文档** | `docs/mac-page/PRD.md`（v1.0）· `docs/mac-page/ACCEPTANCE.md`（v1.0）· `docs/DESIGN.md`（v1.8） |
| **更新日期** | 2026-12-05 |

## 1. 设计方向：科技现代风 × 桌面网页表单

整体视觉定调为 **「克制的开发者控制台（Linear / Vercel / Raycast 风格）」**，兼顾 macOS 原生清爽感与现代科技质感：

1. **去卡片堆砌，回归结构化表单**：用 `1px` 细描边区块 + 标准横排表单行（左 `160px` 标签，右 `36px` 控件）取代 `80px` 移动端大按钮卡片。
2. **微光与克制强调**：界面 90% 以上保持中性冷灰/深石板色阶，仅在主按钮、焦点环、当前激活态与状态胶囊上使用冷蓝色（`#3B82F6` / `#2563EB`）与语义微光（在线绿、冷却琥珀、错误红）。
3. **数据感排版**：数字、延迟（`142 ms`）、百分比、版本号、时间戳统一启用 `font-variant-numeric: tabular-nums` 或等宽字体，扫描对齐更利落。
4. **完整深浅双色体系**：基于 CSS Custom Properties + `data-theme="dark" | "light" | "auto"` 与 `prefers-color-scheme` 双轨映射，确保在暗色开发环境和浅色 macOS 桌面下都具备高可读性。

## 2. 深色 / 浅色双主题 Design Tokens

| Token 名称 | 浅色模式（Light） | 深色模式（Dark） | 用途说明 |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#F8FAFC` | `#0B101B` | 页面底层画布 |
| `--bg-sidebar` | `#F1F5F9` | `#0F1624` | 左侧 `200px` 固定导航栏 |
| `--bg-surface` | `#FFFFFF` | `#111827` | 表单区块与主卡片底色 |
| `--bg-elevated` | `#FFFFFF` | `#172033` | Combobox 下拉浮层、弹窗、吸底保存栏 |
| `--bg-control` | `#F8FAFC` | `#0D1422` | 输入框、下拉触发器底色 |
| `--bg-hover` | `#F1F5F9` | `#1E293B` | 列表行 / 下拉项悬停底色 |
| `--border-subtle` | `#E2E8F0` | `rgba(148, 163, 184, 0.16)` | 卡片、分割线 `1px` 细边框 |
| `--border-strong` | `#CBD5E1` | `rgba(148, 163, 184, 0.28)` | 控件边框、按钮次级边框 |
| `--text-primary` | `#0F172A` | `#F1F5F9` | 标题、正文、表单值 |
| `--text-secondary` | `#475569` | `#94A3B8` | 表单标签、辅助说明 |
| `--text-muted` | `#64748B` | `#64748B` | 占位符、次要时间戳 |
| `--accent` | `#2563EB` | `#3B82F6` | 主按钮、激活边框、选中态 |
| `--accent-soft` | `rgba(37, 99, 235, 0.10)` | `rgba(59, 130, 246, 0.16)` | 激活胶囊、选中行微光底色 |
| `--accent-ring` | `rgba(37, 99, 235, 0.22)` | `rgba(59, 130, 246, 0.30)` | 控件 `:focus-visible` 科技微光外环 |
| `--ok` / `--ok-bg` | `#059669` / `#ECFDF5` | `#34D399` / `rgba(16, 185, 129, 0.14)` | 中继在线、设备在线、测试连接成功 |
| `--warn` / `--warn-bg` | `#D97706` / `#FFFBEB` | `#FBBF24` / `rgba(245, 158, 11, 0.14)` | 冷却中、未保存变更、TestFlight 邀请提示 |
| `--err` / `--err-bg` | `#DC2626` / `#FEF2F2` | `#F87171` / `rgba(239, 68, 68, 0.14)` | 测连失败、输入非法、危险操作 |

### 尺寸与排版规范

| 参数 | 旧版（`page.css`） | 新版设计规范 |
| :--- | :--- | :--- |
| 正文字号 / 行高 | `17px` / `1.5` | `13.5px` / `1.5` |
| 页面标题 `h1` | `27px–36px` | `18px`（`font-weight: 600`） |
| 区块标题 `h2` | `21px` | `14.5px`（`font-weight: 600`） |
| 标准控件高度（input / select / button） | `56px–58px` | `36px`（小按钮 `30px`） |
| 列表/号池单行高度 | `80px`（`.choice`） | `36px`（号池选项）/ `48px`（设备与记录行） |
| 卡片圆角 / 控件圆角 | `22px` / `14px` | `12px` / `8px` |
| 主内容区布局 | 强制 50/50 `.columns` | 单栏居中 `max-width: 840px`，`padding: 24px 32px 88px` |

## 3. 页面布局与组件详细设计

### 3.1 全局框架（Shell）
* **左侧导航（`200px` 固定宽，`< 760px` 窄窗折叠为顶部水平分段栏）**：
  * 顶部：Magpie 极简图标 + `Magpie` 标题 + 本机 `hostname` 小字。
  * 中部 4 个一级导航项：`设备绑定`、`模型与号池`、`巡检与提醒`、`巡检记录`（高度 `36px`，激活态采用 `--accent-soft` 底色 + 左侧 `2px` 指示条）。
  * 底部：常驻中继状态胶囊（绿点「中继已连接」/ 琥珀点「等待中继」），悬浮显示中继域名。
* **顶部工具栏（`48px` 高）**：
  * 左侧：当前视图标题 + 极简说明。
  * 右侧：深色 / 浅色主题切换按钮（图标 + Tooltip，默认跟随宿主 `data-theme`，点击可在 `light` / `dark` 间即时切换）。

### 3.2 `P-M1` 设备绑定 + 获取手机 App（新增下载二维码模块）

主区按自上而下 3 张单栏表单卡组织，彻底区分「配对码」与「下载码」：

1. **卡片 1：扫码绑定这台 Mac（主操作区）**
   * 横向融合布局（非 50/50 双卡）：左侧 `172×172` 配对二维码容器 + 底部细进度条与剩余时间文案（`剩余 4 分 32 秒 · 一次性有效`）；右侧为 3 行紧凑步骤（打开 App → 扫描配对码 → 开始加密同步）+ 同行操作按钮（「刷新配对码」「复制配对链接」）。
2. **卡片 2：获取 Magpie Mobile 手机端（新增下载引导模块）**
   * 卡片右上角内置双平台分段切换器（Segmented Control）：`Android · 扫码下载 APK` ｜ `iOS · TestFlight 内测`。
   * **Android 视图**：
     * 左侧：`148×148` 静态二维码（由后端根据 APK URL 生成 Data URL），下方标注 `Android 签名 APK · v1.2.0`。
     * 右侧：下载地址摘要（只读域名与文件名）、安装提示（「扫码用浏览器下载，若系统提示允许安装未知来源，仅对本次浏览器开启即可」）、操作按钮（「复制下载链接」）。
     * **未配置降级态**：当后端返回 `android.available === false` 时，不展示二维码，显示信息条「暂未配置在线 APK 下载链接，请联系发布者领取签名安装包 `magpie-mobile-release.apk`」。
   * **iOS（TestFlight 邀请制）视图**：
     * 顶部显性状态条（琥珀-蓝提示条）：**「当前仅支持 TestFlight 邀请安装（暂未上架 App Store）— 需由发布者将你的 Apple ID 加入测试组」**。
     * 左侧：`148×148` 二维码，明确标注 **「扫码安装苹果官方 TestFlight」**（指向苹果官方 TestFlight App Store 页面 `https://apps.apple.com/app/testflight/id899247664`）。
     * 右侧 3 步紧凑指引：
       1. **安装 TestFlight**：用 iPhone 相机扫描左侧二维码，从 App Store 安装苹果官方 TestFlight。
       2. **联系发布者开通邀请**：将你的 **Apple ID 邮箱** 发给发布者（若配置了 `ios.contactHint` 则直接显示联系方式），等待加入 `Core Testers` 测试组；下方提供 **「复制申请文案」** 按钮（一键复制：`你好，我想申请 Magpie Mobile iOS TestFlight 邀请，我的 Apple ID 邮箱是：`）。
       3. **接受邀请并绑定**：在邮件或 TestFlight 中接受邀请并安装 Magpie Mobile，随后扫描本页上方「配对二维码」绑定这台 Mac。
     * *扩展预留*：若后续开启 TestFlight 公开链接或 App Store 上架，后端配置 `ios.publicUrl` 后自动将二维码切换为直达安装链接并更新状态标签为「扫码直接安装」，无需改写前端结构。
3. **卡片 3：已授权移动设备**
   * 全宽紧凑表格风格列表（每行 `48px`）：设备图标 + 设备名 + 状态圆点胶囊（在线 / 离线）+ 上次活跃等宽时间 + 右侧幽灵按钮「解绑」（点击沿用现有 `<dialog id="confirm">` 二次确认）。

### 3.3 `P-M2` 模型与号池（核心表单重构）

单栏表单包含两张区块卡：**主模型与号池**（默认展开）与 **备用模型与号池**（若未配置可默认折叠为单行摘要，点击展开）：

* **标准横排表单行**：左侧 `160px` 字段名 + 辅助说明，右侧 `1fr` 控件区。
* **自定义 Searchable Combobox 组件（`createCombobox`）**：
  * **触发器**：`36px` 高按钮模拟输入框，展示当前值 + 供应商/状态标签 + 右侧清除按钮 `×` 与下拉箭头 `▾`。
  * **浮层（Popover）**：绝对定位紧贴触发器下方，宽度与触发器对齐，圆角 `10px`，阴影 + `1px` 边框。
    * 顶部固定搜索栏（`34px` 输入框，展开时自动 `focus()`，支持空格多关键词匹配）。
    * 中部滚动列表（`max-height: 280px; overflow-y: auto`）：
      * 模型列表：按供应商名称分组（`sticky` 分组小标题 `11.5px`），每行 `36px` 展示模型短名 + 右侧完整 ID 淡色辅助 + 选中勾号。
      * 号池账号列表：首项固定置顶「由供应商号池自动分配」+ `推荐` 胶囊；下方每行 `36px` 展示账号名 + 可用状态标识，支持 50+ 账号秒级检索。
  * **键盘交互**：`ArrowDown` / `ArrowUp` 移动高亮项并 `scrollIntoView({ block: 'nearest' })`，`Enter` 确认，`Escape` 或点击外部关闭并恢复焦点。
* **内联测试连接行**：区块底部放置「测试连接」次级按钮，调用 `api/bot/self-test` 后在按钮右侧直接渲染等宽状态胶囊（`连接正常 · 142 ms` 或 `测试失败：原因摘要`）。
* **吸底保存栏（Sticky Footer Bar）**：固定于主内容区底部，仅当主/备用模型草稿非空（`drafts.size > 0`）或阈值有未保存修改时平滑滑入显示，提供变更计数、「放弃更改」与主按钮「保存配置」。

### 3.4 `P-M3` 巡检与提醒 & `P-M4` 巡检记录
* **巡检与提醒**：顶部「开启巡检」总开关卡；下方单栏分组表单将 6 条规则（席位冷却、额度预警、窗口临近重置、登录及重置卡到期、漏签与签到失败、Mac 系统通知）与 5 个阈值输入框直接关联排版（相关规则开启时对应阈值输入同行可见，关闭时置灰但保留值），开关即时保存，阈值输入统一走吸底保存栏。
* **巡检记录**：顶部 4 个筛选胶囊（`全部` / `待处理` / `已处理` / `已恢复`）带实时数字徽标；下方全宽列表每行展示级别色点、分类胶囊、标题、摘要、账号标签与右对齐等宽时间。

## 4. 后端接口与配置扩展（`packages/plugin/src/page.ts`）

现有 `api/status`、`api/pair/create`、`api/device/unbind`、`api/bot/*` **全部保持不变**，仅新增 1 个只读接口提供移动端下载二维码与配置元数据：

### `GET /api/app-download`
* **鉴权与安全**：沿用 `X-Magpie-Bridge` CSRF 头与同源校验；二维码由后端 `QRCode.toDataURL(url, { width: 200, margin: 2, errorCorrectionLevel: 'M' })` 生成 Data URL，严格满足 `img-src data:` CSP。
* **配置来源（环境变量 / 插件配置项，均可选）**：
  * `MAGPIE_MOBILE_APK_URL`：Android 签名 APK 下载地址（仅允许 `https://`，未配置则 `android.available = false`）。
  * `MAGPIE_MOBILE_APP_VERSION`：展示版本号（默认读取插件版本或 `1.2.0`）。
  * `MAGPIE_MOBILE_IOS_PUBLIC_URL`：可选，未来 TestFlight 公开链接或 App Store 地址；未配置时自动进入「邀请制模式」，二维码指向苹果官方 TestFlight（`https://apps.apple.com/app/testflight/id899247664`）。
  * `MAGPIE_MOBILE_TF_CONTACT`：可选，发布者联系方式/邀请说明（默认：`联系发布者提供你的 Apple ID 邮箱，加入 Core Testers 测试组`）。
* **响应字段定义**：

| 字段路径 | 类型 | 说明 |
| :--- | :--- | :--- |
| `version` | `string` | 当前展示的移动端版本号（如 `1.2.0`） |
| `android.available` | `boolean` | 是否已配置有效的 HTTPS APK 下载链接 |
| `android.url` | `string \| null` | 签名 APK 下载地址（未配置时为 `null`） |
| `android.qr` | `string \| null` | 后端生成的 PNG Data URL 二维码 |
| `android.filename` | `string \| null` | 从 URL 提取的展示文件名（如 `magpie-mobile-release.apk`） |
| `ios.mode` | `"testflight_invite" \| "public_link"` | iOS 分发模式；当前默认为 `"testflight_invite"` |
| `ios.testflightAppUrl` | `string` | 苹果官方 TestFlight 下载地址 |
| `ios.publicUrl` | `string \| null` | 预留的公开链接（App Store 或 TestFlight 公开链接） |
| `ios.qr` | `string` | 后端生成的 PNG Data URL 二维码（邀请模式指向官方 TestFlight，公开模式指向 `publicUrl`） |
| `ios.contactHint` | `string` | 邀请联系提示文案 |
| `ios.requestTemplate` | `string` | 一键复制的申请邀请模板文案 |

## 5. 状态保真与轮询防冲突机制

1. **Combobox 打开态保护**：`renderBot()` 在 `700ms` 轮询中仅当 `models` 目录签名（`modelCatalogKey`）发生变化时才重建下拉候选数据；若某 Combobox 处于展开状态，仅静默更新候选列表并保留当前搜索框文本、滚动位置与焦点。
2. **草稿优先原则**：`drafts` 与 `thresholdEdits` 中的未保存值永远优先于轮询返回的 `botState`，避免输入到一半被后端快照覆盖。
3. **一次性拉取下载信息**：`GET /api/app-download` 仅在页面首次加载时请求一次并缓存在内存中，不进入 `1500ms` 轮询循环，零额外开销。
