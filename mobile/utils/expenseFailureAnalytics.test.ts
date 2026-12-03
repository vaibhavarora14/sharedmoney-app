import { assertEquals } from "jsr:@std/assert@1";
import {
  attachApiErrorMetadata,
  buildExpenseFailureProperties,
  classifyExpenseFailure,
  createTransactionResponseError,
  parseApiErrorBody,
  resolveSafeErrorCode,
  resolveTransactionSplitType,
} from "./expenseFailureAnalytics.ts";

Deno.test("parseApiErrorBody extracts safe API code and drops non-JSON noise", () => {
  const parsed = parseApiErrorBody(
    JSON.stringify({
      error: "Failed to create transaction payers",
      code: "TRANSACTION_PAYER_ERROR",
      details: "duplicate key value violates unique constraint",
      timestamp: "2026-12-01T10:00:00.000Z",
    }),
  );

  assertEquals(parsed, {
    error: "Failed to create transaction payers",
    code: "TRANSACTION_PAYER_ERROR",
    details: "duplicate key value violates unique constraint",
  });

  assertEquals(parseApiErrorBody("<html>502 Bad Gateway</html>"), null);
  assertEquals(parseApiErrorBody(""), null);
  assertEquals(parseApiErrorBody(null), null);
});

Deno.test("resolveSafeErrorCode rejects strings that are not uppercase identifiers", () => {
  assertEquals(resolveSafeErrorCode("TRANSACTION_PAYER_ERROR"), "TRANSACTION_PAYER_ERROR");
  assertEquals(resolveSafeErrorCode(" VALIDATION_ERROR "), "VALIDATION_ERROR");
  assertEquals(resolveSafeErrorCode("user@example.com"), undefined);
  assertEquals(resolveSafeErrorCode("SELECT * FROM transactions"), undefined);
  assertEquals(resolveSafeErrorCode("lowercase_code"), undefined);
  assertEquals(resolveSafeErrorCode(""), undefined);
});

Deno.test("createTransactionResponseError preserves HTTP status and API error code", async () => {
  const err500 = await createTransactionResponseError(
    {
      status: 500,
      text: async () =>
        JSON.stringify({
          error: "Failed to create transaction payers",
          code: "TRANSACTION_PAYER_ERROR",
          details: "sensitive internal context",
        }),
    },
    "Failed to create transaction",
  );

  assertEquals(err500.message, "Failed to create transaction payers");
  assertEquals(err500.status, 500);
  assertEquals(err500.code, "TRANSACTION_PAYER_ERROR");

  const err502 = await createTransactionResponseError(
    {
      status: 502,
      text: async () => "Bad Gateway",
    },
    "Failed to update transaction",
  );

  assertEquals(err502.message, "Failed to update transaction");
  assertEquals(err502.status, 502);
  assertEquals(err502.code, undefined);
});

Deno.test("classifyExpenseFailure maps 5xx, 4xx, network, timeout, auth, api_code, and unknown", () => {
  const payer500 = attachApiErrorMetadata(new Error("Internal error"), {
    status: 500,
    code: "TRANSACTION_PAYER_ERROR",
  });
  assertEquals(classifyExpenseFailure(payer500), {
    errorClass: "http_5xx",
    errorCode: "TRANSACTION_PAYER_ERROR",
    httpStatus: 500,
  });

  const validation400 = attachApiErrorMetadata(new Error("Invalid input"), {
    status: 400,
    code: "VALIDATION_ERROR",
  });
  assertEquals(classifyExpenseFailure(validation400), {
    errorClass: "http_4xx",
    errorCode: "VALIDATION_ERROR",
    httpStatus: 400,
  });

  assertEquals(
    classifyExpenseFailure(
      new Error("Unable to connect. Check your internet connection and try again."),
    ),
    { errorClass: "network", errorCode: undefined },
  );

  assertEquals(
    classifyExpenseFailure(
      new Error("Request timed out. Check your connection and try again."),
    ),
    { errorClass: "timeout", errorCode: undefined },
  );

  assertEquals(classifyExpenseFailure(new Error("Not authenticated")), {
    errorClass: "auth",
    errorCode: undefined,
  });

  const upgradeErr = attachApiErrorMetadata(new Error("UPGRADE_REQUIRED"), {
    code: "UPGRADE_REQUIRED",
  });
  assertEquals(classifyExpenseFailure(upgradeErr), {
    errorClass: "api_code",
    errorCode: "UPGRADE_REQUIRED",
  });

  assertEquals(classifyExpenseFailure(new Error("Something unexpected")), {
    errorClass: "unknown",
  });
});

Deno.test("resolveTransactionSplitType prefers explicit enum and infers from splits", () => {
  assertEquals(
    resolveTransactionSplitType({
      type: "expense",
      analytics: { split_type: "shares" },
      splits: [{ amount: 30 }, { amount: 70 }],
    }),
    "shares",
  );
  assertEquals(
    resolveTransactionSplitType({
      type: "expense",
      splits: [{ amount: 30 }, { amount: 70 }],
    }),
    "unequal",
  );
  assertEquals(
    resolveTransactionSplitType({
      type: "expense",
      splits: [{ amount: 50 }, { amount: 50 }],
    }),
    "equal",
  );
  assertEquals(
    resolveTransactionSplitType({
      type: "expense",
      split_among_participant_ids: ["p1", "p2"],
    }),
    "equal",
  );
  assertEquals(resolveTransactionSplitType({ type: "income" }), undefined);
});

Deno.test("buildExpenseFailureProperties never leaks PII, details, messages, or amounts", () => {
  const err = attachApiErrorMetadata(
    new Error(
      "SQL insert failed for member@example.com amount=1234.56 group=Trip",
    ),
    {
      status: 500,
      code: "TRANSACTION_PAYER_ERROR",
    },
  );

  const props = buildExpenseFailureProperties({
    error: err,
    input: {
      type: "expense",
      analytics: { split_type: "unequal" },
      split_among_participant_ids: ["participant-uuid-1", "participant-uuid-2"],
    },
    appVersion: "2.77.0",
    platform: "ios",
    isGuest: false,
  });

  assertEquals(props, {
    error_class: "http_5xx",
    error_code: "TRANSACTION_PAYER_ERROR",
    http_status: 500,
    split_type: "unequal",
    app_version: "2.77.0",
    platform: "ios",
  });

  const serialized = JSON.stringify(props);
  assertEquals(serialized.includes("example.com"), false);
  assertEquals(serialized.includes("1234.56"), false);
  assertEquals(serialized.includes("SQL"), false);
  assertEquals(serialized.includes("participant-uuid"), false);
  assertEquals("group_id" in props, false);
  assertEquals("details" in props, false);
  assertEquals("amount" in props, false);
});
