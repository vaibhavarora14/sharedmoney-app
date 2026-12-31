import { assertEquals } from "jsr:@std/assert@1";
import { type GroupMenuAccess, groupMenuItems, groupSettingsRows } from "./groupMenu.ts";

const owner: GroupMenuAccess = {
  isActiveMember: true,
  isFormerMember: false,
  isArchivedForMe: false,
  isOwner: true,
  hiddenLedger: false,
  isDirect: false,
  publicYouOweEnabled: false,
  canImportSplitwise: true,
  groupBudgetsEnabled: false,
};

Deno.test("menu: an owner gets exactly the five items, in order", () => {
  assertEquals(groupMenuItems(owner), ["people", "share-summary", "export", "settings", "leave"]);
});

Deno.test("menu: a member who is not the owner keeps the five items", () => {
  assertEquals(groupMenuItems({ ...owner, isOwner: false }), ["people", "share-summary", "export", "settings", "leave"]);
});

Deno.test("menu: a former member only gets Export and Group settings", () => {
  const former = { ...owner, isActiveMember: false, isFormerMember: true, isOwner: false };
  assertEquals(groupMenuItems(former), ["export", "settings"]);
  assertEquals(groupSettingsRows(former), ["remove-from-lists"]);
});

Deno.test("menu: someone who is neither member nor former member gets no menu", () => {
  assertEquals(groupMenuItems({ ...owner, isActiveMember: false }), []);
});

Deno.test("settings: every old menu item is on Group settings for an owner", () => {
  assertEquals(groupSettingsRows(owner), [
    "edit-details",
    "stats",
    "rates",
    "default-split",
    "balance-nudges",
    "recurring",
    "settlement-currency",
    "import-splitwise",
    "archive",
  ]);
});

Deno.test("settings: Edit group details stays owner-only", () => {
  assertEquals(groupSettingsRows({ ...owner, isOwner: false }).includes("edit-details"), false);
});

Deno.test("settings: hidden ledgers hide edit, default split, nudges and recurring", () => {
  const direct = { ...owner, hiddenLedger: true, isDirect: true, publicYouOweEnabled: true };
  assertEquals(groupSettingsRows(direct), [
    "stats",
    "rates",
    "settlement-currency",
    "share-balance-link",
    "import-splitwise",
    "archive",
  ]);
});

Deno.test("settings: Share balance link needs a direct ledger and its switch", () => {
  assertEquals(groupSettingsRows({ ...owner, isDirect: true }).includes("share-balance-link"), false);
  assertEquals(groupSettingsRows({ ...owner, publicYouOweEnabled: true }).includes("share-balance-link"), false);
});

Deno.test("settings: Import from Splitwise only when the app offers it", () => {
  assertEquals(groupSettingsRows({ ...owner, canImportSplitwise: false }).includes("import-splitwise"), false);
});

Deno.test("settings: archived groups offer Unarchive and Remove from my lists", () => {
  const rows = groupSettingsRows({ ...owner, isArchivedForMe: true });
  assertEquals(rows.includes("archive"), false);
  assertEquals(rows.slice(-2), ["unarchive", "remove-from-lists"]);
});

Deno.test("settings: Budget sits right after Default split when the flag is on", () => {
  const rows = groupSettingsRows({ ...owner, groupBudgetsEnabled: true });
  assertEquals(rows.slice(rows.indexOf("default-split"), rows.indexOf("default-split") + 3), [
    "default-split",
    "budget",
    "balance-nudges",
  ]);
});

Deno.test("settings: any active member sees Budget, not only the owner", () => {
  assertEquals(groupSettingsRows({ ...owner, isOwner: false, groupBudgetsEnabled: true }).includes("budget"), true);
});

Deno.test("settings: no Budget row with the flag off or unknown", () => {
  assertEquals(groupSettingsRows(owner).includes("budget"), false);
});

Deno.test("settings: no Budget row in one-to-one and one-off ledgers", () => {
  const ledger = { ...owner, hiddenLedger: true, groupBudgetsEnabled: true };
  assertEquals(groupSettingsRows(ledger).includes("budget"), false);
  assertEquals(groupSettingsRows({ ...ledger, isDirect: true }).includes("budget"), false);
});

Deno.test("settings: a former member never sees Budget", () => {
  const former = { ...owner, isActiveMember: false, isFormerMember: true, isOwner: false, groupBudgetsEnabled: true };
  assertEquals(groupSettingsRows(former), ["remove-from-lists"]);
});

Deno.test("menu: the budget flag never changes the five-item menu", () => {
  for (const groupBudgetsEnabled of [false, true]) {
    assertEquals(groupMenuItems({ ...owner, groupBudgetsEnabled }), ["people", "share-summary", "export", "settings", "leave"]);
    assertEquals(groupMenuItems({ ...owner, isOwner: false, groupBudgetsEnabled }), [
      "people",
      "share-summary",
      "export",
      "settings",
      "leave",
    ]);
  }
});
