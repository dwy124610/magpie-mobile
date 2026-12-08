const enableRemoteNotifications = Boolean(
  process.env.EXPO_PUBLIC_MAGPIE_EXPO_PROJECT_ID &&
  (process.env.EXPO_PUBLIC_MAGPIE_MODELTRACE_PUSH_URL || process.env.EXPO_PUBLIC_MAGPIE_QUOTA_PUSH_URL),
);

module.exports = ({ config }) => ({
  ...config,
  plugins: config.plugins?.map(plugin => plugin === 'expo-notifications'
    ? ['expo-notifications', {
        enableRemoteNotifications,
        mode: process.env.MAGPIE_IOS_APS_ENVIRONMENT === 'production' ? 'production' : 'development',
      }]
    : plugin),
  android: {
    ...config.android,
    ...(process.env.MAGPIE_ANDROID_GOOGLE_SERVICES_FILE ? { googleServicesFile: process.env.MAGPIE_ANDROID_GOOGLE_SERVICES_FILE } : {}),
  },
});
