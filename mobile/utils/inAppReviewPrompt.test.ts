import { assertEquals } from "jsr:@std/assert@1";
import {
  REVIEW_PROMPT_SETTLE_DELAY_MS,
  REVIEW_REQUESTED_STORAGE_KEY,
  reviewQualifyingExpenseCountKey,
} from "./inAppReviewEligibility.ts";
import {
  maybeRequestInAppReviewAfterExpense,
  maybeRequestInAppReviewAfterSettlement,
  requestNativeStoreReview,
  type InAppReviewPromptDependencies,
  type StoreReviewModule,
} from "./inAppReviewPromptLogic.ts";

type CapturedEvent = {
  userId: string | null | undefined;
  event: string;
  properties?: Record<string, string | number | boolean | null | undefined>;
};

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => Promise.resolve(map.get(key) ?? null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
      return Promise.resolve();
    },
    snapshot: () => Object.fromEntries(map.entries()),
  };
}

function baseDeps(
  overrides: Partial<InAppReviewPromptDependencies> & {
    storage: ReturnType<typeof memoryStorage>;
  },
): InAppReviewPromptDependencies & {
  flush: () => Promise<void>;
  scheduledDelays: number[];
} {
  const pending: Promise<void>[] = [];
  const scheduledDelays: number[] = [];
  return {
    platform: "ios",
    settleDelayMs: 0,
    schedule: (fn, ms) => {
      scheduledDelays.push(ms);
      const result = fn();
      pending.push(Promise.resolve(result).then(() => undefined));
      return 0;
    },
    loadStoreReview: () => null,
    captureEvent: () => {},
    reviewPromptRequestedEvent: "review_prompt_requested",
    ...overrides,
    scheduledDelays,
    flush: async () => {
      await Promise.all(pending.splice(0, pending.length));
    },
  };
}

Deno.test("requestNativeStoreReview no-ops when the native module is missing", async () => {
  assertEquals(await requestNativeStoreReview(() => null), "missing_module");
  assertEquals(
    await requestNativeStoreReview(() => {
      throw new Error("Cannot find native module 'ExpoStoreReview'");
    }),
    "missing_module",
  );
});

Deno.test("requestNativeStoreReview checks isAvailableAsync and hasAction", async () => {
  const unavailable: StoreReviewModule = {
    isAvailableAsync: async () => false,
    hasAction: async () => true,
    requestReview: async () => {
      throw new Error("should not be called");
    },
  };
  assertEquals(
    await requestNativeStoreReview(() => unavailable),
    "unavailable",
  );

  let requested = false;
  const available: StoreReviewModule = {
    isAvailableAsync: async () => true,
    hasAction: async () => true,
    requestReview: async () => {
      requested = true;
    },
  };
  assertEquals(await requestNativeStoreReview(() => available), "requested");
  assertEquals(requested, true);
});

Deno.test("maybeRequestInAppReviewAfterExpense counts multi-member expenses per user", async () => {
  const storage = memoryStorage();
  const userId = "user-1";

  await maybeRequestInAppReviewAfterExpense(
    { userId, transactionType: "expense", groupMemberCount: 2 },
    baseDeps({ storage }),
  );

  assertEquals(
    storage.snapshot()[reviewQualifyingExpenseCountKey(userId)],
    "1",
  );
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], undefined);
});

Deno.test("maybeRequestInAppReviewAfterExpense ignores solo groups and non-expenses", async () => {
  const storage = memoryStorage();
  const userId = "user-1";

  await maybeRequestInAppReviewAfterExpense(
    { userId, transactionType: "expense", groupMemberCount: 1 },
    baseDeps({ storage }),
  );
  await maybeRequestInAppReviewAfterExpense(
    { userId, transactionType: "income", groupMemberCount: 4 },
    baseDeps({ storage }),
  );

  assertEquals(storage.snapshot(), {});
});

Deno.test("maybeRequestInAppReviewAfterExpense is a web no-op for requesting", async () => {
  const storage = memoryStorage();
  const userId = "user-1";
  let nativeCalls = 0;

  for (let i = 0; i < 2; i++) {
    await maybeRequestInAppReviewAfterExpense(
      { userId, transactionType: "expense", groupMemberCount: 2 },
      baseDeps({
        storage,
        platform: "web",
        loadStoreReview: () => {
          nativeCalls += 1;
          return {
            isAvailableAsync: async () => true,
            hasAction: async () => true,
            requestReview: async () => {},
          };
        },
      }),
    );
  }

  assertEquals(
    storage.snapshot()[reviewQualifyingExpenseCountKey(userId)],
    "2",
  );
  assertEquals(nativeCalls, 0);
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], undefined);
});

Deno.test("second qualifying expense requests review once per install (first does not)", async () => {
  const storage = memoryStorage();
  const userId = "user-1";
  let requestCount = 0;
  const events: CapturedEvent[] = [];

  const deps = baseDeps({
    storage,
    platform: "android",
    settleDelayMs: undefined,
    loadStoreReview: () => ({
      isAvailableAsync: async () => true,
      hasAction: async () => true,
      requestReview: async () => {
        requestCount += 1;
      },
    }),
    captureEvent: (capturedUserId, event, properties) => {
      events.push({ userId: capturedUserId, event, properties });
    },
  });

  await maybeRequestInAppReviewAfterExpense(
    { userId, transactionType: "expense", groupMemberCount: 3 },
    deps,
  );
  await deps.flush();

  assertEquals(requestCount, 0);
  assertEquals(events, []);
  assertEquals(deps.scheduledDelays, []);
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], undefined);

  await maybeRequestInAppReviewAfterExpense(
    { userId, transactionType: "expense", groupMemberCount: 3 },
    deps,
  );
  await deps.flush();

  assertEquals(requestCount, 1);
  assertEquals(deps.scheduledDelays, [REVIEW_PROMPT_SETTLE_DELAY_MS]);
  assertEquals(events, [
    {
      userId,
      event: "review_prompt_requested",
      properties: {
        platform: "android",
        trigger: "expense",
        qualifying_expense_count: 2,
      },
    },
  ]);
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], "1");

  await maybeRequestInAppReviewAfterExpense(
    { userId, transactionType: "expense", groupMemberCount: 3 },
    deps,
  );
  await deps.flush();

  assertEquals(requestCount, 1);
  assertEquals(events.length, 1);
});

Deno.test("missing native module on expense leaves the once-per-install flag unset", async () => {
  const storage = memoryStorage({
    [reviewQualifyingExpenseCountKey("user-1")]: "1",
  });

  const deps = baseDeps({ storage, loadStoreReview: () => null });
  await maybeRequestInAppReviewAfterExpense(
    { userId: "user-1", transactionType: "expense", groupMemberCount: 2 },
    deps,
  );
  await deps.flush();

  assertEquals(
    storage.snapshot()[reviewQualifyingExpenseCountKey("user-1")],
    "2",
  );
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], undefined);
});

Deno.test("first settlement requests review once per install with settlement trigger", async () => {
  const storage = memoryStorage();
  const userId = "user-1";
  let requestCount = 0;
  const events: CapturedEvent[] = [];

  const deps = baseDeps({
    storage,
    platform: "ios",
    settleDelayMs: undefined,
    loadStoreReview: () => ({
      isAvailableAsync: async () => true,
      hasAction: async () => true,
      requestReview: async () => {
        requestCount += 1;
      },
    }),
    captureEvent: (capturedUserId, event, properties) => {
      events.push({ userId: capturedUserId, event, properties });
    },
  });

  await maybeRequestInAppReviewAfterSettlement({ userId }, deps);
  await deps.flush();

  assertEquals(requestCount, 1);
  assertEquals(deps.scheduledDelays, [REVIEW_PROMPT_SETTLE_DELAY_MS]);
  assertEquals(events, [
    {
      userId,
      event: "review_prompt_requested",
      properties: {
        platform: "ios",
        trigger: "settlement",
      },
    },
  ]);
  assertEquals("qualifying_expense_count" in (events[0].properties ?? {}), false);
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], "1");

  await maybeRequestInAppReviewAfterSettlement({ userId }, deps);
  await deps.flush();

  assertEquals(requestCount, 1);
  assertEquals(events.length, 1);
});

Deno.test("once-per-install flag blocks expense after settlement and settlement after expense", async () => {
  // Settlement first -> subsequent 2nd expense does not prompt.
  {
    const storage = memoryStorage();
    const userId = "user-1";
    let requestCount = 0;
    const events: CapturedEvent[] = [];
    const deps = baseDeps({
      storage,
      loadStoreReview: () => ({
        isAvailableAsync: async () => true,
        hasAction: async () => true,
        requestReview: async () => {
          requestCount += 1;
        },
      }),
      captureEvent: (capturedUserId, event, properties) => {
        events.push({ userId: capturedUserId, event, properties });
      },
    });

    await maybeRequestInAppReviewAfterSettlement({ userId }, deps);
    await deps.flush();

    for (let i = 0; i < 2; i++) {
      await maybeRequestInAppReviewAfterExpense(
        { userId, transactionType: "expense", groupMemberCount: 2 },
        deps,
      );
    }
    await deps.flush();

    assertEquals(requestCount, 1);
    assertEquals(events.map((e) => e.properties?.trigger), ["settlement"]);
  }

  // 2nd qualifying expense first -> subsequent settlement does not prompt.
  {
    const storage = memoryStorage();
    const userId = "user-1";
    let requestCount = 0;
    const events: CapturedEvent[] = [];
    const deps = baseDeps({
      storage,
      loadStoreReview: () => ({
        isAvailableAsync: async () => true,
        hasAction: async () => true,
        requestReview: async () => {
          requestCount += 1;
        },
      }),
      captureEvent: (capturedUserId, event, properties) => {
        events.push({ userId: capturedUserId, event, properties });
      },
    });

    for (let i = 0; i < 2; i++) {
      await maybeRequestInAppReviewAfterExpense(
        { userId, transactionType: "expense", groupMemberCount: 2 },
        deps,
      );
    }
    await deps.flush();

    await maybeRequestInAppReviewAfterSettlement({ userId }, deps);
    await deps.flush();

    assertEquals(requestCount, 1);
    assertEquals(events.map((e) => e.properties?.trigger), ["expense"]);
  }
});

Deno.test("maybeRequestInAppReviewAfterSettlement is a web no-op", async () => {
  const storage = memoryStorage();
  let nativeCalls = 0;
  let scheduled = 0;
  const deps = baseDeps({
    storage,
    platform: "web",
    schedule: () => {
      scheduled += 1;
      return 0;
    },
    loadStoreReview: () => {
      nativeCalls += 1;
      return {
        isAvailableAsync: async () => true,
        hasAction: async () => true,
        requestReview: async () => {},
      };
    },
  });

  await maybeRequestInAppReviewAfterSettlement({ userId: "user-1" }, deps);
  await deps.flush();

  assertEquals(scheduled, 0);
  assertEquals(nativeCalls, 0);
  assertEquals(storage.snapshot(), {});
});

Deno.test("missing native module on settlement leaves flag unset until binary supports it", async () => {
  const storage = memoryStorage();
  const events: CapturedEvent[] = [];

  const missingDeps = baseDeps({
    storage,
    loadStoreReview: () => {
      throw new Error("Cannot find native module 'ExpoStoreReview'");
    },
    captureEvent: (userId, event, properties) => {
      events.push({ userId, event, properties });
    },
  });
  await maybeRequestInAppReviewAfterSettlement({ userId: "user-1" }, missingDeps);
  await missingDeps.flush();

  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], undefined);
  assertEquals(events, []);

  // Once native module is present in a later store binary, next settlement triggers.
  let requestCount = 0;
  const presentDeps = baseDeps({
    storage,
    loadStoreReview: () => ({
      isAvailableAsync: async () => true,
      hasAction: async () => true,
      requestReview: async () => {
        requestCount += 1;
      },
    }),
    captureEvent: (userId, event, properties) => {
      events.push({ userId, event, properties });
    },
  });
  await maybeRequestInAppReviewAfterSettlement({ userId: "user-1" }, presentDeps);
  await presentDeps.flush();

  assertEquals(requestCount, 1);
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], "1");
  assertEquals(events.length, 1);
  assertEquals(events[0].properties?.trigger, "settlement");
});

Deno.test("guests and missing userId are no-ops", async () => {
  const storage = memoryStorage();
  let nativeCalls = 0;
  let scheduled = 0;
  const deps = baseDeps({
    storage,
    schedule: () => {
      scheduled += 1;
      return 0;
    },
    loadStoreReview: () => {
      nativeCalls += 1;
      return {
        isAvailableAsync: async () => true,
        hasAction: async () => true,
        requestReview: async () => {},
      };
    },
  });

  await maybeRequestInAppReviewAfterSettlement(
    { userId: "guest-1", isGuest: true },
    deps,
  );
  await maybeRequestInAppReviewAfterSettlement({ userId: null }, deps);
  await maybeRequestInAppReviewAfterSettlement({ userId: undefined }, deps);
  await maybeRequestInAppReviewAfterSettlement({ userId: "" }, deps);
  await maybeRequestInAppReviewAfterExpense(
    { userId: null, transactionType: "expense", groupMemberCount: 2 },
    deps,
  );
  await maybeRequestInAppReviewAfterExpense(
    { userId: undefined, transactionType: "expense", groupMemberCount: 2 },
    deps,
  );
  await deps.flush();

  assertEquals(scheduled, 0);
  assertEquals(nativeCalls, 0);
  assertEquals(storage.snapshot(), {});
});

Deno.test("racing settlements only invoke native review once", async () => {
  const storage = memoryStorage();
  let requestCount = 0;
  const deps = baseDeps({
    storage,
    loadStoreReview: () => ({
      isAvailableAsync: async () => true,
      hasAction: async () => true,
      requestReview: async () => {
        requestCount += 1;
      },
    }),
  });

  await Promise.all([
    maybeRequestInAppReviewAfterSettlement({ userId: "user-1" }, deps),
    maybeRequestInAppReviewAfterSettlement({ userId: "user-1" }, deps),
  ]);
  await deps.flush();

  assertEquals(requestCount, 1);
  assertEquals(storage.snapshot()[REVIEW_REQUESTED_STORAGE_KEY], "1");
});
