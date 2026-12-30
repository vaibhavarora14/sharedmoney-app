import React from "react";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { layout, spacing, typography } from "../themeTokens";
import { usesLargeTextLayout } from "../utils/largeTextLayout";
import { PersonAvatar } from "./PersonAvatar";
import { Skeleton, SkeletonGroup } from "./Skeleton";
import { useKeyboardRing } from "./StatusPanel";
import { WholeWordsText } from "./WholeWordsText";

type RowProps =
  & {
    title: string;
    detail: string;
    suffix?: string;
    addition?: string;
    unread?: boolean;
    label?: string;
    hint?: string;
    disabled?: boolean;
    loading?: boolean;
    adaptive?: boolean;
    compact?: boolean;
    keepDetail?: boolean;
    icon?: string;
    avatarUri?: string | null;
    /** Formatted magnitude without a sign. Currency and locale belong to the caller. */
    amount: string;
    onPress: () => void;
    divider?: boolean;
    testID?: string;
  }
  & (
    | { direction: "receive" | "pay" | "excluded"; spokenAmount: string }
    | { direction: "settled" }
  );

function spokenLabel(props: RowProps) {
  const { title, direction } = props;
  if (props.label) return props.label;
  let detail = [props.detail + (props.suffix ?? ""), props.addition].filter(Boolean).join(", ").replace(
    / · /g,
    ", ",
  );
  if (direction === "settled") detail = detail.replace(/\bsettled\.?$/i, "");
  if (direction === "excluded") detail = detail.replace(/you['’]re not in it\.?$/i, "");
  const balance = direction === "settled"
    ? "settled"
    : direction === "excluded"
    ? `you’re not in it, ${props.spokenAmount}`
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
  const layoutState = useRowLayout();
  const { pictureAbove, rowStyle } = layoutState;
  const [available, setAvailable] = React.useState(0);
  // Measure native glyphs rather than assuming a fixed width for currency
  // symbols or translated names. Measurements never take up a visible slot.
  const [sizes, setSizes] = React.useState<Record<string, number>>({});
  const adaptive = props.adaptive || props.suffix != null || props.addition != null;
  const picture = props.compact ? 32 : layout.picture;
  const copyWidth = available - picture - 2 * spacing.s4 - 2 * spacing.s3 - (sizes.amount ?? 0);
  const stacked = layoutState.stacked || (adaptive && available > 0 &&
    copyWidth <
      Math.max(110, (sizes.suffix ?? 0) + 36, sizes.addition ?? 0, props.keepDetail ? sizes.detail ?? 0 : 0));
  const room = stacked ? available - 2 * spacing.s4 - (pictureAbove ? 0 : picture + spacing.s3) : copyWidth;
  const wrapped = available > 0 && (sizes.detail ?? 0) + (sizes.suffix ?? 0) + (sizes.addition ?? 0) > room;
  const focus = useKeyboardRing(colors.primary, -2);
  const sign = direction === "receive" ? "+" : direction === "pay" ? "−" : "";
  const color = direction === "receive"
    ? colors.tertiary
    : direction === "pay"
    ? colors.onSecondaryContainer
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
      onLayout={adaptive ? (event) => setAvailable(event.nativeEvent.layout.width) : undefined}
      accessible
      disabled={props.disabled}
      accessibilityRole={props.disabled ? undefined : "button"}
      accessibilityLabel={spokenLabel(props)}
      accessibilityHint={props.hint}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        rowStyle,
        adaptive && { paddingVertical: 10 },
        props.compact && !stacked && { minHeight: 56 },
        { backgroundColor: pressed && !pressAccent ? colors.surfaceVariant : colors.surface },
        pressed && pressAccent &&
        { borderStartColor: colors.tertiary, borderStartWidth: spacing.s1, paddingStart: spacing.s3 },
        focus.ring,
      ]}
    >
      {icon
        ? (
          <View
            aria-hidden
            style={[styles.tile, {
              width: picture,
              height: picture,
              backgroundColor: colors.primaryContainer,
            }]}
          >
            <Icon source={icon} size={props.compact ? 18 : 22} color={colors.onPrimaryContainer} />
          </View>
        )
        : <PersonAvatar name={title} uri={avatarUri} size={layout.picture} />}
      <View style={pictureAbove ? styles.full : styles.copy} aria-hidden>
        {stacked
          ? <WholeWordsText minimumScale={0} style={titleStyle}>{title}</WholeWordsText>
          : <Text style={titleStyle} numberOfLines={1}>{title}</Text>}
        {props.compact ? null : adaptive
          ? (
            <View style={{ flexDirection: wrapped ? "column" : "row" }}>
              <View style={{ flexDirection: "row", flexShrink: 1, maxWidth: "100%" }}>
                <Text
                  style={[detailStyle, { flexShrink: 1 }]}
                  numberOfLines={props.keepDetail ? undefined : 1}
                >
                  {detail}
                </Text>
                {props.suffix ? <Text style={detailStyle}>{props.suffix}</Text> : null}
              </View>
              {props.addition
                ? (
                  <Text style={detailStyle}>
                    {wrapped
                      ? props.addition[0].toUpperCase() + props.addition.slice(1)
                      : " · " + props.addition}
                  </Text>
                )
                : null}
            </View>
          )
          : stacked
          ? <WholeWordsText minimumScale={0} style={detailStyle}>{detail}</WholeWordsText>
          : <Text style={detailStyle} numberOfLines={1}>{detail}</Text>}
        {stacked && value
          ? (
            <View style={styles.balance}>
              <WholeWordsText minimumScale={0} style={amountStyle}>{value}</WholeWordsText>
            </View>
          )
          : null}
      </View>
      {props.loading
        ? <Skeleton width={72} height={16} borderRadius={4} />
        : !stacked && value
        ? (
          <View style={styles.trailing} aria-hidden>
            {Platform.OS === "web"
              ? <WholeWordsText minimumScale={0} style={[amountStyle, styles.right]}>{value}</WholeWordsText>
              : (
                <Text accessibilityLabel={value} numberOfLines={1} adjustsFontSizeToFit style={amountStyle}>
                  {value}
                </Text>
              )}
          </View>
        )
        : null}
      {adaptive && available > 0
        ? (
          <View pointerEvents="none" aria-hidden style={styles.measure}>
            {Object.entries({
              amount: value,
              detail,
              suffix: props.suffix ?? "",
              addition: props.addition ? " · " + props.addition : "",
            })
              .map(([key, copy]) => (
                <Text
                  key={key}
                  style={key === "amount" ? amountStyle : detailStyle}
                  onLayout={(event) => {
                    const measured = Math.ceil(event.nativeEvent.layout.width);
                    setSizes((old) => old[key] === measured ? old : { ...old, [key]: measured });
                  }}
                >
                  {copy}
                </Text>
              ))}
          </View>
        )
        : null}
      {props.unread
        ? (
          <View
            testID={testID + "-unread"}
            style={{
              position: "absolute",
              left: 10,
              top: 12,
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: colors.primary,
            }}
          />
        )
        : null}
      {divider
        ? (
          <View
            style={[styles.divider, pictureAbove && styles.wideDivider, {
              backgroundColor: colors.outlineVariant,
            }]}
          />
        )
        : null}
    </Pressable>
  );
}

/** One loading announcement and one reduced-motion preference for the entire group. */
export function SharedRowSkeletons({ count = 3 }: { count?: number }) {
  const { colors } = useTheme();
  const { stacked, pictureAbove, titleHeight, detailHeight, rowStyle } = useRowLayout();
  return (
    <SkeletonGroup>
      {Array.from(
        { length: count },
        (_, index) => (
          <View key={index} style={[rowStyle, { backgroundColor: colors.surface }]}>
            <Skeleton width={layout.picture} height={layout.picture} borderRadius={20} />
            <View style={pictureAbove ? styles.full : styles.copy}>
              <View style={{ height: titleHeight, justifyContent: "center" }}>
                <Skeleton width="48%" height={12} />
              </View>
              <View style={{ height: detailHeight, justifyContent: "center" }}>
                <Skeleton width="68%" height={10} />
              </View>
              {stacked
                ? (
                  <View style={[styles.balance, { height: titleHeight, justifyContent: "center" }]}>
                    <Skeleton width={58} height={12} />
                  </View>
                )
                : null}
            </View>
            {!stacked ? <Skeleton width={58} height={12} /> : null}
            {index < count - 1
              ? (
                <View
                  style={[styles.divider, pictureAbove && styles.wideDivider, {
                    backgroundColor: colors.outlineVariant,
                  }]}
                />
              )
              : null}
          </View>
        ),
      )}
    </SkeletonGroup>
  );
}

const styles = StyleSheet.create({
  measure: {
    position: "absolute",
    opacity: 0,
    width: 10000,
    height: 0,
    overflow: "hidden",
    alignItems: "flex-start",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.s4,
    gap: spacing.s3,
  },
  tile: {
    width: layout.picture,
    height: layout.picture,
    borderRadius: spacing.s3,
    alignItems: "center",
    justifyContent: "center",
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
    position: "absolute",
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    left: spacing.s4 + layout.picture + spacing.s3,
    right: spacing.s4,
  },
  wideDivider: { left: spacing.s4 },
});
