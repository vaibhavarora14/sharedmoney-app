import { assertEquals } from "jsr:@std/assert@1";
import { GUEST_PRIVACY_DRAFT } from "./guestPrivacyDraft.ts";
import {
  REAL_EXPENSE_CREATORS_FILTER,
  guestCleanupBanner,
  guestCleanupVisible,
  guestCollisionName,
  guestEntryVisible,
  shouldRequestGuestCaptcha,
  guestEventProps,
  guestMergeCopy,
  shortGuestId,
  guestSignInCopy,
  guestUpgradePath,
  isGuestUser,
  keepDataCounts,
  planGuestGroups,
  readFlagOverride,
  stripShareLinks,
} from "./guestMode.ts";

Deno.test("guest captcha is requested only on web when a site key exists", () => {
  assertEquals(shouldRequestGuestCaptcha(undefined, "web"), false);
  assertEquals(shouldRequestGuestCaptcha("", "web"), false);
  assertEquals(shouldRequestGuestCaptcha("  ", "web"), false);
  assertEquals(shouldRequestGuestCaptcha("site-key", "ios"), false);
  assertEquals(shouldRequestGuestCaptcha("site-key", "android"), false);
  assertEquals(shouldRequestGuestCaptcha("site-key", "web"), true);
});

Deno.test("guest entry and cleanup flags default off", () => {
  assertEquals(readFlagOverride(undefined), null);
  assertEquals(readFlagOverride(""), null);
  assertEquals(readFlagOverride("true"), true);
  assertEquals(readFlagOverride("false"), false);
  assertEquals(guestEntryVisible({ envOverride: null, remoteEnabled: false }), false);
  assertEquals(guestEntryVisible({ envOverride: null, remoteEnabled: true }), true);
  assertEquals(guestEntryVisible({ envOverride: false, remoteEnabled: true }), false);
  assertEquals(guestEntryVisible({ envOverride: true, remoteEnabled: false }), true);
  assertEquals(guestCleanupVisible({ envOverride: null, remoteEnabled: false }), false);
});

Deno.test("linking keeps the same user and an existing identity asks to merge", () => {
  assertEquals(guestUpgradePath({
    errorCode: null,
    errorMessage: null,
    sameUserId: true,
    stillAnonymous: false,
  }), "link");
  assertEquals(guestUpgradePath({
    errorCode: "identity_already_exists",
    errorMessage: "Identity already exists",
    sameUserId: true,
    stillAnonymous: true,
  }), "merge");
  assertEquals(guestUpgradePath({
    errorCode: "email_exists",
    errorMessage: "A user with this email address has already been registered",
    sameUserId: false,
    stillAnonymous: true,
  }), "merge");
  assertEquals(guestUpgradePath({
    errorCode: "server_error",
    errorMessage: "unavailable",
    sameUserId: true,
    stillAnonymous: true,
  }), "failed");
});

Deno.test("same-name guest groups are suffixed and existing names are not rewritten", () => {
  assertEquals(guestCollisionName("Flat 4B", ["Flat 4B"]), "Flat 4B (guest)");
  assertEquals(
    guestCollisionName("Flat 4B", ["Flat 4B", "Flat 4B (guest)"]),
    "Flat 4B (guest 2)",
  );
  assertEquals(
    planGuestGroups(["Goa trip", "Flat 4B"], ["Flat 4B"]),
    [
      { name: "Goa trip", renamed: false, note: null },
      { name: "Flat 4B (guest)", renamed: true, note: "Same name, kept separate" },
    ],
  );
});

Deno.test("plain-text share drops links and keeps the balance sentence", () => {
  const message = [
    "Hi Rahul, quick one from Goa trip: you owe me ₹1,600.",
    "",
    "https://sharedmoney.app/join/secret-token",
  ].join("\n");
  const plain = stripShareLinks(message);
  assertEquals(plain.includes("http"), false);
  assertEquals(plain.includes("you owe me ₹1,600"), true);
});

Deno.test("sign-in sheet copy names the blocked action", () => {
  assertEquals(guestSignInCopy("invite", "Rahul").title, "Sign in to invite Rahul");
  assertEquals(guestSignInCopy("export", "Goa trip").title, "Sign in to export Goa trip");
  assertEquals(guestSignInCopy("remind", "Rahul").title, "Sign in to remind Rahul");
  assertEquals(
    guestSignInCopy("chip", keepDataCounts(2, 6)).body,
    "Sign in to keep 2 groups and 6 expenses and use them on any device.",
  );
  assertEquals(guestSignInCopy("cap_groups").title, "Sign in to add more");
});

Deno.test("Keep your data never says 0 expenses; 1 and many keep their counts", () => {
  assertEquals(keepDataCounts(1, 0), "");
  assertEquals(
    guestSignInCopy("chip", keepDataCounts(1, 0)).body,
    "Sign in to keep your groups and expenses and use them on any device.",
  );
  assertEquals(guestSignInCopy("chip", keepDataCounts(1, 0)).body.includes("0 expenses"), false);
  assertEquals(
    guestSignInCopy("chip", keepDataCounts(1, 1)).body,
    "Sign in to keep 1 group and 1 expense and use them on any device.",
  );
  assertEquals(
    guestSignInCopy("chip", keepDataCounts(1, 3)).body,
    "Sign in to keep 1 group and 3 expenses and use them on any device.",
  );
});

Deno.test("cleanup banner uses a real date, then escalates the title on day 59", () => {
  const activity = new Date("2025-11-16T00:00:00.000Z");
  const day = (n: number, extraMs = 0) => new Date(activity.getTime() + n * 86_400_000 + extraMs);
  const dated = {
    show: true,
    title: "Sign in by 15 Jan to keep your data",
    body: "Unused guest data is deleted after 60 days.",
    showNotNow: true,
  };

  assertEquals(guestCleanupBanner(activity, day(44)), null);
  assertEquals(guestCleanupBanner(activity, day(45, -1)), null);

  const day45 = guestCleanupBanner(activity, new Date("2025-12-31T00:00:00.000Z"));
  assertEquals(day45, dated);
  assertEquals(guestCleanupBanner(activity, day(45, 86_400_000 - 1)), dated);
  assertEquals(guestCleanupBanner(activity, day(46)), dated);
  assertEquals(guestCleanupBanner(activity, day(50)), dated);
  assertEquals(guestCleanupBanner(activity, day(58)), dated);

  const lastDay = {
    show: true,
    title: "Sign in today to keep your data",
    body: "Unused guest data is deleted after 60 days.",
    showNotNow: false,
  };
  assertEquals(guestCleanupBanner(activity, day(59)), lastDay);
  assertEquals(guestCleanupBanner(activity, day(60, -1)), lastDay);

  assertEquals(guestCleanupBanner(activity, new Date("2026-01-15T00:00:00.000Z")), null);
  assertEquals(guestCleanupBanner(activity, day(61)), null);
});

Deno.test("merge copy names counts and keeps the approved title", () => {
  const tail = "Nothing in your account changes.";
  assertEquals(guestMergeCopy({ provider: "google", groups: 2, expenses: 6, payments: 1 }), {
    title: "You already have an account",
    body: `Bring 2 groups, 6 expenses and 1 payment from this phone into it? ${tail}`,
  });
  assertEquals(
    guestMergeCopy({ email: "fixture@example.com", provider: "email", groups: 1, expenses: 1, payments: 3 }).body,
    `Bring 1 group, 1 expense and 3 payments from this phone into it? ${tail}`,
  );
  assertEquals(
    guestMergeCopy({ provider: "apple", groups: 2, expenses: 6, payments: 0 }).body,
    `Bring 2 groups and 6 expenses from this phone into it? ${tail}`,
  );
  assertEquals(
    guestMergeCopy({ provider: "phone", groups: 1 }).body,
    `Bring 1 group from this phone into it? ${tail}`,
  );
  assertEquals(
    guestMergeCopy().body,
    `Bring this phone's data into it? ${tail}`,
  );
});

Deno.test("short guest ID is the first eight hex characters", () => {
  assertEquals(shortGuestId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), "aaaaaaaa");
  assertEquals(shortGuestId("abcdef01-2345-6789-abcd-ef0123456789"), "abcdef01");
});

Deno.test("expense events tag guests and the real-creator metric excludes them", () => {
  assertEquals(guestEventProps({ is_anonymous: true }), { is_guest: true });
  assertEquals(guestEventProps({ is_anonymous: false }), {});
  assertEquals(isGuestUser(null), false);
  assertEquals(REAL_EXPENSE_CREATORS_FILTER.includes("is_guest != true"), true);
  assertEquals(GUEST_PRIVACY_DRAFT.status, "draft-not-approved");
});
