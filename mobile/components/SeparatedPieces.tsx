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
  /**
   * Own screen-reader stop with the one-line label (default). Pass false when a
   * parent is already `accessible` and reads this text, so Android TalkBack does
   * not stop on it twice (used-link rows, #749).
   */
  accessible?: boolean;
}

/**
 * True when every piece plus the separators between them fits on one line of
 * `available` width. Unknown widths count as "fits", so the first frame looks
 * like the one-line text. A 2 px margin covers rounding (react-native-web
 * reports whole-pixel offsetWidth for each run), so a line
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
  return total <= available - 2;
}

/** Display only: a stacked piece starts its own line, so it starts with a capital. */
export function stackedPiece(piece: string): string {
  return piece.charAt(0).toLocaleUpperCase() + piece.slice(1);
}

/**
 * The root always takes the full column width, independent of its content, so
 * `available` is the column width in both layouts. Content-sized, it shrank to
 * the widest stacked piece and never re-joined after the window widened (#749).
 */
const FULL_WIDTH = { alignSelf: "stretch", width: "100%" } as const;
const ONE_LINE = { ...FULL_WIDTH, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline" } as const;
const STACKED = { ...FULL_WIDTH, flexDirection: "column", alignItems: "flex-start" } as const;

/**
 * "Single use · expires 25 Dec" that never leaves the "·" at the end or start
 * of a line (#749). The pieces are separate text runs: on one line when they
 * fit, with the separator between them; otherwise one piece per line and no
 * separator; stacked pieces start with a capital ("Expires 25 Dec"). Works the same on native and react-native-web (it only uses
 * onLayout widths). Screen readers get the whole one-line text.
 */
export const SeparatedPieces: React.FC<SeparatedPiecesProps> = ({
  pieces,
  testID,
  accessibilityLabel,
  variant = "bodyMedium",
  style,
  maxLines = 2,
  accessible = true,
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
      accessible={accessible}
      accessibilityRole={accessible ? "text" : undefined}
      accessibilityLabel={accessible ? label : undefined}
      onLayout={(event: LayoutEvent) => {
        const width = event.nativeEvent.layout.width;
        setAvailable((previous) => (previous === width ? previous : width));
      }}
      style={oneLine ? ONE_LINE : STACKED}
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
            {oneLine ? piece : stackedPiece(piece)}
          </Text>
        </React.Fragment>
      ))}
    </View>
  );
};
