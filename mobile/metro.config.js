const { getSentryExpoConfig } = require('@sentry/react-native/metro');
const { getPostHogExpoConfig } = require('posthog-react-native/metro');

module.exports = getPostHogExpoConfig(__dirname, {
  getDefaultConfig(projectRoot, options = {}) {
    const sentryConfig = getSentryExpoConfig(projectRoot);
    const postHogPlugins = options.unstable_beforeAssetSerializationPlugins || [];
    if (postHogPlugins.length > 0) {
      sentryConfig.unstable_beforeAssetSerializationPlugins = [
        ...(sentryConfig.unstable_beforeAssetSerializationPlugins || []),
        ...postHogPlugins,
      ];
    }
    return sentryConfig;
  },
});
