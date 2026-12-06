# 安装 Magpie Mobile

Magpie Mobile 由桌面插件和手机 App 组成。本指南适用于 1.3 系列。

## Mac 端 · 安装插件

1. 安装并打开 macOS 版 Magpie。终端运行 `magpie status`，确认网关正在运行。 [Magpie 官网](https://usemagpie.ai/)
2. 打开终端，从 npm 安装最新版插件。 [npm 安装页](https://www.npmjs.com/package/magpie-plugin-mobile)

```sh
magpie_cli=/Applications/magpie.app/Contents/MacOS/magpie
"$magpie_cli" plugin add npm:magpie-plugin-mobile
```

   中国大陆网络下载慢时，可以只为本次安装指定腾讯云 npm 镜像。镜像同步存在延迟，安装后用 `magpie plugin list` 核对版本。 [Magpie 镜像说明](https://usemagpie.ai/docs/zh/plugins)

   ```sh
   BUN_CONFIG_REGISTRY=https://mirrors.cloud.tencent.com/npm/ "$magpie_cli" plugin add npm:magpie-plugin-mobile
   ```

3. 运行 `magpie plugin list`，确认当前插件已启用。若同时看到旧版，禁用旧版插件条目。重新打开 Magpie，选择「移动端操控」。
4. 要从手机「号池管理」启停账号或修改备注，请在 Mac 的 Magpie 中打开 **设置 → 网络与共享 → 浏览器访问**，选择 **本机**。已为插件配置网关管理密钥的用户可跳过这一步。

## Windows 端 · 安装插件

1. 安装并打开 Windows 原生版 Magpie。 [Magpie 官网](https://usemagpie.ai/)
2. Windows 配对需要插件 1.3.2 或更新版本。在 PowerShell 中运行以下命令。若 `magpie.exe` 未加入 PATH，使用 Windows 版 `magpie.exe` 的完整路径。

```powershell
magpie.exe plugin add npm:magpie-plugin-mobile
```

3. 从 Magpie 侧栏打开「插件 → 移动端操控」。在手机 Magpie Mobile 中点「扫描配对二维码」，扫描一次性配对码并确认绑定。手机 App 若仍显示「绑定 Mac」，也可用于绑定 Windows。

## iPhone · 通过 TestFlight 安装

1. 从 App Store 安装 TestFlight。 [下载 TestFlight](https://apps.apple.com/app/testflight/id899247664)
2. 首次使用请联系发布者开通 TestFlight **Core Testers** 内部测试权限。
3. 在 iPhone 上接受测试邀请，然后在 TestFlight 中打开 **Magpie Mobile**，安装或更新至可见的 1.3 系列版本。

## Android · 通过签名 APK 安装

1. 在 Mac 插件打开「设备绑定 → 获取手机 App → Android」，扫描下载二维码获取签名 APK。 [直接下载 Android APK](https://magpie.dwy520ryj.xin/downloads/magpie-mobile.apk)
2. 在 Android 手机下载 APK，从浏览器的下载列表或文件管理器打开并安装。若系统提示需要允许该应用安装来自此来源的应用，只对本次打开 APK 的浏览器或文件管理器开启该权限。
3. 安装完成后打开 **Magpie Mobile**。已有旧版时，直接安装同一签名的新版本即可更新。

## 配对

从 1.3.4 起，新安装在电脑的「设备绑定 → 连接方式」选择并保存后才会连接中继。已有连接设置和配对可继续使用。连接后用手机扫描该页的二维码，或粘贴配对链接。手机会先显示中继类型，确认后提交绑定。绑定成功后，电脑会显示已授权设备。使用时保持电脑上的 Magpie 运行。

| 方式 | 电脑上的设置 |
| --- | --- |
| 官方服务器 | 由 Magpie Mobile 维护者运营 `magpie.dwy520ryj.xin`。如提示需要 KEY，在电脑端填写维护者提供的 KEY。已保存的 KEY 留空即可保留。 |
| 自建 VPS | 填写带有效 TLS 证书的 `wss://` 地址，点「测活」并保存。参见 [自建中继](OPERATIONS.md#自建中继)。 |
| 局域网 | 选择电脑在同一 Wi-Fi 下的 IPv4，保存后扫码。路由器需关闭 AP 隔离，绑定时让手机使用 Wi-Fi 并允许本地网络访问。若系统防火墙提示，请允许 Magpie 的入站连接。 |

更换方式或中继地址后，已授权的手机需要重新扫码。官方流量用尽时，在电脑端更新 KEY 后点手机上的「重新连接」，原绑定可以继续使用。KEY 只在电脑端填写。一次性二维码只交给要授权的设备。

## 重新绑定验收

1. 从 TestFlight 安装或更新 Magpie Mobile。如果已有绑定，在顶栏点当前 Mac，选择「解绑此 Mac」并确认。解绑最后一台后，手机会打开配对页。
2. 在 Mac 的「移动端操控」生成新二维码。二维码只给正在验收的手机。
3. 用手机相机扫描新二维码。绑定成功后，Mac 显示该设备，手机进入在线控制台。
4. 杀进程后从主屏打开，应自动回到在线控制台。退到后台 10 秒再回来，同样应自动恢复。
5. 切换四个 Tab，滚动实时请求与号池，确认业务画面可用。

## 开启 Bot 管家

1. 在 Mac 插件中切到「Bot 管家」，开启巡检。手机离线期间，Mac 仍会按设置记录提醒。
2. 如需自由提问，从已接入的供应商中选择主模型。可以固定账号、先测试连接，再保存。备用模型可选。体检、额度、配置和历史测速无需选择模型。
3. 手机从任意业务页顶栏打开「管家」。提醒可跳到对应账号的额度页，也可从原卡办理。使用重置卡、删除路由组和删除 Profile 时，请在卡片中确认具体对象和影响。
