import { assertEquals } from "jsr:@std/assert@1";
import {
  CONNECT_CODES,
  isUniqueViolation,
  noAccountCodeFor,
  normalizeOptionalPhoneInput,
  resolveConnectCandidates,
  resolveConnectIdentity,
  uniqueViolationField,
} from "./connect-identity.ts";

Deno.test("resolves email from body ahead of stored contact", () => {
  const result = resolveConnectIdentity({
    bodyEmail: "NEW@Example.com",
    storedEmail: "old@example.com",
  });
  assertEquals(result.error, null);
  assertEquals(result.identity?.kind, "email");
  assertEquals(result.identity?.value, "new@example.com");
});

Deno.test("falls back to stored phone when body is empty", () => {
  const result = resolveConnectIdentity({
    bodyEmail: null,
    storedEmail: null,
    bodyPhone: null,
    storedPhone: "+919876543210",
  });
  assertEquals(result.error, null);
  assertEquals(result.identity?.kind, "phone");
  assertEquals(result.identity?.value, "+919876543210");
});

Deno.test("normalises a national body phone with the supplied country code", () => {
  const result = resolveConnectIdentity({
    bodyPhone: "415 555 2671",
    bodyCountryCode: "US",
  });
  assertEquals(result.identity?.value, "+14155552671");
});

Deno.test("rejects invalid body email with INVALID_EMAIL (400)", () => {
  const result = resolveConnectIdentity({ bodyEmail: "not-an-email" });
  assertEquals(result.identity, null);
  assertEquals(result.error?.code, CONNECT_CODES.INVALID_EMAIL);
  assertEquals(result.error?.status, 400);
});

Deno.test("rejects invalid body phone with INVALID_PHONE (400)", () => {
  const result = resolveConnectIdentity({ bodyPhone: "123" });
  assertEquals(result.identity, null);
  assertEquals(result.error?.code, CONNECT_CODES.INVALID_PHONE);
  assertEquals(result.error?.status, 400);
});

Deno.test("flags MEMBER_MISSING_CONTACT when every field is blank", () => {
  const result = resolveConnectIdentity({});
  assertEquals(result.identity, null);
  assertEquals(result.error?.code, CONNECT_CODES.MEMBER_MISSING_CONTACT);
  assertEquals(result.error?.status, 400);
});

Deno.test("flags INVALID_EMAIL when the stored email itself is malformed", () => {
  const result = resolveConnectIdentity({ storedEmail: "not-an-email" });
  assertEquals(result.error?.code, CONNECT_CODES.INVALID_EMAIL);
});

Deno.test("flags INVALID_PHONE when the stored phone is malformed", () => {
  const result = resolveConnectIdentity({ storedPhone: "abcd" });
  assertEquals(result.error?.code, CONNECT_CODES.INVALID_PHONE);
});

Deno.test("neutral no-account code matches the lookup kind", () => {
  assertEquals(noAccountCodeFor("email"), CONNECT_CODES.NO_ACCOUNT_FOR_EMAIL);
  assertEquals(noAccountCodeFor("phone"), CONNECT_CODES.NO_ACCOUNT_FOR_PHONE);
});

Deno.test("resolveConnectCandidates keeps phone as fallback when member has dummy email and phone", () => {
  const result = resolveConnectCandidates({
    storedEmail: "dummy@example.com",
    storedPhone: "+919876543210",
  });
  assertEquals(result.error, null);
  assertEquals(result.candidates, [
    { kind: "email", value: "dummy@example.com" },
    { kind: "phone", value: "+919876543210" },
  ]);
});

Deno.test("body-only email does not silently fall back to stored phone", () => {
  const result = resolveConnectCandidates({
    bodyEmail: "new@example.com",
    storedPhone: "+919876543210",
  });
  assertEquals(result.error, null);
  assertEquals(result.candidates, [
    { kind: "email", value: "new@example.com" },
  ]);
});

Deno.test("normalizeOptionalPhoneInput handles omit, clear, valid E.164/national, and invalid", () => {
  assertEquals(normalizeOptionalPhoneInput(undefined), { kind: "empty" });
  assertEquals(normalizeOptionalPhoneInput(null), { kind: "value", value: "" });
  assertEquals(normalizeOptionalPhoneInput("   "), { kind: "value", value: "" });
  assertEquals(
    normalizeOptionalPhoneInput("98765 43210", "IN"),
    { kind: "value", value: "+919876543210" },
  );
  assertEquals(
    normalizeOptionalPhoneInput("+1 (415) 555-2671", "IN"),
    { kind: "value", value: "+14155552671" },
  );
  assertEquals(normalizeOptionalPhoneInput("123", "IN"), { kind: "invalid" });
  assertEquals(normalizeOptionalPhoneInput(12345), { kind: "invalid" });
});

Deno.test("uniqueViolationField distinguishes group email and phone 23505 conflicts", () => {
  assertEquals(
    isUniqueViolation({ code: "23505", message: "idx_participants_unique_group_phone" }),
    true,
  );
  assertEquals(
    uniqueViolationField({
      code: "23505",
      message: 'duplicate key value violates unique constraint "idx_participants_unique_group_phone"',
    }),
    "phone",
  );
  assertEquals(
    uniqueViolationField({
      code: "23505",
      message: 'duplicate key value violates unique constraint "idx_participants_unique_group_email"',
    }),
    "email",
  );
  assertEquals(
    isUniqueViolation({ code: "23514", message: "check_participant_type_member" }),
    false,
  );
});
