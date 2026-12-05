# Magpie Mac 端重构与发布任务要求

请在当前仓库（`/Users/dongwenyu/orca/magpie-mobile`）全自主完成以下目标，自行阅读文档、规划拆解任务并执行，全程无需人工介入。

## 参考文档
- 需求与范围：`docs/mac-page/PRD.md`
- 视觉与技术设计：`docs/mac-page/DESIGN.md`
- 验收标准与门禁：`docs/mac-page/ACCEPTANCE.md`
- 安装与 iOS 发布参数：`docs/OPERATIONS.md`、`docs/IOS_RELEASE_CONFIG.md`

## 核心要求
1. **隔离开发**：基于主分支新开独立 `git worktree` 完成开发与测试，不污染主工作区。
2. **按文档落地与验收**：严格对照 `PRD.md`、`DESIGN.md` 实现 Mac 端网页表单重构（深浅双色主题、原地搜索多号池下拉框、移动端下载二维码含 Android APK 与 iOS TestFlight 邀请引导），补齐单测并同步更新 `README.md` 索引；按 `ACCEPTANCE.md` 完成全部自动化门禁与自验。
3. **合入与推送**：验收通过后合入主分支并 `push` 到远端，随后清理临时 `worktree` 与开发分支。
4. **本机 Mac 安装**：打包并在当前 Mac 的 Magpie 中完成本地安装与可用性确认。
5. **iOS 发布 TestFlight**：复用 `docs/IOS_RELEASE_CONFIG.md` 既有签名证书与 App Store Connect API Key，递增 `buildNumber` 后完成正式打包并上传至 TestFlight。

## 约束红线
- 不放宽插件页面的 `Content-Security-Policy`，不引入外部 CDN 或重型前端框架。
- 不新建或吊销既有 Apple 证书，不将 `.p8`、`.mobileprovision`、密钥或未使用的配对码提交到 Git 或打印到日志。
- 门禁未全部通过前不得合入主分支或上传 TestFlight。

## 最终交付输出
全部完成后输出一份简明结果：合入与推送的 commit hash、自动化与验收结论、本机 Mac 安装状态，以及 iOS TestFlight 版本号与上传结果。
