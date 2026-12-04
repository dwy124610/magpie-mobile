# Magpie-mobile iOS 发布与 TestFlight 配置

本文件只记录**非敏感**参数。私钥、口令、`.p8` 文件本身不得写入仓库。

配置日期：2026-12-02  
Apple Team：`wenyu dong`（Account Holder：dongwenyu813@gmail.com）

## 1. 账号与应用标识

| 参数 | 值 |
| --- | --- |
| `teamId` | `UUH2XCRF4Y` |
| `appName`（App Store Connect 应用名） | `Magpie Mobile` |
| 桌面图标显示名（`CFBundleDisplayName`） | `Magpie` |
| `bundleIdentifier` | `xin.dwy520ryj.magpiemobile` |
| Bundle ID 资源 ID | `3Q44H8NQ79` |
| Bundle ID 平台 | Explicit App ID（门户为 iOS / iPadOS / macOS / tvOS / watchOS / visionOS 统一 App ID，`UNIVERSAL`） |
| `sku` | `magpie-mobile-ios` |
| 主语言 | 简体中文（`zh-Hans`） |
| `ascAppId`（App Store Connect Apple ID） | `6842041094` |
| App Store Connect | https://appstoreconnect.apple.com/apps/6842041094 |
| TestFlight | https://appstoreconnect.apple.com/teams/bf1db16a-5532-469a-b1d8-d67973b82f05/apps/6842041094/testflight |

命名风格与同账号项目一致：反转域名前缀 `xin.dwy520ryj.*`（如 `xin.dwy520ryj.bagdesign`、`xin.dwy520ryj.youyu`）。

## 1.1 App Icon

| 参数 | 值 |
| --- | --- |
| 主图标文件 | [`docs/assets/app-icon-1024.png`](./assets/app-icon-1024.png) |
| 规格 | `1024 × 1024` PNG、RGB、无 alpha、直角、满幅 |
| 桌面显示名 | `Magpie`（`CFBundleDisplayName`） |

构图沿用 Magpie 桌面端的喜鹊剪影，蓝底白鸟，作为移动伴侣端识别。iOS 工程落地时把该文件放进 `AppIcon`（Single Size 1024）。App Store Connect **没有**独立的 iOS 应用图标上传口，门户应用列表 / TestFlight / App Store 上的图标来自 IPA 内的 Asset Catalog；第一次正式构建上传并处理完成后会自动替换当前占位图。

## 2. 签名证书与 Provisioning Profile

本机钥匙串**复用**已有有效 Distribution 证书，未吊销、未新签发。

| 参数 | 值 |
| --- | --- |
| 本机可签名身份 | `iPhone Distribution: wenyu dong (UUH2XCRF4Y)` |
| 本机身份 SHA-1 | `A6C82AC93770BB2EF8735AB752BE130E26E29555` |
| 门户证书（iOS Distribution） | `25MXP9VXAN`，有效至 2027-09-16 |
| 门户证书（Apple Distribution，已绑入 Profile，本机无对应 codesign 私钥） | `G397X2G955`，有效至 2027-08-24 |
| Profile 名称 | `Magpie Mobile App Store 2026` |
| Profile 类型 | `IOS_APP_STORE` |
| Profile UUID | `ced31850-39d9-44ad-80ce-786df581f278` |
| Profile 资源 ID | `C5CLLD49B3` |
| Profile 状态 | `ACTIVE` |
| Profile 过期 | 2027-09-16 |
| 本机安装路径 | `~/Library/Developer/Xcode/UserData/Provisioning Profiles/ced31850-39d9-44ad-80ce-786df581f278.mobileprovision` |
| `application-identifier` | `UUH2XCRF4Y.xin.dwy520ryj.magpiemobile` |
| `beta-reports-active` | `true` |
| `get-task-allow` | `false` |

Xcode / `xcodebuild` 签名时使用本机已有的 `iPhone Distribution` 身份即可。不要吊销上述任一 Distribution 证书，其它项目（包匠、有余等）仍在使用。

## 3. App Store Connect API Key（无交互上传）

已复用本机现成 Key，鉴权实测 **HTTP 200**（`GET /v1/apps` 与 `xcrun altool --list-apps` 均能列出 `Magpie Mobile`）。

| 参数 | 值 / 引用方式 |
| --- | --- |
| Key ID | `BT9DKX72D9` |
| Issuer ID | `bf1db16a-5532-469a-b1d8-d67973b82f05` |
| 本机私钥路径 | `$HOME/.appstoreconnect/private_keys/AuthKey_BT9DKX72D9.p8`（符号链接到 `~/AuthKey_BT9DKX72D9.p8`，权限 `0600`） |
| Access | App Manager / Admin 级（已能创建 Bundle ID、App、Profile、Beta Group） |

推荐环境变量（与 bag-design / youyu 同一套 Key，只换变量名前缀）：

```bash
export MAGPIE_ASC_KEY_PATH="${MAGPIE_ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_BT9DKX72D9.p8}"
export MAGPIE_ASC_KEY_ID="${MAGPIE_ASC_KEY_ID:-BT9DKX72D9}"
export MAGPIE_ASC_ISSUER_ID="${MAGPIE_ASC_ISSUER_ID:-bf1db16a-5532-469a-b1d8-d67973b82f05}"
```

连通性自检（应返回 200 且包含 Magpie Mobile）：

```bash
xcrun altool --list-apps --output-format json \
  --apiKey "$MAGPIE_ASC_KEY_ID" \
  --apiIssuer "$MAGPIE_ASC_ISSUER_ID"
```

**禁止**把 `.p8`、`.p12`、`.mobileprovision`、口令提交进 Git。仓库 `.gitignore` 已排除 `*.p8`、`*.p12`、`*.key`、`*.mobileprovision`、`.env`。

## 4. TestFlight 内部测试组

| 参数 | 值 |
| --- | --- |
| 组名 | `Core Testers` |
| 组 ID | `8ff3f249-6bf9-409c-8cb9-c3f1475093ea` |
| 类型 | 内部群组（`isInternalGroup = true`） |
| 自动分发 | 已开启「自动分发 Xcode 构建版本」（`hasAccessToAllBuilds = true`） |
| 测试员反馈 | 已开启 |
| 已加入成员 | `dongwenyu813@gmail.com`（账户持有人 / 管理） |

组设置页：https://appstoreconnect.apple.com/teams/bf1db16a-5532-469a-b1d8-d67973b82f05/apps/6842041094/testflight/groups/8ff3f249-6bf9-409c-8cb9-c3f1475093ea/settings

账号内另外两名 `DEVELOPER` 用户（`3200399098@qq.com`、`172997175@qq.com`）在邀请列表中不可选，API 返回 `Tester(s) cannot be assigned`。需要时在 App Store Connect → 用户和访问 确认他们对 Magpie Mobile 的可见性后再从 Core Testers 邀请。

首次构建处理完成后，账户持有人即可在 iPhone TestFlight 安装，无需再等出口合规人工勾选（见下一节）。

## 5. 出口合规（必须写入 Info.plist / app.json）

后续 iOS 工程必须声明标准加密、免人工出口问卷：

```xml
<key>ITSAppUsesNonExemptEncryption</key>
<false/>
```

Expo `app.json` / `app.config.ts` 对应写法：

```json
{
  "expo": {
    "name": "Magpie Mobile",
    "ios": {
      "bundleIdentifier": "xin.dwy520ryj.magpiemobile",
      "appleTeamId": "UUH2XCRF4Y",
      "infoPlist": {
        "CFBundleDisplayName": "Magpie",
        "ITSAppUsesNonExemptEncryption": false
      }
    }
  }
}
```

`ascAppId` 供 EAS Submit 使用：`6842041094`。

## 6. 一键上传命令模板

`apps/mobile` 已落地，交接附件包含签名的 `1.0.0 (2)` IPA 与归档。只有 [正式验收门禁](ACCEPTANCE.md) 全部通过后才执行下列上传命令；鉴权走既有 API Key，不依赖 Xcode GUI 登录态。

### 6.1 `xcodebuild` 归档并直接上传（推荐）

`ExportOptions.plist`：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>UUH2XCRF4Y</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>iPhone Distribution</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>xin.dwy520ryj.magpiemobile</key>
    <string>Magpie Mobile App Store 2026</string>
  </dict>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
```

```bash
xcodebuild -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportPath "$OUT" \
  -exportOptionsPlist ExportOptions.plist \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$MAGPIE_ASC_KEY_PATH" \
  -authenticationKeyID "$MAGPIE_ASC_KEY_ID" \
  -authenticationKeyIssuerID "$MAGPIE_ASC_ISSUER_ID"
```

也可把 `signingStyle` 设为 `automatic`（与 bag-design 一致），Xcode 会继续使用 Team `UUH2XCRF4Y`。

### 6.2 已有 IPA 时用 `altool`

```bash
xcrun altool --upload-package "$IPA" \
  --type ios \
  --apple-id 6842041094 \
  --bundle-id xin.dwy520ryj.magpiemobile \
  --bundle-short-version-string 1.0 \
  --bundle-version "$BUILD_NUMBER" \
  --apiKey "$MAGPIE_ASC_KEY_ID" \
  --apiIssuer "$MAGPIE_ASC_ISSUER_ID"
```

`altool` 默认读取 `$HOME/.appstoreconnect/private_keys/AuthKey_${MAGPIE_ASC_KEY_ID}.p8`。

### 6.3 EAS Submit（Expo 工程落地后）

```bash
eas submit --platform ios --latest \
  --id 6842041094
```

`eas.json` 中填写 `ascAppId: "6842041094"`、`appleTeamId: "UUH2XCRF4Y"`，API Key 用同一套环境变量，不要把 `.p8` 放进仓库。

## 7. 验证记录（2026-12-02）

- Apple Developer Identifiers 列表可见 `Magpie Mobile` / `xin.dwy520ryj.magpiemobile`。
- App Store Connect → App 信息：名称 `Magpie Mobile`，套装 ID `xin.dwy520ryj.magpiemobile`，SKU `magpie-mobile-ios`，Apple ID `6842041094`，主要语言简体中文。
- `GET https://api.appstoreconnect.apple.com/v1/apps/6842041094` → **200**。
- `xcrun altool --list-apps`（API Key）→ **成功**，应用列表含 `Magpie Mobile`。
- Profile 已安装到本机 Xcode Provisioning Profiles 目录，含 iOS Distribution + Apple Distribution 两张证书。
- TestFlight 内部组 `Core Testers` 已创建，账户持有人已加入，构建版本分发为「自动分发 Xcode 构建版本」。

已有签名 IPA。TestFlight 当前内部可用构建为 **`1.1.1 (6)`**，见 [1.1.1 性能与发布验收](PERFORMANCE_1.1.1.md)。首次上传记录见 [1.0.0 发行复核](RELEASE_20261203.md)；[Air 实测](QA_AIR_20261203.md) 保存首次上传前的记录。签名与鉴权记录对应当时的机器，换机后如需重签，须确认同一 Distribution 私钥和 Profile 可用。
