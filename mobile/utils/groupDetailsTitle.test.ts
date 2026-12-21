import { assertEquals } from "jsr:@std/assert@1";
import { groupDetailsTitle } from "./groupDetailsTitle.ts";

const trip = { name: "Goa trip", kind: "standard" };

Deno.test("group title: the group page shows the group name", () => {
  assertEquals(groupDetailsTitle({ showMembers: false, group: trip }), "Goa trip");
  assertEquals(groupDetailsTitle({ showMembers: false, group: { name: "Bob", kind: "direct" } }), "Direct · Bob");
});

Deno.test("group title: sub-pages name themselves", () => {
  assertEquals(groupDetailsTitle({ showMembers: true, group: trip }), "People");
  assertEquals(groupDetailsTitle({ showMembers: false, showSettings: true, group: trip }), "Group settings");
});
