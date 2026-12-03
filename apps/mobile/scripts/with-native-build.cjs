const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { AndroidConfig, IOSConfig, withAndroidManifest, withAppBuildGradle, withDangerousMod, withInfoPlist, withMainApplication, withXcodeProject } = require('expo/config-plugins');

const fallbackSigning = /(^[ \t]*release[ \t]*\{\r?\n(?:[ \t]*\/\/[^\n]*\n)*[ \t]*)signingConfig[ \t]+signingConfigs\.debug\b/m;
const unsignedRelease = /(^[ \t]*release[ \t]*\{\r?\n(?:[ \t]*\/\/[^\n]*\n)*[ \t]*)signingConfig[ \t]*=[ \t]*null\b/m;

module.exports = function withNativeBuild(config) {
  config = withMainApplication(config, mod => {
    const { contents } = mod.modResults;
    const initialized = 'ApplicationLifecycleDispatcher.onApplicationCreate(this)';
    // Prepare React on its background executor while Android creates the first activity.
    if (!contents.includes('reactHost.start()')) {
      if (!contents.includes(initialized)) throw new Error('Expo Android application startup changed; verify React host initialization.');
      mod.modResults.contents = contents.replace(initialized, `${initialized}\n    reactHost.start()`);
    }
    return mod;
  });
  config = withAndroidManifest(config, mod => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:networkSecurityConfig'] = '@xml/magpie_network_security';
    return mod;
  });
  config = withDangerousMod(config, ['android', mod => {
    // The pairing protocol permits plain HTTP and WS only on loopback.
    // Keep Expo's debug-only HTTP access to Metro.
    const write = (variant, policy) => {
      const dir = join(mod.modRequest.platformProjectRoot, 'app', 'src', variant, 'res', 'xml');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'magpie_network_security.xml'), `<network-security-config>\n${policy}\n</network-security-config>\n`);
    };
    write('main', `  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">::1</domain>
  </domain-config>`);
    write('debug', '  <base-config cleartextTrafficPermitted="true" />');
    return mod;
  }]);
  config = withInfoPlist(config, (mod) => {
    // xcodebuild can choose a new build number without rewriting the native project.
    mod.modResults.CFBundleVersion = '$(CURRENT_PROJECT_VERSION)';
    mod.modResults.CFBundleShortVersionString = '$(MARKETING_VERSION)';
    return mod;
  });

  config = withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const { target } = IOSConfig.XcodeUtils.getApplicationNativeTarget({
      project,
      projectName: mod.modRequest.projectName,
    });
    const [, release] = IOSConfig.XcodeUtils.getBuildConfigurationForListIdAndName(project, {
      configurationListId: target.buildConfigurationList,
      buildConfiguration: 'Release',
    });
    const profile = execFileSync('/usr/libexec/PlistBuddy', [
      '-c', `Print :provisioningProfiles:${mod.ios.bundleIdentifier}`,
      join(mod.modRequest.projectRoot, 'scripts', 'ios-export-options.plist'),
    ], { encoding: 'utf8' }).trim();
    // Do not apply the provisioning profile to Pods targets or simulator builds.
    release.buildSettings['"CODE_SIGN_STYLE[sdk=iphoneos*]"'] = 'Manual';
    release.buildSettings['"CODE_SIGN_IDENTITY[sdk=iphoneos*]"'] = '"iPhone Distribution"';
    release.buildSettings['"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]"'] = JSON.stringify(profile);
    return mod;
  });

  return withAppBuildGradle(config, (mod) => {
    // The Expo template signs Release with a debug key; only the separate APK
    // signing step may produce the distribution package.
    const { contents } = mod.modResults;
    if (fallbackSigning.test(contents)) {
      mod.modResults.contents = contents.replace(fallbackSigning, '$1signingConfig = null');
    } else if (!unsignedRelease.test(contents)) {
      throw new Error('Expo Android template release signing changed; verify it is unsigned before building.');
    }
    return mod;
  });
};
