/**
 * Budget alert delivery wiring (#828).
 *
 * Android: replaces expo-notifications' messaging service with
 * BudgetAlertMessagingService (from modules/budget-alert-store), so exactly
 * one service claims com.google.firebase.MESSAGING_EVENT. Messages without
 * budget fields still reach expo-notifications unchanged through it.
 *
 * iOS: enables the `remote-notification` background mode so silent budget
 * pushes can wake the app's background notification task.
 */
const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withInfoPlist,
} = require("expo/config-plugins");

const EXPO_SERVICE = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
const BUDGET_SERVICE = "expo.modules.budgetalertstore.BudgetAlertMessagingService";
const MESSAGING_EVENT = "com.google.firebase.MESSAGING_EVENT";

function toList(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function applyBudgetAlertManifest(manifest) {
  if (!manifest.$) manifest.$ = {};
  if (!manifest.$["xmlns:tools"]) manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

  const applications = toList(manifest.application);
  if (applications.length === 0) {
    throw new Error("withBudgetAlerts: AndroidManifest.xml has no <application>");
  }
  const application = applications[0];
  const services = toList(application.service).filter((service) => {
    const name = service?.$?.["android:name"];
    return name !== EXPO_SERVICE && name !== BUDGET_SERVICE;
  });

  services.push({
    $: {
      "android:name": EXPO_SERVICE,
      "tools:node": "remove",
    },
  });
  services.push({
    $: {
      "android:name": BUDGET_SERVICE,
      "android:exported": "false",
    },
    "intent-filter": [
      {
        $: { "android:priority": "-1" },
        action: [{ $: { "android:name": MESSAGING_EVENT } }],
      },
    ],
  });

  application.service = services;
  manifest.application = applications;
  return manifest;
}

function applyBackgroundModes(infoPlist) {
  const modes = Array.isArray(infoPlist.UIBackgroundModes) ? infoPlist.UIBackgroundModes : [];
  infoPlist.UIBackgroundModes = Array.from(new Set([...modes, "remote-notification"]));
  return infoPlist;
}

function withBudgetAlerts(config) {
  config = withAndroidManifest(config, (config) => {
    applyBudgetAlertManifest(config.modResults.manifest);
    AndroidConfig.Manifest.ensureToolsAvailable(config.modResults);
    return config;
  });
  config = withInfoPlist(config, (config) => {
    applyBackgroundModes(config.modResults);
    return config;
  });
  return config;
}

module.exports = createRunOncePlugin(withBudgetAlerts, "withBudgetAlerts", "1.0.0");
module.exports.applyBudgetAlertManifest = applyBudgetAlertManifest;
module.exports.applyBackgroundModes = applyBackgroundModes;
module.exports.EXPO_SERVICE = EXPO_SERVICE;
module.exports.BUDGET_SERVICE = BUDGET_SERVICE;
module.exports.MESSAGING_EVENT = MESSAGING_EVENT;
