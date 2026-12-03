import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { emailLocalPart, personDisplayName } from "./memberDisplayName.ts";

Deno.test("member display name keeps the member's own name", () => {
  assertEquals(
    personDisplayName({ full_name: "  Asha Rao ", email: "a@example.com" }),
    "Asha Rao",
  );
});

Deno.test("member without a name shows the part before the @", () => {
  for (const full_name of [undefined, null, "", "   "]) {
    assertEquals(
      personDisplayName({ full_name, email: "paisewisetest@gmail.com" }),
      "paisewisetest",
    );
  }
});

Deno.test("an email stored as the name is shortened too", () => {
  assertEquals(
    personDisplayName({ full_name: "paisewisetest@gmail.com" }),
    "paisewisetest",
  );
  assertEquals(
    personDisplayName({
      full_name: "paisewisetest@gmail.com",
      email: "paisewisetest@gmail.com",
    }),
    "paisewisetest",
  );
});

Deno.test("a name that only contains an @ is left alone", () => {
  assertEquals(personDisplayName({ full_name: "Sam @ Work" }), "Sam @ Work");
});

Deno.test("member display name falls back when there is nothing to show", () => {
  assertEquals(personDisplayName({}), "Someone");
  assertEquals(personDisplayName({ email: "@example.com" }), "Someone");
  assertEquals(personDisplayName({ full_name: " " }, "Person 1234"), "Person 1234");
});

Deno.test("email fallback drops the +tag in the local part (#589)", () => {
  assertEquals(emailLocalPart("rentalscout+tag@example.com"), "rentalscout");
  assertEquals(emailLocalPart("plain@example.com"), "plain");
  assertEquals(emailLocalPart(null), "");
  assertEquals(emailLocalPart("+tag@example.com"), "");
  assertEquals(
    personDisplayName({ full_name: "", email: "rentalscout+tag@example.com" }),
    "rentalscout",
  );
  assertEquals(
    personDisplayName({ full_name: "rentalscout+tag@example.com" }),
    "rentalscout",
  );
});
