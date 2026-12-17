import { assertEquals } from "jsr:@std/assert@1";
import { groupDetailsTitle } from "./groupDetailsTitle.ts";

const trip = { name: "Goa trip", kind: "standard" };

Deno.test("group title: History stays History unless the Activity tab asked for the group", () => {
  assertEquals(groupDetailsTitle({ showMembers: false, listMode: "activity", group: trip }), "History");
  assertEquals(
    groupDetailsTitle({ showMembers: false, listMode: "activity", historyTitleShowsGroup: false, group: trip }),
    "History",
  );
  assertEquals(
    groupDetailsTitle({ showMembers: false, listMode: "activity", historyTitleShowsGroup: true, group: trip }),
    "Goa trip",
  );
});

Deno.test("group title: ledger and People titles are unchanged by the Activity tab option", () => {
  for (const historyTitleShowsGroup of [false, true]) {
    assertEquals(groupDetailsTitle({ showMembers: false, listMode: "transactions", historyTitleShowsGroup, group: trip }), "Goa trip");
    assertEquals(groupDetailsTitle({ showMembers: true, listMode: "activity", historyTitleShowsGroup, group: trip }), "People");
  }
  const direct = { name: "Bob", kind: "direct" };
  assertEquals(groupDetailsTitle({ showMembers: false, listMode: "transactions", group: direct }), "Direct · Bob");
  assertEquals(
    groupDetailsTitle({ showMembers: false, listMode: "activity", historyTitleShowsGroup: true, group: direct }),
    "Direct · Bob",
  );
});
