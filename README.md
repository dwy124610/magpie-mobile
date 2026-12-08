# Magpie Mobile

在 iPhone 或 Android 手机上查看 macOS 或 Windows 上的 Magpie 网关用量。配对后打开「网关用量」，就能看今天、近 7 天或近 30 天的请求数、Token、缓存命中率和已计价费用。每台手机由电脑授权。可另行共享订阅剩余额度、重置时间和预测趋势。

## 开始使用

1. 在电脑上打开 Magpie，从「插件 → 发现」搜索 `magpie-plugin-mobile` 并安装。
2. iPhone 通过 TestFlight 邀请安装，Android 从电脑插件的下载区扫码或直接下载签名 APK。 [下载 Android APK](https://magpie.dwy520ryj.xin/downloads/magpie-mobile.apk)
3. 打开电脑上的「插件 → 移动端操控」。同一 Wi-Fi 选「局域网」，在外使用选「官方服务器」，已有自己的中继选「自建 VPS」。保存后授权生成二维码，再用手机 App 扫码配对。

[查看完整的安装、配对和用量指南](./docs/INSTALL.md)

## 开发

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run plugin:pack
```

[开发、部署与验收](./docs/OPERATIONS.md) · [MIT 许可证](./LICENSE)
