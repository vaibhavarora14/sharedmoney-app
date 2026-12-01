import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View, type ViewStyle } from "react-native";
import { settleCheckMotionPlan, type TimedSegment } from "../utils/motionSpec";

const SIZE = 52;
const STROKE = 3.5;
// Check path inside the 52 pt circle: short leg, then long leg.
const START = { x: 16, y: 27 };
const JOINT = { x: 23, y: 34 };
const END = { x: 37, y: 19 };

function leg(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  // Extend by half a stroke at both ends so the rounded caps meet at the joint.
  const length = Math.hypot(dx, dy) + STROKE;
  return {
    length,
    style: {
      position: "absolute",
      width: length,
      height: STROKE,
      left: (from.x + to.x) / 2 - length / 2,
      top: (from.y + to.y) / 2 - STROKE / 2,
      transform: [{ rotate: `${(Math.atan2(dy, dx) * 180) / Math.PI}deg` }],
    } as ViewStyle,
  };
}

const SHORT = leg(START, JOINT);
const LONG = leg(JOINT, END);
/** Share of the stroke timeline spent on the short leg (proportional to length). */
const SHORT_SHARE = SHORT.length / (SHORT.length + LONG.length);

function timing(value: Animated.Value, segment: TimedSegment) {
  return Animated.timing(value, {
    toValue: 1,
    delay: segment.delay,
    duration: segment.duration,
    easing: segment.easing ? Easing.bezier(...segment.easing) : Easing.linear,
    useNativeDriver: true,
  });
}

/** Grows a bar from its left edge: scaleX 0→1 with the left edge pinned. */
function drawStyle(progress: Animated.AnimatedInterpolation<number>, length: number) {
  return {
    transform: [
      { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-length / 2, 0] }) },
      { scaleX: progress },
    ],
  };
}

/**
 * Settle-up success mark: the circle scales 0.8→1 (0–200 ms) and the check
 * stroke draws (80–300 ms). With reduce motion the check is static.
 * Transform and opacity only, on the native driver.
 */
export function SettleSuccessCheck({ circleColor, checkColor, reduceMotion }: {
  circleColor: string;
  checkColor: string;
  reduceMotion: boolean;
}) {
  const plan = settleCheckMotionPlan(reduceMotion);
  const circle = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  const stroke = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;

  useEffect(() => {
    if (reduceMotion) {
      circle.setValue(1);
      stroke.setValue(1);
      return;
    }
    const animation = Animated.parallel([timing(circle, plan.circle), timing(stroke, plan.stroke)]);
    animation.start();
    return () => animation.stop();
    // Plays once per mount (the success step mounts this).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shortProgress = stroke.interpolate({
    inputRange: [0, SHORT_SHARE, 1],
    outputRange: [0, 1, 1],
    extrapolate: "clamp",
  });
  const longProgress = stroke.interpolate({
    inputRange: [0, SHORT_SHARE, 1],
    outputRange: [0, 0, 1],
    extrapolate: "clamp",
  });
  const scale = circle.interpolate({ inputRange: [0, 1], outputRange: [plan.circle.scaleFrom, 1] });

  return (
    <Animated.View
      testID="quick-settle-check"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.circle, { backgroundColor: circleColor, transform: [{ scale }] }]}
    >
      <View style={SHORT.style}>
        <Animated.View style={[styles.bar, { backgroundColor: checkColor }, drawStyle(shortProgress, SHORT.length)]} />
      </View>
      <View style={LONG.style}>
        <Animated.View style={[styles.bar, { backgroundColor: checkColor }, drawStyle(longProgress, LONG.length)]} />
      </View>
    </Animated.View>
  );
}

/**
 * Success title, body and buttons: rise 6 px and fade in (120–300 ms).
 * Reduce motion: shown instantly.
 */
export function SettleSuccessRise({ reduceMotion, children }: {
  reduceMotion: boolean;
  children: React.ReactNode;
}) {
  const plan = settleCheckMotionPlan(reduceMotion).content;
  const progress = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;

  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }
    const animation = timing(progress, plan);
    animation.start();
    return () => animation.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [plan.riseFrom, 0] }) }],
      }}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  circle: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    marginBottom: 12,
  },
  bar: {
    width: "100%",
    height: STROKE,
    borderRadius: STROKE / 2,
  },
});
