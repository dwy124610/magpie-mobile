#!/usr/bin/env bash
set +x
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-}
case "$#:$mode" in
  1:debug) variant=Debug ;;
  1:release) variant=Release ;;
  *) fail 'Usage: build-android.sh debug | build-android.sh release' ;;
esac

app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$app_dir"
export EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1
export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
if [[ -z "${JAVA_HOME:-}" ]] && [[ -x /usr/libexec/java_home ]]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 21)"
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
  export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"
fi
command -v java >/dev/null || fail 'Install JDK 21 and set JAVA_HOME.'
[[ -d "$ANDROID_HOME" ]] || fail 'Point ANDROID_HOME at an installed Android SDK.'

if [[ "$mode" == release ]]; then
  unset EXPO_PUBLIC_MAGPIE_TEST_OFFICIAL_RELAY
  [[ -n "${MAGPIE_ANDROID_KEYSTORE:-}" && -f "$MAGPIE_ANDROID_KEYSTORE" && -r "$MAGPIE_ANDROID_KEYSTORE" ]] \
    || fail 'Set MAGPIE_ANDROID_KEYSTORE to an existing release keystore outside the repository.'
  keystore="$(node -p 'require("node:fs").realpathSync(process.argv[1])' -- "$MAGPIE_ANDROID_KEYSTORE")"
  repo_dir="$(cd "$app_dir/../.." && pwd -P)"
  [[ "$keystore" != "$repo_dir/"* ]] || fail 'The release keystore must be outside the repository.'
  [[ -n "${MAGPIE_ANDROID_KEY_ALIAS:-}" ]] || fail 'Set MAGPIE_ANDROID_KEY_ALIAS.'
  [[ -n "${MAGPIE_ANDROID_KEYSTORE_PASSWORD:-}" ]] || fail 'Supply MAGPIE_ANDROID_KEYSTORE_PASSWORD via a secret environment variable.'
  export MAGPIE_ANDROID_KEYSTORE_PASSWORD
  export MAGPIE_ANDROID_KEY_PASSWORD="${MAGPIE_ANDROID_KEY_PASSWORD:-$MAGPIE_ANDROID_KEYSTORE_PASSWORD}"
  tools="$ANDROID_HOME/build-tools/37.0.0"
  [[ -x "$tools/apksigner" && -x "$tools/zipalign" && -x "$tools/aapt2" ]] || fail 'Install Android Build-Tools 37.0.0.'
fi

(
  # Never pass release signing material through Expo, npm or Gradle.
  unset MAGPIE_ANDROID_KEYSTORE MAGPIE_ANDROID_KEY_ALIAS MAGPIE_ANDROID_KEYSTORE_PASSWORD MAGPIE_ANDROID_KEY_PASSWORD
  if [[ ! -e android ]]; then
    node "$(node -p 'require.resolve("expo/bin/cli")')" prebuild --platform android --no-install
  fi
  [[ -x android/gradlew ]] || fail 'Existing android directory does not contain the expected Expo project; it was not replaced.'
  cd android
  ./gradlew ":app:assemble$variant"
)

outputs="$app_dir/android/app/build/outputs/apk/$mode"
if [[ "$mode" == debug ]]; then
  [[ -f "$outputs/app-debug.apk" ]] || fail 'Gradle did not produce the expected debug APK.'
  printf 'Android debug APK (requires Metro): %s\n' "$outputs/app-debug.apk"
else
  unsigned="$outputs/app-release-unsigned.apk"
  if [[ ! -f "$unsigned" || ! -f "$outputs/output-metadata.json" ]] ||
    ! node -e 'const { elements } = require(process.argv[1]); if (elements.length !== 1 || elements[0].outputFile !== "app-release-unsigned.apk") process.exit(1)' "$outputs/output-metadata.json"; then
    fail 'Gradle did not produce the expected unsigned release APK; signing was not attempted.'
  fi
  expected_id="$(node -p 'require("./app.json").expo.android.package')"
  [[ "$("$tools/aapt2" dump packagename "$unsigned")" == "$expected_id" ]] \
    || fail 'Unsigned APK application ID does not match Expo config.'
  node -e '
    const { expo } = require("./app.json");
    const [apk] = require(process.argv[1]).elements;
    if (apk.versionName !== expo.version || apk.versionCode !== expo.android.versionCode) process.exit(1);
  ' "$outputs/output-metadata.json" || fail 'APK version mismatch; run Expo prebuild for Android before signing.'
  dist="$repo_dir/dist"
  mkdir -p "$dist"
  work="$(mktemp -d "$dist/.apk-sign.XXXXXX")"
  trap 'rm -rf -- "$work"' EXIT
  "$tools/zipalign" -P 16 -f 4 "$unsigned" "$work/aligned.apk"
  "$tools/apksigner" sign --ks "$keystore" --ks-key-alias "$MAGPIE_ANDROID_KEY_ALIAS" \
    --ks-pass env:MAGPIE_ANDROID_KEYSTORE_PASSWORD --key-pass env:MAGPIE_ANDROID_KEY_PASSWORD \
    --v4-signing-enabled false --out "$work/signed.apk" "$work/aligned.apk"
  "$tools/apksigner" verify "$work/signed.apk"
  "$tools/zipalign" -c -P 16 4 "$work/signed.apk"
  mv -f -- "$work/signed.apk" "$dist/magpie-mobile-release.apk"
  printf 'Signed Android release APK: %s\n' "$dist/magpie-mobile-release.apk"
fi
