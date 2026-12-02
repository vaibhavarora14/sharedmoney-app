import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  EASE_EMPHASIZED_DECELERATE,
  EASE_STANDARD,
  firstExpenseMotionPlan,
  impactHapticEnabled,
  settleCheckMotionPlan,
  successHapticFor,
} from "./motionSpec.ts";

Deno.test("first-expense full motion matches the Design spec", () => {
  const plan = firstExpenseMotionPlan(false);
  assertEquals(plan.countUp, { delay: 0, duration: 280, easing: EASE_STANDARD, enabled: true });
  assertEquals(plan.card, { delay: 60, duration: 240, easing: EASE_EMPHASIZED_DECELERATE, riseFrom: 12 });
  assertEquals(plan.card.delay + plan.card.duration, 300);
  assertEquals(plan.hapticAt, 300);
  assertEquals(EASE_STANDARD, [0.2, 0, 0, 1]);
  assertEquals(EASE_EMPHASIZED_DECELERATE, [0.05, 0.7, 0.1, 1]);
});

Deno.test("first-expense reduce motion: instant value, fade-only card, haptic still fires", () => {
  const plan = firstExpenseMotionPlan(true);
  assertEquals(plan.countUp.enabled, false);
  assertEquals(plan.countUp.duration, 0);
  assertEquals(plan.card, { delay: 0, duration: 150, easing: null, riseFrom: 0 });
  assertEquals(typeof plan.hapticAt, "number");
});

Deno.test("settle check full motion matches the Design spec", () => {
  const plan = settleCheckMotionPlan(false);
  assertEquals(plan.circle.scaleFrom, 0.8);
  assertEquals([plan.circle.delay, plan.circle.delay + plan.circle.duration], [0, 200]);
  assertEquals(plan.stroke.animated, true);
  assertEquals([plan.stroke.delay, plan.stroke.delay + plan.stroke.duration], [80, 300]);
  assertEquals(plan.content.riseFrom, 6);
  assertEquals([plan.content.delay, plan.content.delay + plan.content.duration], [120, 300]);
});

Deno.test("settle check reduce motion: static check and content", () => {
  const plan = settleCheckMotionPlan(true);
  assertEquals(plan.circle.scaleFrom, 1);
  assertEquals(plan.circle.duration, 0);
  assertEquals(plan.stroke.animated, false);
  assertEquals(plan.stroke.duration, 0);
  assertEquals(plan.content.riseFrom, 0);
  assertEquals(plan.content.duration, 0);
});

Deno.test("success haptic per platform", () => {
  assertEquals(successHapticFor("ios", "18.0"), { kind: "ios-notification-success" });
  assertEquals(successHapticFor("android", 34), { kind: "android", effect: "confirm" });
  assertEquals(successHapticFor("android", 30), { kind: "android", effect: "confirm" });
  assertEquals(successHapticFor("android", 29), { kind: "android", effect: "context-click" });
  assertEquals(successHapticFor("android", undefined), { kind: "android", effect: "context-click" });
  assertEquals(successHapticFor("web", "0"), { kind: "none" });
  assertEquals(impactHapticEnabled("web"), false);
  assertEquals(impactHapticEnabled("ios"), true);
});
