# Magpie Mac 端页面重构验收测试与交付标准（ACCEPTANCE v1.0）

| 属性 | 内容 |
| :--- | :--- |
| **项目模块** | `magpie-mobile` · Mac 端插件页面（`packages/plugin/page` & `packages/plugin/src/page.ts`） |
| **关联文档** | `docs/mac-page/PRD.md`（v1.0）· `docs/mac-page/DESIGN.md`（v1.0）· `docs/ACCEPTANCE.md`（v1.8） |
| **更新日期** | 2026-12-05 |

## 1. 验收范围与工程门禁

本期验收覆盖 Mac 端插件页面重构、深浅双色主题、多号池原地搜索下拉框及移动端下载二维码（Android APK / iOS TestFlight 邀请引导）四大块。

- **自动化门禁**：
  - `bun run typecheck` 通过（零类型错误）。
  - `bun test` 全部通过，包含新增 `packages/plugin/src/page.test.ts` 对 `GET /api/app-download`、主题注入与安全头的契约测试。
  - `git diff --check` 无空白/冲突残余。
- **安全与 CSP 红线**：
  - 响应头保持 `Content-Security-Policy` 严格限制（`default-src 'none'`、`img-src data:`），不引入外部脚本、外部字体 CDN 或外链图片。
  - `GET /api/app-download` 必须校验 `X-Magpie-Bridge` CSRF 头并拒绝非法 `Origin`；Android APK 地址仅接受 `https://` 协议，拒绝 `javascript:` 或 `http://` 明文公网链接。
- **零回归红线**：
  - 既有配对扫码、设备解绑、Bot 开关、模型保存、连接测速、巡检记录展示及 `403 SESSION_EXPIRED` 会话恢复全部保持正常。

## 2. 单元测试覆盖清单（`packages/plugin/src/page.test.ts`）

| 测试项 | 验收判据 |
| :--- | :--- |
| `GET /` 主题注入 | `?theme=dark`、`?theme=light`、无参数分别输出 `data-theme="dark"`、`light`、`auto`。 |
| `GET /api/app-download`（完整配置） | 配置有效 `https://` APK URL 时，返回 `android.available = true` 与有效 `data:image/png;base64,` 二维码；iOS 默认 `mode = "testflight_invite"` 且返回官方 TestFlight 二维码与申请文案。 |
| `GET /api/app-download`（默认 / 非法 URL 降级） | 未配置时返回官方最新版 APK 下载二维码。显式设为空或配置非法 URL 时返回 `android.available = false` 和 `android.qr = null`。 |
| `GET /api/app-download`（鉴权校验） | 缺失或错误的 `X-Magpie-Bridge` 返回 `403` 与 `SESSION_EXPIRED`。 |
| 既有接口回归 | `/api/status`、`/api/pair/create`、`/api/device/unbind`、`/api/bot/*` 既有断言全部通过。 |

## 3. 核心业务主流程验收矩阵（`TC-M01`～`TC-M08`）

| 编号 | 场景 | 操作步骤与通过判据 |
| :--- | :--- | :--- |
| **TC-M01** | 导航收敛与单栏网页表单 | 打开 Mac 插件页（窗口宽 `1280px` 与 `820px`）。左侧仅见 4 个一级导航项与底部中继状态胶囊；4 个视图主区均单栏居中（`<= 840px`），无 50/50 强分栏空卡片，无 `80px` 大图标平铺。 |
| **TC-M02** | 深浅双色主题适配 | 分别以 `?theme=dark`、`?theme=light` 打开页面，并点击顶栏主题切换按钮。两套主题下文字、边框、下拉浮层、状态胶囊与焦点光环均清晰可读，无白底白字或暗底黑字缺陷。 |
| **TC-M03** | 多模型 & 大号池极限搜索 | 构造 `100+` 模型与单供应商 `50+` 号池账号数据。打开主模型与号池下拉框：主页面高度不变；浮层高度 `<= 320px` 内滚动；输入关键词实时过滤；`↑ / ↓ / Enter / Esc` 键盘操作准确响应；号池首项固定为「由供应商号池自动分配（推荐）」。 |
| **TC-M04** | 模型切换联动与吸底保存闭环 | 在「模型与号池」修改主模型后，固定账号自动重置为自动分配；底部浮现吸底保存栏。点击「测试连接」在按钮旁显示延迟胶囊；点击「保存配置」调用 `api/bot/config` 成功后吸底栏收起且刷新页面值保持一致。 |
| **TC-M05** | 巡检开关与阈值同行联动 | 在「巡检与提醒」切换任意开关立即生效并给出行内反馈；修改「额度预警」等阈值触发吸底保存栏；输入越界值（如 `150%`）标红阻止提交；输入合法值保存成功。 |
| **TC-M06** | 巡检记录筛选与深链兼容 | 在「巡检记录」点击「全部 / 待处理 / 已处理 / 已恢复」胶囊正确过滤且数量准确；使用旧链接 `?view=fallback` 与 `?view=thresholds` 打开能自动落到新视图对应区块。 |
| **TC-M07** | Android 扫码直下 APK & 降级态 | 在「设备绑定」页的「获取手机 App」切至 `Android`：① 配置有效 HTTPS APK 地址时展示清晰二维码、版本号及「复制下载链接」，Android 手机扫码可直达下载；② 清空配置时展示降级文案且不显示无效二维码。 |
| **TC-M08** | iOS TestFlight 邀请引导与双码隔离 | 在「获取手机 App」切至 `iOS`：顶部明确显示「仅通过 TestFlight 邀请安装（暂未上架 App Store）」；左侧展示官方 TestFlight 二维码（iPhone 扫码直达 App Store TestFlight 页）；右侧 3 步指引完整；点击「复制申请文案」成功写入剪贴板（或降级展示选中框）。配对码与下载码分卡隔离、标题明确，无混淆。 |

## 4. UI 与交互细节核查清单

- [x] **控件尺寸**：输入框、下拉框、主按钮高度统一为 `36px`，不再出现 `56px–80px` 臃肿移动端块。
- [x] **轮询无干扰**：展开模型或号池下拉框输入关键词等待 `3` 秒以上（跨多次 `700ms` 轮询），浮层不意外关闭、输入内容不丢失。
- [x] **未保存保护**：编辑阈值或模型草稿后，刷新轮询不覆盖用户草稿；点击「放弃更改」准确回滚到已保存值。
- [x] **弹窗与解绑**：点击设备列表「解绑」正常弹出确认框，确认后设备从列表移除且焦点正确恢复。
- [x] **窄窗响应**：将窗口缩窄至 `680px` 时左侧导航平滑折叠为顶部栏，无横向滚动条、无文字重叠截断。

## 5. 交付记录模板（实现阶段填写）

- [x] `bun run typecheck` / `bun test` / `git diff --check` 执行通过（`tsc --noEmit` 0 错误；`bun test` 136 通过 / 0 失败 / 5 跳过，覆盖 `packages/plugin/src/page.test.ts` 主题注入、`/api/app-download` 契约、CSRF/Origin 校验、非法 URL 降级与既有回归）。
- [x] `TC-M01`～`TC-M08` 在隔离沙盒 + Chromium（Ego Browser，`1280px` / `820px` / `680px`，深浅双主题，107 模型 / 55 号池账号夹具）逐项验证：
  - `TC-M01` 通过（4 项左侧导航 + 中继胶囊、单栏居中 `<= 840px`、无 `.columns` 与 `80px` `.choice`）
  - `TC-M02` 通过（`?theme=dark` / `?theme=light` 与顶栏切换即时生效，文字/边框/浮层对比度清晰）
  - `TC-M03` 通过（107 模型 5 分组 + 55 号池首项固定自动分配；主页面 `scrollHeight` 不变、浮层 `309px`/`269px <= 320px/280px`、关键词实时过滤、`↑/↓/Enter/Esc` 正常、跨 `3.1s` 轮询不打断）
  - `TC-M04` 通过（切换模型重置固定账号、脏检查蓝框高亮、吸底保存栏、内联测连胶囊、放弃回滚与保存持久化）
  - `TC-M05` 通过（开关即时保存与行内状态、越界值 `150` 标红阻断、合法值 `85` 保存并跨刷新保持）
  - `TC-M06` 通过（全部/待处理/已处理/已恢复筛选与计数准确；`?view=fallback` 展开备用模型、`?view=thresholds` 定位至阈值区）
  - `TC-M07` 通过（有效 HTTPS APK 配置渲染 `data:image/png;base64,` 二维码、版本号/域名/文件名与复制按钮；清空配置降级提示且无无效二维码；注：未在物理 Android 真机扫码）
  - `TC-M08` 通过（iOS TestFlight 邀请横幅、官方 TestFlight 二维码、3 步指引与一键复制申请文案；配对码 `172px` 与下载码 `148px` 分卡隔离；注：未在物理 iPhone 真机扫码）
- [x] 第 4 节 UI 与交互核查清单全部勾选。
- [x] 同步更新 `README.md` 文档索引，纳入 `docs/mac-page/` 三份文档链接。
