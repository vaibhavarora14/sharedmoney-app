import React from "react";
import { StyleProp, TextStyle, View } from "react-native";
import { Text } from "react-native-paper";

export const PIECE_SEPARATOR = " · ";

type LayoutEvent = { nativeEvent: { layout: { width: number } } };

interface SeparatedPiecesProps {
  /** Short pieces, e.g. ["Single use", "expires 25 Dec"]. */
  pieces: ReadonlyArray<string>;
  testID?: string;
  /** Defaults to the pieces joined with " · " (the one-line text). */
  accessibilityLabel?: string;
  variant?: React.ComponentProps<typeof Text>["variant"];
  style?: StyleProp<TextStyle>;
  /**
   * Line cap for a stacked piece (default 2; a piece sharing the line gets 1).
   * Null: no cap, the pieces wrap freely (used-link rows, #749).
   */
  maxLines?: number | null;
}

/**
 * True when every piece plus the separators between them fits on one line of
 * `available` width. Unknown widths count as "fits", so the first frame looks
 * like the one-line text. A 1 px margin covers sub-pixel rounding, so a line
 * that only just fits goes to the stacked form instead of wrapping.
 */
export function piecesFitOnOneLine(
  pieceWidths: ReadonlyArray<number | undefined>,
  separatorWidth: number | undefined,
  available: number | undefined,
): boolean {
  if (available === undefined || separatorWidth === undefined) return true;
  if (pieceWidths.some((width) => width === undefined)) return true;
  const total = (pieceWidths as number[]).reduce((sum, width) => sum + width, 0)
    + separatorWidth * Math.max(pieceWidths.length - 1, 0);
  return total <= available - 1;
}

/**
 * "Single use · expires 25 Dec" that never leaves the "·" at the end or start
 * of a line (#749). The pieces are separate text runs: on one line when they
 * fit, with the separator between them; otherwise one piece per line and no
 * separator. Works the same on native and react-native-web (it only uses
 * onLayout widths). Screen readers get the whole one-line text.
 */
export const SeparatedPieces: React.FC<SeparatedPiecesProps> = ({
  pieces,
  testID,
  accessibilityLabel,
  variant = "bodyMedium",
  style,
  maxLines = 2,
}) => {
  const [available, setAvailable] = React.useState<number | undefined>(undefined);
  const [separatorWidth, setSeparatorWidth] = React.useState<number | undefined>(undefined);
  const [pieceWidths, setPieceWidths] = React.useState<Record<number, number>>({});

  const widths = pieces.map((_, index) => pieceWidths[index]);
  const oneLine = pieces.length < 2 || piecesFitOnOneLine(widths, separatorWidth, available);
  const label = accessibilityLabel ?? pieces.join(PIECE_SEPARATOR);

  const measurePiece = (index: number) => (event: LayoutEvent) => {
    const width = event.nativeEvent.layout.width;
    setPieceWidths((previous) => (previous[index] === width ? previous : { ...previous, [index]: width }));
  };

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="text"
      accessibilityLabel={label}
      onLayout={(event: LayoutEvent) => {
        const width = event.nativeEvent.layout.width;
        setAvailable((previous) => (previous === width ? previous : width));
      }}
      style={oneLine
        ? { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline" }
        : { flexDirection: "column", alignItems: "flex-start" }}
    >
      {pieces.map((piece, index) => (
        <React.Fragment key={`${index}:${piece}`}>
          {oneLine && index > 0 ? (
            <Text
              variant={variant}
              style={style}
              testID={testID ? `${testID}-separator` : undefined}
              onLayout={(event: LayoutEvent) => {
                const width = event.nativeEvent.layout.width;
                setSeparatorWidth((previous) => (previous === width ? previous : width));
              }}
            >
              {PIECE_SEPARATOR}
            </Text>
          ) : null}
          <Text
            variant={variant}
            style={style}
            testID={testID ? `${testID}-piece-${index}` : undefined}
            numberOfLines={maxLines === null ? undefined : oneLine && pieces.length > 1 ? 1 : maxLines}
            ellipsizeMode={maxLines === null ? undefined : "tail"}
            onLayout={measurePiece(index)}
          >
            {piece}
          </Text>
        </React.Fragment>
      ))}
    </View>
  );
};
