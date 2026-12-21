import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  avatarGlyph,
  avatarToneIndex,
  personInitials,
} from "./personInitials.ts";

Deno.test("person initials use first and last name letters", () => {
  assertEquals(personInitials("Asha Rao"), "AR");
  assertEquals(personInitials("Rohan"), "RO");
  assertEquals(personInitials("maya@example.com"), "MA");
  assertEquals(personInitials("You"), "YO");
  assertEquals(personInitials("Vaibhav Arora"), "VA");
  assertEquals(personInitials("  "), "?");
});

Deno.test("avatar glyph uses profile initials, never You or YO", () => {
  assertEquals(avatarGlyph("You"), "?");
  assertEquals(avatarGlyph("You", { profileName: "You" }), "?");
  assertEquals(avatarGlyph("You", { profileName: "Vaibhav Arora" }), "VA");
  assertEquals(avatarGlyph("Vaibhav Arora"), "VA");
  assertEquals(avatarGlyph("Asha Rao"), "AR");
});

Deno.test("a real name never paints a question mark", () => {
  for (const name of ["Vaibhav Arora", "Asha Rao", "Rohan Iyer", "Meera Shah", "Rohan"]) {
    assertEquals(avatarGlyph(name) === "?", false);
    assertEquals(personInitials(name) === "?", false);
  }
  assertEquals(avatarGlyph("Vaibhav Arora"), "VA");
  assertEquals(avatarGlyph("Asha Rao"), "AR");
});

Deno.test("people who share initials both keep their own", () => {
  assertEquals(avatarGlyph("Vaibhav Arora"), "VA");
  assertEquals(avatarGlyph("Vikram Ahuja"), "VA");
});

Deno.test("longer names use the first-name and surname initials", () => {
  assertEquals(personInitials("  asha   kumari  rao "), "AR");
  assertEquals(personInitials("Asha Rao (Former)"), "AR");
  assertEquals(personInitials("Rohan (Former)"), "RO");
});

Deno.test("an email gives initials from the part before the @", () => {
  assertEquals(personInitials("paisewisetest@gmail.com"), "PA");
  assertEquals(avatarGlyph("paisewisetest"), "PA");
  assertEquals(personInitials("a@example.com"), "AA");
});

Deno.test("avatar tone index is stable for a key", () => {
  assertEquals(avatarToneIndex("p-asha"), avatarToneIndex("p-asha"));
  assertEquals(avatarToneIndex("p-asha") >= 0, true);
  assertEquals(avatarToneIndex("p-asha") < 5, true);
});

Deno.test("initials from an email ignore the +tag (#589)", () => {
  assertEquals(personInitials("rentalscout+tag@example.com"), "RE");
  assertEquals(personInitials("ab+x@example.com"), "AB");
});
