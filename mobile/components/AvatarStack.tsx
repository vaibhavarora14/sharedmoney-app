import React from "react";
import { StyleSheet, View } from "react-native";
import { Text, useTheme } from "react-native-paper";
import type { DensePerson } from "../utils/denseListPeople";
import { dedupeDenseStackPeople, isViewerDensePerson } from "../utils/denseListPeople";
import {
  DENSE_STACK_AVATAR_SIZE,
  DENSE_STACK_OVERLAP,
  DENSE_STACK_RING,
  DENSE_TX_STACK_MAX,
  denseCardSurface,
  denseCountChipPalette,
  denseStackReservedWidth,
} from "../utils/denseListTokens";
import { avatarGlyph } from "../utils/personInitials";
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
        overflow: "visible",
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
  const chip = denseCountChipPalette(theme);
  const unique = dedupeDenseStackPeople(people, viewerUserId);
  const face = unique[0];
  const extra = Math.max(0, unique.length - max);
  const overlapping = extra > 0;
  const step = size - DENSE_STACK_OVERLAP;
  const width = overlapping ? size + step : size;

  if (!face) return <View style={[styles.stack, { width: size, height: size }]} />;

  const viewerFace = isViewerDensePerson(face, viewerUserId);
  const glyph = avatarGlyph(face.name, {
    others: viewerFace ? unique.slice(1).map((person) => person.name) : [],
  });

  return (
    <View
      style={[styles.stack, { width, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {overlapping ? (
        <View
          style={[
            styles.slot,
            styles.chip,
            {
              left: step,
              zIndex: 1,
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: chip.fill,
            },
          ]}
        >
          <Text
            variant="labelSmall"
            style={{ color: chip.ink, fontWeight: "700" }}
          >
            {`+${extra}`}
          </Text>
        </View>
      ) : null}
      <View
        style={[
          styles.slot,
          {
            left: 0,
            zIndex: 2,
            width: size,
            height: size,
          },
        ]}
      >
        <PersonAvatar
          name={face.name}
          uri={face.avatarUrl}
          personKey={face.key}
          size={size}
          glyph={glyph}
        />
        {overlapping ? (
          <View
            pointerEvents="none"
            style={[
              styles.ring,
              {
                borderRadius: size / 2,
                borderWidth: DENSE_STACK_RING,
                borderColor: ringColor,
              },
            ]}
          />
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  stack: {
    position: "relative",
    flexShrink: 0,
    overflow: "visible",
  },
  slot: {
    position: "absolute",
    top: 0,
  },
  chip: {
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
});
