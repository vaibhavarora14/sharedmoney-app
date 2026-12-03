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

Deno.test("cleanup banner shows day 45, counts down, then says tomorrow on day 59", () => {
  const activity = new Date("2025-11-16T00:00:00.000Z");
  const day = (n: number, extraMs = 0) => new Date(activity.getTime() + n * 86_400_000 + extraMs);

  assertEquals(guestCleanupBanner(activity, day(44)), null);
  assertEquals(guestCleanupBanner(activity, day(45, -1)), null);

  const day45 = guestCleanupBanner(activity, new Date("2025-12-31T00:00:00.000Z"));
  assertEquals(day45, {
    show: true,
    title: "Your guest data will be deleted in 15 days",
    body:
      "You haven't added or changed anything in 45 days. Sign in to keep your groups and expenses, or add something to keep them for another 60 days.",
  });
  assertEquals(day45?.title, GUEST_PRIVACY_DRAFT.bannerDay45Title);
  assertEquals(day45?.body, GUEST_PRIVACY_DRAFT.bannerDay45Body);
  assertEquals(guestCleanupBanner(activity, day(45, 86_400_000 - 1))?.title, day45?.title);

  assertEquals(guestCleanupBanner(activity, day(46)), {
    show: true,
    title: "Your guest data will be deleted in 14 days",
    body: "Sign in to keep your groups and expenses.",
  });
  assertEquals(guestCleanupBanner(activity, day(50)), {
    show: true,
    title: "Your guest data will be deleted in 10 days",
    body: "Sign in to keep your groups and expenses.",
  });
  assertEquals(
    guestCleanupBanner(activity, day(58))?.title,
    "Your guest data will be deleted in 2 days",
  );

  const lastDay = {
    show: true,
    title: "Your guest data will be deleted tomorrow",
    body: "Sign in now to keep it.",
  };
  assertEquals(guestCleanupBanner(activity, day(59)), lastDay);
  assertEquals(guestCleanupBanner(activity, day(60, -1)), lastDay);

  assertEquals(guestCleanupBanner(activity, new Date("2026-01-15T00:00:00.000Z")), null);
  assertEquals(guestCleanupBanner(activity, day(61)), null);
});

Deno.test("merge copy names the account and counts without guessing", () => {
  const tail =
    "Nothing in your account is changed or removed. Your guest account will then be deleted.";
  assertEquals(guestMergeCopy({ provider: "google", groups: 2, expenses: 6, payments: 1 }), {
    title: "You already have a SharedMoney account",
    body:
      `This Google account is already signed up. Move your guest data into it?\n\nWe'll add your 2 groups, 6 expenses and 1 payment to your account. ${tail}`,
  });
  assertEquals(
    guestMergeCopy({ email: "fixture@example.com", provider: "email", groups: 1, expenses: 1, payments: 3 }).body,
    `fixture@example.com is already signed up. Move your guest data into it?\n\nWe'll add your 1 group, 1 expense and 3 payments to your account. ${tail}`,
  );
  assertEquals(
    guestMergeCopy({ provider: "apple", groups: 2, expenses: 6, payments: 0 }).body,
    `This Apple account is already signed up. Move your guest data into it?\n\nWe'll add your 2 groups and 6 expenses to your account. ${tail}`,
  );
  assertEquals(
    guestMergeCopy({ provider: "phone", groups: 1 }).body,
    `Move your guest data into it?\n\nWe'll add your 1 group to your account. ${tail}`,
  );
  assertEquals(
    guestMergeCopy().body,
    `Move your guest data into it?\n\nWe'll add your guest data to your account. ${tail}`,
  );
});

Deno.test("expense events tag guests and the real-creator metric excludes them", () => {
  assertEquals(guestEventProps({ is_anonymous: true }), { is_guest: true });
  assertEquals(guestEventProps({ is_anonymous: false }), {});
  assertEquals(isGuestUser(null), false);
  assertEquals(REAL_EXPENSE_CREATORS_FILTER.includes("is_guest != true"), true);
  assertEquals(GUEST_PRIVACY_DRAFT.status, "draft-not-approved");
});
