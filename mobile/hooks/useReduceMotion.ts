import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/**
 * System "reduce motion" preference, same pattern as SkeletonGroup:
 * stays `true` (static) until the preference is known, also on query failure,
 * and a change event always wins over a late initial query.
 */
export function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(true);

  useEffect(() => {
    let mounted = true;
    let preferenceChanged = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (reduced) => {
      preferenceChanged = true;
      if (mounted) setReduceMotion(reduced);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (mounted && !preferenceChanged) setReduceMotion(reduced);
    }).catch(() => {});
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return reduceMotion;
}
