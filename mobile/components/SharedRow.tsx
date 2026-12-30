import React from "react";
import { Platform, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { layout, spacing, typography } from "../themeTokens";
import { usesLargeTextLayout } from "../utils/largeTextLayout";
import { PersonAvatar } from "./PersonAvatar";
import { Skeleton, SkeletonGroup } from "./Skeleton";
import { useKeyboardRing } from "./StatusPanel";
import { WholeWordsText } from "./WholeWordsText";

type RowProps = {
  title: string;
  detail: string;
  icon?: string;
  avatarUri?: string | null;
  /** Formatted magnitude without a sign. Currency and locale belong to the caller. */
  amount: string;
  onPress: () => void;
  divider?: boolean;
  testID?: string;
} & (
  | { direction: "receive" | "pay" | "excluded"; spokenAmount: string }
  | { direction: "settled" }
);

function spokenLabel(props: RowProps) {
  const { title, direction } = props;
  let detail = props.detail.replace(/ · /g, ", ");
  if (direction === "settled") detail = detail.replace(/\bsettled\.?$/i, "");
  if (direction === "excluded") detail = detail.replace(/you['’]re not in it\.?$/i, "");
  const balance = direction === "settled" ? "settled"
    : direction === "excluded" ? `you’re not in it, ${props.spokenAmount}`
    : `${direction === "receive" ? "owes you" : "you owe"} ${props.spokenAmount}`;
  return [title, detail.replace(/[.,\s]+$/, ""), balance].filter(Boolean).join(", ");
}

function useRowLayout() {
  const { fontScale } = useWindowDimensions();
  const stacked = usesLargeTextLayout(fontScale);
  const pictureAbove = fontScale >= 1.8;
  // Reserve the three single-line text slots while the data is loading.
  // Longer content may still expand the row.
  const titleHeight = typography.rowTitle.lineHeight * fontScale;
  const detailHeight = typography.rowDetail.lineHeight * fontScale;
  const minHeight = stacked
    ? 3 * spacing.s3 + titleHeight * 2 + detailHeight + (pictureAbove ? layout.picture + spacing.s3 : 0)
    : layout.rowHeight;
  const rowStyle = [styles.row, stacked && styles.stacked, pictureAbove && styles.vertical, { minHeight }];
  return { stacked, pictureAbove, titleHeight, detailHeight, rowStyle };
}

export function SharedRow(props: RowProps) {
  const { title, detail, amount, icon, avatarUri, direction, onPress, testID, divider } = props;
  const { colors, dark } = useTheme();
  const { stacked, pictureAbove, rowStyle } = useRowLayout();
  const focus = useKeyboardRing(colors.primary, -2);
  const sign = direction === "receive" ? "+" : direction === "pay" ? "−" : "";
  const color = direction === "receive" ? colors.tertiary
    : direction === "pay" ? colors.onSecondaryContainer
    : colors.onSurfaceVariant;
  // The light receive amount needs the white surface even while pressed.
  const pressAccent = !dark && direction === "receive";
  const titleStyle = [typography.rowTitle, icon ? styles.medium : null, { color: colors.onSurface }];
  const detailStyle = [typography.rowDetail, { color: colors.onSurfaceVariant }];
  const amountStyle = [styles.amount, !sign && styles.medium, { color }];
  const value = sign + amount;

  return (
    <Pressable
      {...focus.events}
      accessible
      accessibilityRole="button"
      accessibilityLabel={spokenLabel(props)}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        rowStyle,
        { backgroundColor: pressed && !pressAccent ? colors.surfaceVariant : colors.surface },
        pressed && pressAccent && { borderStartColor: colors.tertiary, borderStartWidth: spacing.s1, paddingStart: spacing.s3 },
        focus.ring,
      ]}
    >
      {icon ? (
        <View aria-hidden style={[styles.tile, { backgroundColor: colors.primaryContainer }]}>
          <Icon source={icon} size={22} color={colors.onPrimaryContainer} />
        </View>
      ) : <PersonAvatar name={title} uri={avatarUri} size={layout.picture} />}
      <View style={pictureAbove ? styles.full : styles.copy} aria-hidden>
        {stacked ? (
          <>
            <WholeWordsText minimumScale={0} style={titleStyle}>{title}</WholeWordsText>
            <WholeWordsText minimumScale={0} style={detailStyle}>{detail}</WholeWordsText>
            <View style={styles.balance}>
              <WholeWordsText minimumScale={0} style={amountStyle}>{value}</WholeWordsText>
            </View>
          </>
        ) : (
          <>
            <Text style={titleStyle} numberOfLines={1}>{title}</Text>
            <Text style={detailStyle} numberOfLines={1}>{detail}</Text>
          </>
        )}
      </View>
      {!stacked ? (
        <View style={styles.trailing} aria-hidden>
          {Platform.OS === "web" ? (
            <WholeWordsText minimumScale={0} style={[amountStyle, styles.right]}>{value}</WholeWordsText>
          ) : (
            <Text accessibilityLabel={value} numberOfLines={1} adjustsFontSizeToFit style={amountStyle}>{value}</Text>
          )}
        </View>
      ) : null}
      {divider ? <View style={[styles.divider, pictureAbove && styles.wideDivider, { backgroundColor: colors.outlineVariant }]} /> : null}
    </Pressable>
  );
}

/** One loading announcement and one reduced-motion preference for the entire group. */
export function SharedRowSkeletons({ count = 3 }: { count?: number }) {
  const { colors } = useTheme();
  const { stacked, pictureAbove, titleHeight, detailHeight, rowStyle } = useRowLayout();
  return (
    <SkeletonGroup>
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={[rowStyle, { backgroundColor: colors.surface }]}>
          <Skeleton width={layout.picture} height={layout.picture} borderRadius={20} />
          <View style={pictureAbove ? styles.full : styles.copy}>
            <View style={{ height: titleHeight, justifyContent: "center" }}>
              <Skeleton width="48%" height={12} />
            </View>
            <View style={{ height: detailHeight, justifyContent: "center" }}>
              <Skeleton width="68%" height={10} />
            </View>
            {stacked ? (
              <View style={[styles.balance, { height: titleHeight, justifyContent: "center" }]}>
                <Skeleton width={58} height={12} />
              </View>
            ) : null}
          </View>
          {!stacked ? <Skeleton width={58} height={12} /> : null}
          {index < count - 1 ? (
            <View style={[styles.divider, pictureAbove && styles.wideDivider, { backgroundColor: colors.outlineVariant }]} />
          ) : null}
        </View>
      ))}
    </SkeletonGroup>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row", alignItems: "center",
    paddingHorizontal: spacing.s4, gap: spacing.s3,
  },
  tile: {
    width: layout.picture, height: layout.picture, borderRadius: spacing.s3,
    alignItems: "center", justifyContent: "center",
  },
  copy: { flex: 1, minWidth: 36, overflow: "hidden" },
  stacked: { alignItems: "flex-start", paddingVertical: spacing.s3 },
  vertical: { flexDirection: "column" },
  full: { width: "100%", overflow: "hidden" },
  balance: { marginTop: spacing.s3 },
  medium: { fontWeight: "500" },
  amount: { ...typography.rowTitle, fontVariant: ["tabular-nums"] },
  right: { textAlign: "right" },
  trailing: { flexShrink: 1, overflow: "hidden" },
  divider: {
    position: "absolute", bottom: 0, height: StyleSheet.hairlineWidth,
    left: spacing.s4 + layout.picture + spacing.s3, right: spacing.s4,
  },
  wideDivider: { left: spacing.s4 },
});
