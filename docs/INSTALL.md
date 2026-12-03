# 安装 Magpie Mobile

Magpie Mobile 由 Mac 上的 Magpie 插件和手机 App 组成。电脑端从公开 npm 安装，手机端请联系发给你这份说明的发布者领取。

## Mac 端 · 安装插件

1. 安装并打开 macOS 版 Magpie。终端运行 `magpie status`，确认网关正在运行。 [Magpie 官网](https://usemagpie.ai/)
2. 在终端运行下面的命令，Magpie 会从 npm 下载并启用插件。无需源码、ZIP 或手动运行 `npm install`。

   ```sh
   magpie plugin add npm:magpie-plugin-mobile
   ```

3. 运行 `magpie plugin list`，确认「移动端绑定」已启用。回到 Magpie 窗口，打开侧栏里的「移动端绑定」。如果侧栏还没显示，退出并重新打开 Magpie，再检查一次。
4. 要从手机「号池管理」启停账号或修改备注，请在 Mac 的 Magpie 中打开 **设置 → 网络与共享 → 浏览器访问**，选择 **本机**。插件会自动识别此设置，已配对的手机可直接使用。已为插件配置网关管理密钥（`MAGPIE_MOBILE_ADMIN_KEY`）的用户可跳过这一步。

## iPhone · 通过 TestFlight 安装

1. 从 App Store 安装 TestFlight。 [下载 TestFlight](https://apps.apple.com/app/testflight/id899247664)
2. 联系发布者，说明你用的是 iPhone，并留下接收测试邀请的邮箱。目前 iOS `1.0.0 (2)` 在 TestFlight **内部测试组**。已有内部测试权限的用户可由发布者邀请。其他用户需要等外部测试开放后，由发布者发邀请或加入链接。
3. 在 iPhone 上打开收到的邀请邮件或加入链接，接受邀请，再在 TestFlight 中找到 **Magpie Mobile** 并点「安装」。

## Android · 通过签名 APK 安装

1. 联系发布者领取 Android 签名包 `magpie-mobile-release.apk`（当前版本 `1.0.0 (1)`）或由发布者提供的下载链接。
2. 在 Android 手机下载 APK，从浏览器的下载列表或文件管理器打开并安装。若系统提示需要允许该应用安装来自此来源的应用，只对本次打开 APK 的浏览器或文件管理器开启该权限。
3. 安装完成后打开 **Magpie Mobile**。已有旧版时，直接安装同一签名的新版本即可更新。

## 配对

在 Mac 的「移动端绑定」页生成二维码，在手机 App 的配对页扫描。绑定成功后，Mac 会显示已授权设备。使用时保持 Mac 上的 Magpie 运行。二维码只交给要授权的设备，已授权的手机可以查看数据和执行受支持的 Magpie 设置操作。
