#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-}
case "$#:$mode" in
  1:simulator) ;;
  2:release) [[ "$2" =~ ^[1-9][0-9]*$ ]] || fail 'Use a positive integer iOS build number.' ;;
  *) fail 'Usage: build-ios.sh simulator | build-ios.sh release <build-number>' ;;
esac

app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$app_dir"
export EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 COCOAPODS_DISABLE_STATS=true
command -v xcodebuild >/dev/null || fail 'Install Xcode and select its developer directory.'
command -v pod >/dev/null || fail 'Install CocoaPods and make pod available on PATH.'

signing_identity=""
if [[ "$mode" == release ]]; then
  unset EXPO_PUBLIC_MAGPIE_TEST_OFFICIAL_RELAY
  export MAGPIE_IOS_APS_ENVIRONMENT=production
  profile="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles/ced31850-39d9-44ad-80ce-786df581f278.mobileprovision"
  [[ -r "$profile" ]] || fail 'The documented App Store provisioning profile is not installed.'
  if security find-identity -v -p codesigning 2>/dev/null | grep -E 'iPhone Distribution: .+ \(UUH2XCRF4Y\)' >/dev/null; then
    signing_identity='iPhone Distribution'
  elif security find-identity -v -p codesigning 2>/dev/null | grep -E 'Apple Distribution: .+ \(UUH2XCRF4Y\)' >/dev/null; then
    signing_identity='Apple Distribution'
  else
    fail 'The existing iOS Distribution signing identity is not available.'
  fi
fi

if [[ ! -e ios ]]; then
  node "$(node -p 'require.resolve("expo/bin/cli")')" prebuild --platform ios --no-install
fi
scheme=MagpieMobile
aps_environment=${MAGPIE_IOS_APS_ENVIRONMENT:-development}
entitlements="ios/$scheme/$scheme.entitlements"
if [[ -f "$entitlements" ]]; then
  if [[ -n "${EXPO_PUBLIC_MAGPIE_EXPO_PROJECT_ID:-}" && -n "${EXPO_PUBLIC_MAGPIE_QUOTA_PUSH_URL:-}" ]]; then
    /usr/libexec/PlistBuddy -c "Set :aps-environment $aps_environment" "$entitlements" 2>/dev/null ||
      /usr/libexec/PlistBuddy -c "Add :aps-environment string $aps_environment" "$entitlements"
  elif /usr/libexec/PlistBuddy -c 'Print :aps-environment' "$entitlements" >/dev/null 2>&1; then
    /usr/libexec/PlistBuddy -c 'Delete :aps-environment' "$entitlements"
  fi
fi
[[ -d "ios/$scheme.xcodeproj" ]] || fail 'Existing ios directory does not contain the expected Expo project; it was not replaced.'
(cd ios && pod install)
workspace="ios/$scheme.xcworkspace"
common=(-quiet -jobs "${MAGPIE_XCODE_JOBS:-3}" -workspace "$workspace" -scheme "$scheme" -configuration Release)
version="$(node -p 'require("./app.json").expo.version')"

if [[ "$mode" == simulator ]]; then
  derived="$app_dir/build/ios/simulator"
  # Xcode injects the simulated application identifier that Keychain requires.
  build_number="$(node -p 'require("./app.json").expo.ios.buildNumber')"
  xcodebuild "${common[@]}" -destination 'generic/platform=iOS Simulator' -derivedDataPath "$derived" \
    ARCHS=arm64 CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- "CURRENT_PROJECT_VERSION=$build_number" "MARKETING_VERSION=$version" build
  product="$derived/Build/Products/Release-iphonesimulator/$scheme.app"
  [[ -d "$product" ]] || fail 'Xcode did not produce the expected simulator app.'
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$product/Info.plist")" == "$version" ]] \
    || fail 'Simulator version mismatch; run Expo prebuild for iOS.'
  printf 'iOS simulator app: %s\n' "$product"
else
  out_dir="$app_dir/../../dist/ios"
  mkdir -p "$out_dir"
  out="$(mktemp -d "$out_dir/build-$2.XXXXXX")"
  archive="$out/$scheme.xcarchive"
  xcodebuild "${common[@]}" -destination 'generic/platform=iOS' -derivedDataPath "$app_dir/build/ios/device" \
    -archivePath "$archive" "CURRENT_PROJECT_VERSION=$2" "MARKETING_VERSION=$version" "CODE_SIGN_IDENTITY=$signing_identity" archive
  actual_build="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$archive/Products/Applications/$scheme.app/Info.plist")"
  [[ "$actual_build" == "$2" ]] || fail 'Archive build number mismatch; the archive was not exported.'
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$archive/Products/Applications/$scheme.app/Info.plist")" == "$version" ]] \
    || fail 'Archive version mismatch; run Expo prebuild for iOS before exporting.'
  export_plist="$out/export-options.plist"
  cp "$app_dir/scripts/ios-export-options.plist" "$export_plist"
  /usr/libexec/PlistBuddy -c "Set :signingCertificate $signing_identity" "$export_plist"
  xcodebuild -quiet -exportArchive -archivePath "$archive" -exportPath "$out/export" \
    -exportOptionsPlist "$export_plist"
  shopt -s nullglob
  ipas=("$out/export/"*.ipa)
  (( ${#ipas[@]} == 1 )) || fail 'Xcode did not export exactly one IPA.'
  printf 'Local iOS archive: %s\nLocal iOS IPA: %s\n' "$archive" "${ipas[0]}"
fi
