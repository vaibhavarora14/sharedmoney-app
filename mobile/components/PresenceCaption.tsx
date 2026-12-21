import React from "react";
import { Text, useTheme } from "react-native-paper";
import { DENSE_TITLE_SUBLINE_GAP } from "../utils/denseListTokens";

interface PresenceCaptionProps {
  /** Caption text (e.g. "Invited"). Renders nothing when empty. */
  caption?: string | null;
  testID?: string;
}

/**
 * Small muted sub-label under a person's name ("Invited" / "Not on SharedMoney").
 * One style shared by Detail, Split, Balances and Settle (#622).
 */
export const PresenceCaption: React.FC<PresenceCaptionProps> = ({
  caption,
  testID,
}) => {
  const theme = useTheme();
  if (!caption) return null;
  return (
    <Text
      variant="labelMedium"
      numberOfLines={1}
      testID={testID}
      style={{
        color: theme.colors.onSurfaceVariant,
        fontSize: 13,
        lineHeight: 16,
        marginTop: DENSE_TITLE_SUBLINE_GAP,
      }}
    >
      {caption}
    </Text>
  );
};
