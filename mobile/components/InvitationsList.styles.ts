import { StyleSheet } from "react-native";

export const styles = StyleSheet.create({
  memberCardRemoving: {
    opacity: 0.7,
  },
  // DenseListCard's body is a row: take the width the card gives and let the
  // text column shrink, so the cancel button keeps the card's right padding
  // at 320 px (#741).
  memberContent: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  memberLeft: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
    marginRight: 8,
  },
  memberRight: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  actionSlot: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  memberName: {
    marginBottom: 2,
  },
  // DenseListCard's body is a row, so the history card wraps its row and
  // action in one column that takes the whole width and may shrink.
  historyCard: {
    flex: 1,
    minWidth: 0,
    flexDirection: "column",
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  historyText: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
    marginRight: 8,
  },
  historyAction: {
    flexDirection: "row",
    alignSelf: "stretch",
    paddingLeft: 48,
    marginTop: 4,
  },
  removeMemberButton: {
    margin: 0,
    width: 40,
    height: 40,
  },
});
