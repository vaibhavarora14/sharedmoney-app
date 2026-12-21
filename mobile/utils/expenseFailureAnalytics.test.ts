import { assertEquals } from "jsr:@std/assert@1";
import {
  attachApiErrorMetadata,
  buildExpenseSaveFailedProperties,
  createTransactionResponseError,
  parseApiErrorBody,
  readTransactionResponseJson,
  resolveSafeErrorCode,
  runMutationFailureEffects,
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

const runtime = { appVersion: "2.78.0", platform: "ios" };

Deno.test("mutation failure step follows structured HTTP and database diagnostics", () => {
  const cases = [
    { status: 500, code: "TRANSACTION_PAYER_ERROR", step: "db" },
    { status: 500, code: "TRANSACTION_SPLIT_ERROR", step: "db" },
    { status: 409, code: "23505", step: "db" },
    { status: 400, code: "23514", step: "db" },
    { status: 400, code: "VALIDATION_ERROR", step: "edge_fn" },
    { status: 403, code: "GUEST_EXPENSE_CAP", step: "edge_fn" },
    { status: 401, code: undefined, step: "edge_fn" },
    { status: 426, code: "UPGRADE_REQUIRED", step: "edge_fn" },
    { status: 429, code: undefined, step: "edge_fn" },
    { status: 500, code: "UNKNOWN_ERROR", step: "edge_fn" },
    { status: 502, code: undefined, step: "edge_fn" },
  ];
  for (const { status, code, step } of cases) {
    const error = attachApiErrorMetadata(new Error("Request failed"), { status, code });
    const props = buildExpenseSaveFailedProperties({ operation: "create", error, runtime });
    assertEquals(props.step, step);
    assertEquals(props.error_code, code);
    assertEquals(props.http_status, status);
  }
});

Deno.test("failures without an HTTP response use the request step and a stable fallback code", () => {
  for (const error of [
    new Error("Unable to connect. Check your internet connection and try again."),
    new Error("Request timed out. Check your connection and try again."),
    new Error("Not authenticated"),
    { status: 600, code: "UNEXPECTED_PERSON_NAME" },
    "Unexpected non-Error throw",
  ]) {
    assertEquals(buildExpenseSaveFailedProperties({ operation: "create", error, runtime }), {
      operation: "create",
      step: "request",
      error_code: "REQUEST_FAILED",
      app_version: "2.78.0",
      platform: "ios",
    });
  }
});

Deno.test("unreadable successful response reports parse failure and preserves display text", async () => {
  const decodeError = new SyntaxError("Unexpected end of JSON input");
  const response = {
    status: 201,
    json: () => Promise.reject(decodeError),
  };
  const error = await readTransactionResponseJson(response).catch((caught) => caught);
  assertEquals(error instanceof Error && error.message, decodeError.message);
  assertEquals(buildExpenseSaveFailedProperties({ operation: "create", error, runtime }), {
    operation: "create",
    step: "response_parse",
    http_status: 201,
    app_version: "2.78.0",
    platform: "ios",
  });

  const transaction = { id: 1 };
  assertEquals(
    await readTransactionResponseJson({ status: 201, json: async () => transaction }),
    transaction,
  );
});

Deno.test("form validation reports the first invalid field code with no HTTP status", () => {
  assertEquals(
    buildExpenseSaveFailedProperties({
      operation: "edit",
      errorCode: "SPLITS_INVALID",
      runtime: {
        ...runtime,
        updateId: "a64e1968-4369-11ef-aee8-0242ac120002",
        isEmbeddedLaunch: false,
        runtimeVersion: "2.78.0",
      },
    }),
    {
      operation: "edit",
      step: "validate",
      error_code: "SPLITS_INVALID",
      app_version: "2.78.0",
      platform: "ios",
      update_id: "a64e1968-4369-11ef-aee8-0242ac120002",
      is_embedded_launch: false,
      runtime_version: "2.78.0",
    },
  );
});

Deno.test("failure builder supports delete and settlement operation vocabulary", () => {
  for (const operation of [
    "delete",
    "settle_create",
    "settle_edit",
    "settle_delete",
  ] as const) {
    const props = buildExpenseSaveFailedProperties({
      operation,
      error: attachApiErrorMetadata(new Error("Request failed"), {
        status: 500,
        code: "INTERNAL_ERROR",
      }),
      runtime,
    });
    assertEquals(props.operation, operation);
    assertEquals(props.step, "edge_fn");
    assertEquals(props.error_code, "INTERNAL_ERROR");
    assertEquals(props.http_status, 500);
  }
});

Deno.test("delete mutation failure effects roll back before reporting and swallow telemetry throws", () => {
  const originalError = new Error("delete failed");
  const effects: string[] = [];
  let reportedOperation: string | undefined;

  // useDeleteTransaction's onError delegates to this shared effect runner.
  runMutationFailureEffects({
    operation: "delete",
    error: originalError,
    rollback: () => effects.push("rollback"),
    report: (operation, error) => {
      assertEquals(error, originalError);
      reportedOperation = operation;
      effects.push("report");
      throw new Error("telemetry unavailable");
    },
  });

  assertEquals(effects, ["rollback", "report"]);
  assertEquals(reportedOperation, "delete");
  assertEquals(originalError.message, "delete failed");
});

Deno.test("failure props exclude messages, details, IDs, values, and unrecognized codes", async () => {
  const error = await createTransactionResponseError({
    status: 500,
    text: async () => JSON.stringify({
      error: "Write failed for member@example.com",
      code: "PRIVATE_NAME",
      details: "description=Trip amount=1234.56 group_id=private",
    }),
  }, "Failed to update transaction");
  assertEquals(
    buildExpenseSaveFailedProperties({ operation: "edit", error, runtime }),
    {
      operation: "edit",
      step: "edge_fn",
      http_status: 500,
      app_version: "2.78.0",
      platform: "ios",
    },
  );
});
