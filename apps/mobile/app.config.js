module.exports = ({ config }) => ({
  ...config,
  ios: {
    ...config.ios,
    entitlements: {
      ...config.ios?.entitlements,
      'aps-environment': process.env.MAGPIE_IOS_APS_ENVIRONMENT === 'production' ? 'production' : 'development',
    },
  },
  android: {
    ...config.android,
    ...(process.env.MAGPIE_ANDROID_GOOGLE_SERVICES_FILE ? { googleServicesFile: process.env.MAGPIE_ANDROID_GOOGLE_SERVICES_FILE } : {}),
  },
});
