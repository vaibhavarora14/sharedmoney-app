/**
 * Motion spec for the first-expense moment and the settle-up check
 * (Design mocks in /workspace/sm-motion, Dec 2026).
 *
 * Pure data only (no react-native imports) so the reduce-motion branch can be
 * unit tested under Deno. Components turn these plans into Animated timings.
 */

/** cubic-bezier control points, passed to `Easing.bezier(...)`. */
export type Bezier = readonly [number, number, number, number];

/** Standard decelerate: the balance count-up. */
export const EASE_STANDARD: Bezier = [0.2, 0, 0, 1];
/** Emphasized decelerate: card rise, check circle and success content. */
export const EASE_EMPHASIZED_DECELERATE: Bezier = [0.05, 0.7, 0.1, 1];

export type TimedSegment = {
  /** Delay from the start of the moment, in ms. */
  delay: number;
  /** Duration in ms. 0 means "jump to the end value". */
  duration: number;
  /** Null = linear. */
  easing: Bezier | null;
};

export type FirstExpenseMotionPlan = {
  /** Balance number counts from 0 to its final value. */
  countUp: TimedSegment & { enabled: boolean };
  card: TimedSegment & {
    /** Starting translateY in px (0 = fade only). */
    riseFrom: number;
  };
  /** Light impact haptic delay in ms (fires in both modes). */
  hapticAt: number;
};

export type SettleCheckMotionPlan = {
  circle: TimedSegment & { scaleFrom: number };
  stroke: TimedSegment & { animated: boolean };
  content: TimedSegment & { riseFrom: number };
};

const INSTANT: TimedSegment = { delay: 0, duration: 0, easing: null };

/**
 * Full: count-up 0–280 ms, card rises 12 px + fades 60–300 ms, haptic at 300.
 * Reduce motion: values appear instantly, the card fades only (150 ms linear),
 * and the haptic still fires.
 */
export function firstExpenseMotionPlan(reduceMotion: boolean): FirstExpenseMotionPlan {
  if (reduceMotion) {
    return {
      countUp: { ...INSTANT, enabled: false },
      card: { delay: 0, duration: 150, easing: null, riseFrom: 0 },
      hapticAt: 150,
    };
  }
  return {
    countUp: { delay: 0, duration: 280, easing: EASE_STANDARD, enabled: true },
    card: { delay: 60, duration: 240, easing: EASE_EMPHASIZED_DECELERATE, riseFrom: 12 },
    hapticAt: 300,
  };
}

/**
 * Full: circle scales 0.8→1 over 0–200 ms, stroke draws 80–300 ms, title and
 * buttons rise 6 px and fade in 120–300 ms. Reduce motion: everything static.
 */
export function settleCheckMotionPlan(reduceMotion: boolean): SettleCheckMotionPlan {
  if (reduceMotion) {
    return {
      circle: { ...INSTANT, scaleFrom: 1 },
      stroke: { ...INSTANT, animated: false },
      content: { ...INSTANT, riseFrom: 0 },
    };
  }
  return {
    circle: { delay: 0, duration: 200, easing: EASE_EMPHASIZED_DECELERATE, scaleFrom: 0.8 },
    stroke: { delay: 80, duration: 220, easing: EASE_EMPHASIZED_DECELERATE, animated: true },
    content: { delay: 120, duration: 180, easing: EASE_EMPHASIZED_DECELERATE, riseFrom: 6 },
  };
}

export type SuccessHapticKind =
  | { kind: "ios-notification-success" }
  | { kind: "android"; effect: "confirm" | "context-click" }
  | { kind: "none" };

/**
 * Settle success haptic. iOS: notification success. Android: CONFIRM on
 * API 30+, CONTEXT_CLICK below. Web and unknown platforms: no-op.
 */
export function successHapticFor(os: string, version: number | string | undefined): SuccessHapticKind {
  if (os === "ios") return { kind: "ios-notification-success" };
  if (os === "android") {
    const api = typeof version === "number" ? version : Number.parseInt(String(version ?? ""), 10);
    return { kind: "android", effect: Number.isFinite(api) && api >= 30 ? "confirm" : "context-click" };
  }
  return { kind: "none" };
}

/** Light impact haptic: native only. */
export function impactHapticEnabled(os: string): boolean {
  return os === "ios" || os === "android";
}
