import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  avatarGlyph,
  avatarToneIndex,
  distinctAvatarGlyph,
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

Deno.test("viewer initials pick a distinguishing letter when they collide", () => {
  assertEquals(distinctAvatarGlyph("Vaibhav Arora", ["VA"]), "VR");
  assertEquals(avatarGlyph("Vaibhav Arora", { others: ["Vikram Ahuja"] }), "VR");
  assertEquals(avatarGlyph("Vaibhav Arora", { others: ["Rohan Iyer"] }), "VA");
});

Deno.test("avatar tone index is stable for a key", () => {
  assertEquals(avatarToneIndex("p-asha"), avatarToneIndex("p-asha"));
  assertEquals(avatarToneIndex("p-asha") >= 0, true);
  assertEquals(avatarToneIndex("p-asha") < 5, true);
});
