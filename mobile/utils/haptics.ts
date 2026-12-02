import * as Haptics from "expo-haptics";
import { Platform } from "react-native";
import { impactHapticEnabled, successHapticFor } from "./motionSpec";

/**
 * Haptics wrapper. No-op on web; never throws (a missing native module or a
 * device without a vibrator must not break a save flow).
 */
export function lightImpact(): void {
  if (!impactHapticEnabled(Platform.OS)) return;
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  } catch {
    // Native module unavailable: stay silent.
  }
}

/** Call when a save resolves, not on tap. */
export function successFeedback(): void {
  const plan = successHapticFor(Platform.OS, Platform.Version);
  try {
    if (plan.kind === "ios-notification-success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else if (plan.kind === "android") {
      void Haptics.performAndroidHapticsAsync(
        plan.effect === "confirm"
          ? Haptics.AndroidHaptics.Confirm
          : Haptics.AndroidHaptics.Context_Click,
      ).catch(() => {});
    }
  } catch {
    // Native module unavailable (e.g. an older binary): stay silent.
  }
}
