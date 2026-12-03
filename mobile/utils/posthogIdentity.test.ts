import { assertEquals } from "jsr:@std/assert@1";
import {
  analyticsPersonPropertiesKey,
  buildAnalyticsPersonProperties,
  isSeedAuthUserId,
  SEED_AUTH_USER_IDS,
  type AnalyticsPersonProperties,
} from "./posthogIdentity.ts";

Deno.test("seed Alice UUID is recognized as a local E2E identity", () => {
  assertEquals(
    isSeedAuthUserId("11111111-1111-1111-1111-111111111111"),
    true,
  );
  assertEquals(SEED_AUTH_USER_IDS.size, 4);
});

Deno.test("real auth user ids are not treated as seed identities", () => {
  assertEquals(
    isSeedAuthUserId("7ee1001f-226a-4158-a668-0c3f3d9ac73c"),
    false,
  );
  assertEquals(isSeedAuthUserId(null), false);
  assertEquals(isSeedAuthUserId(""), false);
});

Deno.test("buildAnalyticsPersonProperties keeps only is_guest and strips PII even if passed at runtime", () => {
  const untypedInput = {
    email: "peter.yillen@example.com",
    name: "Peter Yillen",
    is_guest: true,
  } as unknown as AnalyticsPersonProperties;

  assertEquals(buildAnalyticsPersonProperties(untypedInput), {
    is_guest: true,
  });
  assertEquals(buildAnalyticsPersonProperties({ is_guest: false }), {
    is_guest: false,
  });
});

Deno.test("buildAnalyticsPersonProperties returns undefined when is_guest is absent", () => {
  const onlyPii = {
    email: "a@b.com",
    name: "Ada",
  } as unknown as AnalyticsPersonProperties;

  assertEquals(buildAnalyticsPersonProperties(onlyPii), undefined);
  assertEquals(buildAnalyticsPersonProperties({}), undefined);
  assertEquals(buildAnalyticsPersonProperties(undefined), undefined);
});

Deno.test("analyticsPersonPropertiesKey tracks is_guest transitions without PII", () => {
  assertEquals(analyticsPersonPropertiesKey(undefined), "");
  assertEquals(analyticsPersonPropertiesKey({ is_guest: true }), "guest=1");
  assertEquals(analyticsPersonPropertiesKey({ is_guest: false }), "guest=0");
  assertEquals(
    analyticsPersonPropertiesKey({ is_guest: true }) ===
      analyticsPersonPropertiesKey({ is_guest: false }),
    false,
  );
});
