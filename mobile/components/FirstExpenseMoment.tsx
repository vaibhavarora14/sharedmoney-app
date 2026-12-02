import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, View } from "react-native";
import { Text, useTheme } from "react-native-paper";
import { countUpFrameText } from "../utils/firstExpenseMoment";
import { lightImpact } from "../utils/haptics";
import { firstExpenseMotionPlan, type TimedSegment } from "../utils/motionSpec";

function easingFor(segment: TimedSegment) {
  return segment.easing ? Easing.bezier(...segment.easing) : Easing.linear;
}

/**
 * Balance number for the first-expense moment. Renders `text` as-is until
 * `play` turns true, then counts from 0 to `text` once (0–280 ms). With reduce
 * motion the final value shows instantly. Render inside the styled number Text.
 */
export function CountUpText({ text, play, reduceMotion }: {
  text: string;
  play: boolean;
  reduceMotion: boolean;
}) {
  const [frame, setFrame] = useState<string | null>(null);
  const playedRef = useRef(false);

  useEffect(() => {
    if (!play || playedRef.current) return;
    playedRef.current = true;
    const plan = firstExpenseMotionPlan(reduceMotion).countUp;
    if (!plan.enabled) return;
    const finalText = text;
    // Text content cannot run on the native driver; the listener only formats a string.
    const progress = new Animated.Value(0);
    setFrame(countUpFrameText(finalText, 0));
    const id = progress.addListener(({ value }) => {
      setFrame(value >= 1 ? null : countUpFrameText(finalText, value));
    });
    const animation = Animated.timing(progress, {
      toValue: 1,
      delay: plan.delay,
      duration: plan.duration,
      easing: easingFor(plan),
      useNativeDriver: false,
    });
    animation.start(() => setFrame(null));
    return () => {
      animation.stop();
      progress.removeListener(id);
      setFrame(null);
    };
    // Plays once; later text changes render directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [play]);

  // Plain string so the parent number Text keeps its colour, size and tabular figures.
  return <>{frame ?? text}</>;
}

/**
 * Card under the balance after the viewer's first expense. Mounted in the same
 * render as the count-up so its space is reserved before it becomes visible;
 * it rises 12 px and fades in (60–300 ms) on the native driver, then one light
 * haptic fires at 300 ms. Reduce motion: fade only (150 ms linear), haptic
 * still fires.
 */
export function FirstExpenseCard({ title, reduceMotion, onDismiss, children, testID }: {
  title: string;
  reduceMotion: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  const plan = firstExpenseMotionPlan(reduceMotion);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1,
      delay: plan.card.delay,
      duration: plan.card.duration,
      easing: easingFor(plan.card),
      useNativeDriver: true,
    });
    animation.start();
    const haptic = setTimeout(lightImpact, plan.hapticAt);
    return () => {
      animation.stop();
      clearTimeout(haptic);
    };
    // Plays once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Animated.View
      testID={testID ?? "first-expense-card"}
      style={{
        opacity: progress,
        transform: [{
          translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [plan.card.riseFrom, 0] }),
        }],
      }}
    >
      <View style={styles.header}>
        <Text
          variant="titleSmall"
          accessibilityRole="header"
          style={{ color: theme.colors.onSurface, flex: 1 }}
          testID="first-expense-card-title"
        >
          {title}
        </Text>
        <Pressable
          onPress={onDismiss}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          testID="first-expense-card-dismiss"
        >
          <MaterialCommunityIcons name="close" size={20} color={theme.colors.onSurfaceVariant} />
        </Pressable>
      </View>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 32,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
});
