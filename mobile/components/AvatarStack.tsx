import React from "react";
import { StyleSheet, View } from "react-native";
import { Text, useTheme } from "react-native-paper";
import type { DensePerson } from "../utils/denseListPeople";
import { dedupeDenseStackPeople } from "../utils/denseListPeople";
import {
  DENSE_STACK_AVATAR_SIZE,
  DENSE_STACK_OVERLAP,
  DENSE_STACK_RING,
  DENSE_TX_STACK_MAX,
  denseCardSurface,
  denseCountChipPalette,
  denseStackReservedWidth,
} from "../utils/denseListTokens";
import { PersonAvatar } from "./PersonAvatar";

interface AvatarStackProps {
  people: DensePerson[];
  size?: number;
  max?: number;
  viewerUserId?: string | null;
}

/** Fixed column so every title starts at the same x (one face + optional +N). */
export function DenseAvatarSlot({
  children,
  size = DENSE_STACK_AVATAR_SIZE,
}: {
  children: React.ReactNode;
  size?: number;
}) {
  return (
    <View
      style={{
        width: denseStackReservedWidth(size),
        height: size,
        flexShrink: 0,
        justifyContent: "center",
      }}
    >
      {children}
    </View>
  );
}

export const AvatarStack: React.FC<AvatarStackProps> = ({
  people,
  size = DENSE_STACK_AVATAR_SIZE,
  max = DENSE_TX_STACK_MAX,
  viewerUserId = null,
}) => {
  const theme = useTheme();
  const ringColor = denseCardSurface(theme).backgroundColor;
  const chip = denseCountChipPalette(theme.dark);
  const unique = dedupeDenseStackPeople(people, viewerUserId);
  const face = unique[0];
  const extra = Math.max(0, unique.length - max);
  const overlapping = extra > 0;
  const step = size - DENSE_STACK_OVERLAP;
  const width = overlapping ? size + step : size;
  const inner = overlapping ? size - 2 * DENSE_STACK_RING : size;

  if (!face) return <View style={[styles.stack, { width: size, height: size }]} />;

  return (
    <View
      style={[styles.stack, { width, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View
        style={[
          styles.slot,
          {
            left: 0,
            zIndex: 1,
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: overlapping ? ringColor : "transparent",
            padding: overlapping ? DENSE_STACK_RING : 0,
          },
        ]}
      >
        <PersonAvatar
          name={face.name}
          uri={face.avatarUrl}
          personKey={face.key}
          size={inner}
        />
      </View>
      {overlapping ? (
        <View
          style={[
            styles.slot,
            styles.extra,
            {
              left: step,
              zIndex: 2,
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: ringColor,
              padding: DENSE_STACK_RING,
            },
          ]}
        >
          <View
            style={{
              width: inner,
              height: inner,
              borderRadius: inner / 2,
              backgroundColor: chip.fill,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text
              variant="labelSmall"
              style={{ color: chip.ink, fontWeight: "700" }}
            >
              {`+${extra}`}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  stack: {
    position: "relative",
    flexShrink: 0,
  },
  slot: {
    position: "absolute",
    top: 0,
  },
  extra: {
    alignItems: "center",
    justifyContent: "center",
  },
});
