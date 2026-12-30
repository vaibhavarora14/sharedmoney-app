import { assertEquals } from "jsr:@std/assert@1";
import type { PersonBalances } from "./peopleBalances.ts";
import {
  formatPeopleAmount,
  homeHero, personAddition, personTotals,
  peopleHomeSections,
  peopleHomeSummary,
  personGroupsLine,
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
  assertEquals(homeHero(summary)?.headline,"You're owed");
  assertEquals(homeHero(summary)?.detail,"You're also owed $40, kept in USD");
});

Deno.test("summary falls back to the most common currency when the preferred one is absent", () => {
  const people = [
    person("a", [["USD", -10]]),
    person("b", [["USD", -5], ["EUR", 3]]),
  ];
  const summary = peopleHomeSummary(people, "INR");
  assertEquals(summary.primary?.currency, "USD");
  assertEquals(summary.primary?.net, -15);
  assertEquals(homeHero(summary)?.headline, "You owe");
  assertEquals(summary.separate.map((row) => row.currency), ["EUR"]);
  assertEquals(peopleHomeSummary([], "INR"), { primary: null, separate: [] });
});

Deno.test("even totals read as even", () => {
  const summary = peopleHomeSummary([person("a", [["INR", 100]]), person("b", [["INR", -100]])], "INR");
  assertEquals(homeHero(summary)?.headline,"You're even overall");
});

Deno.test("sections put anyone you owe first and keep the selector order", () => {
  const people = [person("pay", [["INR", -1]]), person("get", [["INR", 2]]), person("mixed", [["INR", 2], ["USD", -1]])];
  const sections = peopleHomeSections(people);
  assertEquals(sections.needsYou.map((p) => p.key), ["pay", "mixed"]);
  assertEquals(sections.everyoneElse.map((p) => p.key), ["get"]);
});

Deno.test("row text keeps one line per currency with shared or per-line words", () => {
  const same = person("Arjun", [["INR", 150000], ["USD", 40]], ["Goa trip", "NYC weekend"]);
  assertEquals(personAddition(same,"INR"),"also owes you $40");

  assertEquals(personGroupsLine(same), "Goa trip, NYC weekend");
  assertEquals(
    personRowAccessibilityLabel(same),
    "Arjun, Name only, Goa trip, NYC weekend, owes you ₹1,50,000, owes you $40",
  );
  const mixed = person("Meera", [["INR", -431.2], ["USD", 5]]);
  assertEquals(personAddition(mixed,"INR"),"owes you $5");
  assertEquals(personRowAccessibilityLabel(mixed), "Meera, Name only, you owe ₹431.20, owes you $5");
});

Deno.test("net-zero person keeps the home card when the group balances are open", () => {
  const offset = person("Asha",[["INR",0]],["First","Second"]);
  offset.groups[0].currencies = [{currency:"INR",direction:"pay",amount:-500}];
  offset.groups[1].currencies = [{currency:"INR",direction:"receive",amount:500}];
  assertEquals(homeHero(peopleHomeSummary([offset],"INR"))?.amount,"₹0");
  assertEquals(homeHero(peopleHomeSummary([offset],"INR"))?.detail,"You owe ₹500 and are owed ₹500");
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

Deno.test("People net zero retains open balances and only mentions material extra currencies", () => {
  const owing = person("One", [["INR", -600], ["USD", -40]]);
  const owed = person("Two", [["INR", 600], ["USD", 40]]);
  assertEquals(homeHero(peopleHomeSummary([owing, owed], "INR")), {
    headline: "You're even overall", amount: "₹0", detail: "You owe ₹600 and are owed ₹600",
  });
  owed.currencies.pop();
  assertEquals(homeHero(peopleHomeSummary([owing, owed], "INR")), {
    headline: "You're even in INR", amount: "₹0", detail: "You owe $40, kept in USD",
  });
  assertEquals(personAddition(owing,"INR"), "you also owe $40");
  assertEquals(personTotals(owing,"USD").primary.amount, -40);
  assertEquals(personAddition(person("Three",[["INR", 20], ["USD",-40]]),"INR"),"you owe $40");
  const multi = person("Four",[["INR",500],["USD",-40],["EUR",25]]);
  assertEquals(personAddition(multi,"INR"),"2 more currencies");
  assertEquals(homeHero(peopleHomeSummary([multi],"INR"))?.detail, "You're also owed €25 and owe $40, kept separate");
});
