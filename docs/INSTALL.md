# 安装 Magpie Mobile

Magpie Mobile 由 Mac 插件和手机 App 组成。使用新版管家和多会话功能时，请将两端都升级到 1.2.0 或更新版本。

## Mac 端 · 安装插件

1. 安装并打开 macOS 版 Magpie。终端运行 `magpie status`，确认网关正在运行。 [Magpie 官网](https://usemagpie.ai/)
2. 在终端运行下面的命令，从 npm 安装或更新移动端插件。 [npm 发行版 1.2.0](https://www.npmjs.com/package/magpie-plugin-mobile/v/1.2.0)

   ```sh
   magpie plugin add npm:magpie-plugin-mobile
   ```

3. 运行 `magpie plugin list`，确认移动端插件已启用。回到 Magpie，打开「移动端操控」。如果入口还没显示，退出并重新打开 Magpie。
4. 要从手机「号池管理」启停账号或修改备注，请在 Mac 的 Magpie 中打开 **设置 → 网络与共享 → 浏览器访问**，选择 **本机**。插件会自动识别此设置，已配对的手机可直接使用。已为插件配置网关管理密钥（`MAGPIE_MOBILE_ADMIN_KEY`）的用户可跳过这一步。

### 从本地安装包安装

如果拿到发布者提供的 `magpie-plugin-mobile-1.2.0.tgz`，可把它解压到长期保留的目录，再让 Magpie 加载该目录。在仓库中也可用 `bun run plugin:pack` 生成同名安装包。

```sh
plugin_dir="$HOME/.local/share/magpie-mobile/plugin-1.2.0"
mkdir -p "$plugin_dir"
tar -xzf magpie-plugin-mobile-1.2.0.tgz --strip-components 1 -C "$plugin_dir"
magpie plugin add "$plugin_dir"
```

## iPhone · 通过 TestFlight 安装

1. 从 App Store 安装 TestFlight。 [下载 TestFlight](https://apps.apple.com/app/testflight/id899247664)
2. TestFlight **Core Testers** 内部组通过 Magpie Mobile `1.2.0 (7)` 进行测试。首次使用请联系发布者确认内部测试权限。
3. 在 iPhone 上接受测试邀请，然后在 TestFlight 中打开 **Magpie Mobile**，点「安装」或「更新」。

## Android · 通过签名 APK 安装

1. 联系发布者领取 Android 签名包 `magpie-mobile-release.apk`。1.1.0 的版本号为 `1.1.0 (3)`，构建产物位于发布者的仓库目录 `dist/magpie-mobile-release.apk`。
2. 在 Android 手机下载 APK，从浏览器的下载列表或文件管理器打开并安装。若系统提示需要允许该应用安装来自此来源的应用，只对本次打开 APK 的浏览器或文件管理器开启该权限。
3. 安装完成后打开 **Magpie Mobile**。已有旧版时，直接安装同一签名的新版本即可更新。

## 配对

在支持连接方式的插件和手机 App 中，先在 Mac 的「设备绑定 → 连接方式」选择并保存，再用手机扫描该页的二维码，或粘贴配对链接。手机会先显示中继类型，确认后点「绑定 Mac」。绑定成功后，Mac 会显示已授权设备。使用时保持 Mac 上的 Magpie 运行。

| 方式 | Mac 上的设置 |
| --- | --- |
| 官方服务器 | 默认使用 `magpie.dwy520ryj.xin`。发布者启用 KEY 校验后，在 Mac 填写发给你的 KEY。已保存的 KEY 留空即可保留。 |
| 自建 VPS | 填写带有效 TLS 证书的 `wss://` 地址，点「测活」并保存。参见 [自建中继](OPERATIONS.md#自建中继)。 |
| 局域网 | 选择 Mac 在同一 Wi-Fi 下的 IPv4，保存后扫码。路由器需关闭 AP 隔离，绑定时让手机使用 Wi-Fi 并允许本地网络访问。若 Mac 防火墙提示，请允许 Magpie 的入站连接。 |

更换方式或中继地址后，已授权的手机需要重新扫码。官方流量用尽时，在 Mac 更新 KEY 后点手机上的「重新连接」，原绑定可以继续使用。KEY 只在 Mac 填写。一次性二维码只交给要授权的设备。

## 重新绑定验收

1. 从 TestFlight 安装或更新 Magpie Mobile **`1.2.0 (7)`**。如果已有绑定，在顶栏点当前 Mac，选择「解绑此 Mac」并确认。解绑最后一台后，手机会打开配对页。
2. 在 Mac 的「移动端操控」生成新二维码。二维码只给正在验收的手机。
3. 用手机相机扫描新二维码。绑定成功后，Mac 显示该设备，手机进入在线控制台。
4. 杀进程后从主屏打开，应自动回到在线控制台。退到后台 10 秒再回来，同样应自动恢复。
5. 切换四个 Tab，滚动实时请求与号池，确认业务画面可用。

## 开启 Bot 管家

1. 在 Mac 插件中切到「Bot 管家」，开启巡检。手机离线期间，Mac 仍会按设置记录提醒。
2. 如需自由提问，从已接入的供应商中选择主模型。可以固定账号、先测试连接，再保存。备用模型可选。体检、额度、配置和历史测速无需选择模型。
3. 手机从任意业务页顶栏打开「管家」。提醒可跳到对应账号的额度页，也可从原卡办理。使用重置卡、删除路由组和删除 Profile 时，请在卡片中确认具体对象和影响。
