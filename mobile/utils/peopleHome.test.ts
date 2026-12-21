import { assertEquals } from "jsr:@std/assert@1";
import type { PersonBalances } from "./peopleBalances.ts";
import {
  formatPeopleAmount,
  keptSeparateText,
  peopleHomeHeadline,
  peopleHomeSections,
  peopleHomeSummary,
  personAmountLines,
  personDirectionLabel,
  personGroupsLine,
  personGroupsMoreText,
  personGroupsSummary,
  personRowAccessibilityLabel,
  peopleTabBadgeCount,
} from "./peopleHome.ts";

function person(key: string, entries: Array<[string, number]>, groups: string[] = []): PersonBalances {
  return {
    key,
    displayName: key,
    email: null,
    avatarUrl: null,
    userId: null,
    currencies: entries.map(([currency, amount]) => ({
      currency,
      amount,
      direction: amount > 0.005 ? "receive" : amount < -0.005 ? "pay" : "settled",
    })),
    groups: groups.map((groupName, index) => ({
      groupId: `g${index}`,
      groupName,
      kind: "standard",
      currencies: [],
      lines: [],
    })),
  };
}

Deno.test("formatPeopleAmount uses Indian grouping, drops .00 and keeps paise", () => {
  assertEquals(formatPeopleAmount(150000, "INR"), "₹1,50,000");
  assertEquals(formatPeopleAmount(-1050, "INR"), "₹1,050");
  assertEquals(formatPeopleAmount(431.2, "INR"), "₹431.20");
});

Deno.test("summary adds one currency at a time and keeps the rest separate", () => {
  const people = [
    person("a", [["INR", 3850], ["USD", 40]]),
    person("b", [["INR", -1050]]),
    person("c", [["INR", 0]]),
  ];
  const summary = peopleHomeSummary(people, "INR");
  assertEquals(summary.primary, { currency: "INR", owedToYou: 3850, youOwe: 1050, net: 2800 });
  assertEquals(summary.separate, [{ currency: "USD", owedToYou: 40, youOwe: 0, net: 40 }]);
  assertEquals(peopleHomeHeadline(summary.primary!), "Overall, you're owed");
  assertEquals(keptSeparateText(summary.separate[0]), "$40 owed");
});

Deno.test("summary falls back to the most common currency when the preferred one is absent", () => {
  const people = [
    person("a", [["USD", -10]]),
    person("b", [["USD", -5], ["EUR", 3]]),
  ];
  const summary = peopleHomeSummary(people, "INR");
  assertEquals(summary.primary?.currency, "USD");
  assertEquals(summary.primary?.net, -15);
  assertEquals(peopleHomeHeadline(summary.primary!), "Overall, you owe");
  assertEquals(summary.separate.map((row) => row.currency), ["EUR"]);
  assertEquals(peopleHomeSummary([], "INR"), { primary: null, separate: [] });
});

Deno.test("even totals read as even", () => {
  const summary = peopleHomeSummary([person("a", [["INR", 100]]), person("b", [["INR", -100]])], "INR");
  assertEquals(peopleHomeHeadline(summary.primary!), "You're even");
  assertEquals(keptSeparateText({ currency: "USD", owedToYou: 5, youOwe: 5, net: 0 }), "Even in USD");
  assertEquals(keptSeparateText({ currency: "USD", owedToYou: 0, youOwe: 5, net: -5 }), "$5 you owe");
});

Deno.test("sections put anyone you owe first and keep the selector order", () => {
  const people = [person("pay", [["INR", -1]]), person("get", [["INR", 2]]), person("mixed", [["INR", 2], ["USD", -1]])];
  const sections = peopleHomeSections(people);
  assertEquals(sections.needsYou.map((p) => p.key), ["pay", "mixed"]);
  assertEquals(sections.everyoneElse.map((p) => p.key), ["get"]);
});

Deno.test("row text keeps one line per currency with shared or per-line words", () => {
  const same = person("Arjun", [["INR", 150000], ["USD", 40]], ["Goa trip", "NYC weekend"]);
  assertEquals(personAmountLines(same).map((line) => line.text), ["₹1,50,000", "$40"]);
  assertEquals(personDirectionLabel(same), "owes you");
  assertEquals(personGroupsLine(same), "Goa trip, NYC weekend");
  assertEquals(
    personRowAccessibilityLabel(same),
    "Arjun, Name only, Goa trip, NYC weekend, owes you ₹1,50,000, owes you $40",
  );
  const mixed = person("Meera", [["INR", -431.2], ["USD", 5]]);
  assertEquals(personDirectionLabel(mixed), null);
  assertEquals(personRowAccessibilityLabel(mixed), "Meera, Name only, you owe ₹431.20, owes you $5");
});

Deno.test("row subtitle is the first group plus a count, never a cut list", () => {
  const many = person("Bob", [["INR", 1521]], ["Mixed Roomies", "Multi Empty Audit", "Weekly Dinner Club"]);
  assertEquals(personGroupsSummary(many), "Mixed Roomies +2");
  assertEquals(personGroupsLine(many), "Mixed Roomies, Multi Empty Audit, Weekly Dinner Club");
  assertEquals(personGroupsSummary(person("Ravi", [["INR", -1]], ["You Owe Demo"])), "You Owe Demo");
  assertEquals(personGroupsSummary(person("Nobody", [["INR", 1]])), "");
});

Deno.test("+N after the group name leads with a no-break space so the gap always shows", () => {
  const two = person("SF", [["INR", 1]], ["SF trip", "Tahoe"]);
  assertEquals(personGroupsMoreText(two), " +1");
  assertEquals(`${two.groups[0].groupName}${personGroupsMoreText(two)}`, "SF trip +1");
  assertEquals(personGroupsMoreText(person("Bob", [["INR", 1]], ["a", "b", "c"])), " +2");
  assertEquals(personGroupsMoreText(person("Ravi", [["INR", 1]], ["Only"])), "");
  assertEquals(personGroupsMoreText(person("Nobody", [["INR", 1]])), "");
});

Deno.test("People tab badge equals the Needs you count, and is 0 when nobody needs you", () => {
  const people = [
    person("pay", [["INR", -1]]),
    person("get", [["INR", 2]]),
    person("usd", [["USD", 40]]),
    person("crossed", [["INR", 0]], ["Flat", "Trip"]),
  ];
  assertEquals(peopleTabBadgeCount(people), peopleHomeSections(people).needsYou.length);
  assertEquals(peopleTabBadgeCount(people), 1);
  assertEquals(peopleTabBadgeCount(people.filter((p) => p.displayName !== "pay")), 0);
  assertEquals(peopleTabBadgeCount([]), 0);
});
