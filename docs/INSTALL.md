# 安装 Magpie Mobile

Magpie Mobile 由 Mac 插件和手机 App 组成。使用 Bot 管家需将两端都升级到 1.1.0 或更新版本。

## Mac 端 · 安装插件

1. 安装并打开 macOS 版 Magpie。终端运行 `magpie status`，确认网关正在运行。 [Magpie 官网](https://usemagpie.ai/)
2. 在终端运行下面的命令，从 npm 安装或更新移动端插件。[npm 发行版 1.1.1](https://www.npmjs.com/package/magpie-plugin-mobile/v/1.1.1)

   ```sh
   magpie plugin add npm:magpie-plugin-mobile
   ```

3. 运行 `magpie plugin list`，确认移动端插件已启用。回到 Magpie，打开侧栏的「移动端绑定」。如果侧栏还没显示，退出并重新打开 Magpie。
4. 要从手机「号池管理」启停账号或修改备注，请在 Mac 的 Magpie 中打开 **设置 → 网络与共享 → 浏览器访问**，选择 **本机**。插件会自动识别此设置，已配对的手机可直接使用。已为插件配置网关管理密钥（`MAGPIE_MOBILE_ADMIN_KEY`）的用户可跳过这一步。

### 从本地安装包安装

如果拿到发布者提供的 `magpie-plugin-mobile-1.1.1.tgz`，可把它解压到长期保留的目录，再让 Magpie 加载该目录。在仓库中也可用 `bun run plugin:pack` 生成同名安装包。

```sh
plugin_dir="$HOME/.local/share/magpie-mobile/plugin-1.1.1"
mkdir -p "$plugin_dir"
tar -xzf magpie-plugin-mobile-1.1.1.tgz --strip-components 1 -C "$plugin_dir"
magpie plugin add "$plugin_dir"
```

## iPhone · 通过 TestFlight 安装

1. 从 App Store 安装 TestFlight。 [下载 TestFlight](https://apps.apple.com/app/testflight/id899247664)
2. TestFlight **Core Testers** 内部组可安装 Magpie Mobile `1.1.1 (6)`。首次使用请联系发布者确认内部测试权限。
3. 在 iPhone 上接受测试邀请，然后在 TestFlight 中打开 **Magpie Mobile**，点「安装」或「更新」。

## Android · 通过签名 APK 安装

1. 联系发布者领取 Android 签名包 `magpie-mobile-release.apk`。1.1.0 的版本号为 `1.1.0 (3)`，构建产物位于发布者的仓库目录 `dist/magpie-mobile-release.apk`。
2. 在 Android 手机下载 APK，从浏览器的下载列表或文件管理器打开并安装。若系统提示需要允许该应用安装来自此来源的应用，只对本次打开 APK 的浏览器或文件管理器开启该权限。
3. 安装完成后打开 **Magpie Mobile**。已有旧版时，直接安装同一签名的新版本即可更新。

## 配对

在 Mac 的「移动端绑定」页生成二维码，在手机 App 的配对页扫描。绑定成功后，Mac 会显示已授权设备。使用时保持 Mac 上的 Magpie 运行。二维码只交给要授权的设备，已授权的手机可以查看数据和执行受支持的 Magpie 设置操作。

## 重新绑定验收

用于确认 TestFlight `1.1.1 (6)` 能从空白状态完成首次配对。

1. 卸载 iPhone 上的 Magpie：主屏长按图标删除，或打开 TestFlight → Magpie Mobile → 卸载。卸载会清掉钥匙串里的配对凭证。
2. 在 Mac Magpie 侧栏「移动端绑定」解绑已授权设备，再点刷新生成新二维码。二维码只给正在验收的这台手机。
3. 从 TestFlight 安装 Magpie Mobile **`1.1.1 (6)`**。打开后应停在配对页，而不是旧会话。
4. 用手机相机扫描新二维码。绑定成功后，Mac 显示该设备，手机进入在线控制台。
5. 杀进程后从主屏打开，应自动回到在线控制台。退到后台 10 秒再回来，同样应自动恢复。
6. 切换四个 Tab，滚动实时请求与号池，确认业务画面可用。

Mac 插件发行入口是 `magpie plugin add npm:magpie-plugin-mobile`（`1.1.1`）。维护者本机若加载仓库 `packages/plugin`，源码与该版本一致，也可用于这次验收。

## 开启 Bot 管家

1. 在 Mac 的「移动端绑定」页切到「Bot 管家」，开启巡检。手机离线期间，Mac 仍会按设置记录提醒。
2. 如需自由提问，从已接入的供应商中选择主模型。可以固定账号、先测试连接，再保存。备用模型可选。体检、额度、配置和历史测速无需选择模型。
3. 手机从任意业务页顶栏打开「管家」。提醒可跳到对应账号的额度页，也可从原卡办理。使用重置卡、删除路由组和删除 Profile 时，请在卡片中确认具体对象和影响。
