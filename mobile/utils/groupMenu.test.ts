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

Deno.test("S1/S20/S22/S35 budget requires verified ordinary active membership", () => {
  const active = { ...owner, isOwner: false, budgetVerified: true };
  const rows = groupSettingsRows(active);
  const index = rows.indexOf("budget");
  assertEquals(rows.slice(index - 1, index + 2), ["default-split", "budget", "balance-nudges"]);
  assertEquals(groupMenuItems(active), groupMenuItems(owner));
  for (const change of [{ hiddenLedger: true }, { isDirect: true }, { budgetVerified: false },
    { isActiveMember: false, isFormerMember: true }, { isActiveMember: false }]) {
    assertEquals(groupSettingsRows({ ...active, ...change }).includes("budget"), false);
  }
});
