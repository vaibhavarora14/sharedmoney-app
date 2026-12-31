/**
 * The group page's ⋮ menu and its Group settings page.
 *
 * The menu keeps five items; everything else the old menu held lives on Group
 * settings as plain rows that open the same sheets and screens. Who sees a row
 * follows the old menu's rules exactly.
 */

export type GroupMenuItemId = "people" | "share-summary" | "export" | "settings" | "leave";

export type GroupSettingsRowId =
  | "edit-details"
  | "stats"
  | "rates"
  | "default-split"
  | "budget"
  | "balance-nudges"
  | "recurring"
  | "settlement-currency"
  | "share-balance-link"
  | "import-splitwise"
  | "archive"
  | "unarchive"
  | "remove-from-lists";

export type GroupMenuAccess = {
  isActiveMember: boolean;
  isFormerMember: boolean;
  isArchivedForMe: boolean;
  isOwner: boolean;
  /** Direct/hidden ledgers have no name, default split, nudges or recurring. */
  hiddenLedger: boolean;
  isDirect: boolean;
  publicYouOweEnabled: boolean;
  canImportSplitwise: boolean;
  /**
   * The server confirmed the `group-budgets` flag for this user
   * (`feature_enabled === true`). Unknown, loading or failed is false.
   */
  groupBudgetsEnabled: boolean;
};

export function groupSettingsRows(access: GroupMenuAccess): GroupSettingsRowId[] {
  const rows: GroupSettingsRowId[] = [];
  if (access.isActiveMember) {
    if (access.isOwner && !access.hiddenLedger) rows.push("edit-details");
    rows.push("stats", "rates");
    if (!access.hiddenLedger) {
      rows.push("default-split");
      // Same visibility as Default split, plus the feature flag.
      if (access.groupBudgetsEnabled) rows.push("budget");
      rows.push("balance-nudges", "recurring");
    }
    rows.push("settlement-currency");
    if (access.isDirect && access.publicYouOweEnabled) rows.push("share-balance-link");
    if (access.canImportSplitwise) rows.push("import-splitwise");
    rows.push(access.isArchivedForMe ? "unarchive" : "archive");
  }
  if (access.isArchivedForMe || access.isFormerMember) rows.push("remove-from-lists");
  return rows;
}

export function groupMenuItems(access: GroupMenuAccess): GroupMenuItemId[] {
  const hasSettings = groupSettingsRows(access).length > 0;
  if (access.isActiveMember) {
    return ["people", "share-summary", "export", ...(hasSettings ? ["settings" as const] : []), "leave"];
  }
  if (access.isFormerMember) {
    return ["export", ...(hasSettings ? ["settings" as const] : [])];
  }
  return [];
}
