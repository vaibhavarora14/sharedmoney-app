import { assertEquals } from "jsr:@std/assert@1";
import type { Balance, Group, GroupBalance } from "../types.ts";
import { simplifyUnifiedDebts } from "./currencyMerge.ts";
import { simplifyDebts } from "./debt.ts";
import { createPreviewRateBook } from "./previewRates.ts";
import { resolveRateBook } from "./rateBook.ts";
import {
  clubPersonSettlements,
  findCurrentParticipantId,
  groupContextsFromBalances,
  isCurrentUser,
  type GroupSettlementContext,
} from "./peopleSettlements.ts";
import { peopleBalancesByCurrency, type PersonBalances } from "./peopleBalances.ts";

const YOU = "u-you";
const book = createPreviewRateBook();

function balance(amount: number, extras: Partial<Balance> = {}): Balance {
  return { user_id: "", amount, currency: "INR", ...extras };
}

function you(groupId: string, amount: number, currency = "INR"): Balance {
  return balance(amount, {
    user_id: YOU,
    participant_id: `p-you-${groupId}`,
    full_name: "You",
    currency,
  });
}

function context(
  id: string,
  name: string,
  balances: Balance[],
  options: Partial<GroupSettlementContext> = {},
): GroupSettlementContext {
  return {
    groupId: id,
    groupName: name,
    balances,
    unifyEnabled: false,
    settlementCurrency: "INR",
    rateBook: book,
    defaultCurrency: "INR",
    ...options,
  };
}

function select(groups: GroupSettlementContext[]) {
  return peopleBalancesByCurrency(clubPersonSettlements(groups, YOU));
}

function amounts(person: PersonBalances): Record<string, number> {
  return Object.fromEntries(person.currencies.map((entry) => [entry.currency, entry.amount]));
}

Deno.test("peopleBalancesByCurrency returns nothing for empty input", () => {
  assertEquals(peopleBalancesByCurrency([]), []);
  assertEquals(select([]), []);
  assertEquals(peopleBalancesByCurrency([], { groups: [] }), []);
});

Deno.test("peopleBalancesByCurrency never adds two currencies together", () => {
  const people = select([
    context("trip", "Phuket", [
      you("trip", -1000, "INR"),
      you("trip", 500, "THB"),
      balance(1000, { user_id: "u-asha", participant_id: "p-asha-trip", full_name: "Asha", currency: "INR" }),
      balance(-500, { user_id: "u-asha", participant_id: "p-asha-trip", full_name: "Asha", currency: "THB" }),
    ]),
    context("home", "Flat", [
      you("home", 300, "INR"),
      balance(-300, { user_id: "u-asha", participant_id: "p-asha-home", full_name: "Asha" }),
    ]),
  ]);

  assertEquals(people.length, 1);
  const [asha] = people;
  // INR: -1000 (Phuket) + 300 (Flat). THB stays on its own.
  assertEquals(asha.currencies, [
    { currency: "INR", amount: -700, direction: "pay" },
    { currency: "THB", amount: 500, direction: "receive" },
  ]);
  assertEquals(
    asha.groups.map((group) => [group.groupName, group.currencies.map((entry) => [entry.currency, entry.amount])]),
    [
      ["Flat", [["INR", 300]]],
      ["Phuket", [["INR", -1000], ["THB", 500]]],
    ],
  );
});

Deno.test("peopleBalancesByCurrency keeps same-name people in different groups apart", () => {
  const groups = [
    context("trip", "Goa", [
      you("trip", -400),
      balance(400, { participant_id: "p-rahul-trip", full_name: "Rahul" }),
    ]),
    context("office", "Office lunch", [
      you("office", 250),
      balance(-250, { participant_id: "p-rahul-office", full_name: "rahul " }),
    ]),
  ];
  // The legacy clubbing merges them by name; the new selector must not.
  assertEquals(clubPersonSettlements(groups, YOU).length, 1);

  const people = select(groups);
  assertEquals(people.length, 2);
  assertEquals(
    people.map((person) => [person.key, person.groups.map((group) => group.groupId), amounts(person)]),
    [
      ["participant:trip:p-rahul-trip", ["trip"], { INR: -400 }],
      ["participant:office:p-rahul-office", ["office"], { INR: 250 }],
    ],
  );
  assertEquals(people.every((person) => person.userId === null && person.email === null), true);
});

Deno.test("peopleBalancesByCurrency merges the same user across groups by user ID", () => {
  const people = select([
    context("trip", "Goa", [
      you("trip", -500),
      balance(500, { user_id: "u-maya", participant_id: "p-maya-trip", full_name: "Maya" }),
    ]),
    context("home", "Flat", [
      you("home", 800),
      balance(-800, {
        user_id: "u-maya",
        participant_id: "p-maya-home",
        full_name: "Maya Kapoor",
        email: "Maya@Example.com",
      }),
    ]),
  ]);

  assertEquals(people.length, 1);
  const [maya] = people;
  assertEquals(maya.key, "user:u-maya");
  assertEquals(maya.userId, "u-maya");
  assertEquals(maya.displayName, "Maya Kapoor");
  assertEquals(maya.email, "maya@example.com");
  assertEquals(amounts(maya), { INR: 300 });
  assertEquals(maya.groups.map((group) => group.groupId), ["home", "trip"]);
});

Deno.test("peopleBalancesByCurrency identifies people with only an email", () => {
  const people = select([
    context("trip", "Goa", [
      you("trip", 600),
      balance(-600, { participant_id: "p-inv-trip", email: " Neel@Example.com ", full_name: "Neel" }),
    ]),
    context("home", "Flat", [
      you("home", 100),
      balance(-100, { participant_id: "p-inv-home", email: "neel@example.com" }),
    ]),
    context("gym", "Gym", [
      you("gym", 50),
      // A different email-only person with the same name stays separate.
      balance(-50, { participant_id: "p-other-gym", email: "neel.other@example.com", full_name: "Neel" }),
    ]),
  ]);

  assertEquals(people.length, 2);
  const byKey = new Map(people.map((person) => [person.key, person]));
  const neel = byKey.get("email:neel@example.com")!;
  assertEquals(neel.userId, null);
  assertEquals(neel.email, "neel@example.com");
  assertEquals(amounts(neel), { INR: 700 });
  assertEquals(neel.groups.map((group) => group.groupId), ["home", "trip"]);
  assertEquals(amounts(byKey.get("email:neel.other@example.com")!), { INR: 50 });
});

Deno.test("peopleBalancesByCurrency joins an email-only invite to the one account with that email", () => {
  const people = select([
    context("trip", "Goa", [
      you("trip", 200),
      balance(-200, { user_id: "u-neel", participant_id: "p-neel-trip", email: "neel@example.com", full_name: "Neel" }),
    ]),
    context("home", "Flat", [
      you("home", 100),
      balance(-100, { participant_id: "p-inv-home", email: "NEEL@example.com" }),
    ]),
  ]);

  assertEquals(people.map((person) => [person.key, amounts(person)]), [
    ["user:u-neel", { INR: 300 }],
  ]);
});

Deno.test("peopleBalancesByCurrency excludes groups you have left", () => {
  const groupBalances: GroupBalance[] = [
    {
      group_id: "active",
      group_name: "Flat",
      balances: [
        you("active", -300),
        balance(300, { user_id: "u-asha", participant_id: "p-asha-a", full_name: "Asha" }),
      ],
    },
    {
      group_id: "left",
      group_name: "Old trip",
      balances: [
        you("left", 900),
        balance(-900, { user_id: "u-asha", participant_id: "p-asha-l", full_name: "Asha" }),
      ],
    },
  ];
  const groups: Group[] = [
    { id: "active", name: "Flat", created_by: YOU, created_at: "", updated_at: "", user_status: "active" },
    { id: "left", name: "Old trip", created_by: YOU, created_at: "", updated_at: "", user_status: "left" },
  ];

  // Through the normal pipeline (left groups never become contexts).
  const contexts = groupContextsFromBalances({
    groupBalances,
    groups,
    prefsGroups: {},
    marketBook: book,
    preferredCurrency: "INR",
  });
  const viaPipeline = peopleBalancesByCurrency(clubPersonSettlements(contexts, YOU));
  assertEquals(viaPipeline.map((person) => [person.key, amounts(person)]), [["user:u-asha", { INR: -300 }]]);

  // And as a guard when the input still contains a left group's lines.
  const allContexts = groupBalances.map((group) => context(group.group_id, group.group_name, group.balances));
  const unfiltered = clubPersonSettlements(allContexts, YOU);
  assertEquals(amounts(peopleBalancesByCurrency(unfiltered)[0]), { INR: 600 });
  const guarded = peopleBalancesByCurrency(unfiltered, { groups });
  assertEquals(guarded.length, 1);
  assertEquals(amounts(guarded[0]), { INR: -300 });
  assertEquals(guarded[0].groups.map((group) => group.groupId), ["active"]);

  // Groups not in the list are treated like left groups.
  assertEquals(peopleBalancesByCurrency(unfiltered, { groups: [] }), []);
});

/**
 * What a group page shows for the viewer: the same edges GroupDashboard builds
 * (simplifyDebts, or simplifyUnifiedDebts when the group uses one currency),
 * filtered to edges involving the viewer. Signed: + they owe you.
 */
function groupPageFigures(group: GroupSettlementContext): Map<string, number> {
  const currentParticipantId = findCurrentParticipantId(group.balances, YOU);
  const edges = group.unifyEnabled
    ? simplifyUnifiedDebts(group.balances, group.settlementCurrency, group.rateBook, YOU, currentParticipantId)
    : simplifyDebts(group.balances, YOU, group.defaultCurrency, currentParticipantId);
  const figures = new Map<string, number>();
  for (const edge of edges) {
    const fromMe = isCurrentUser(edge.fromUser, YOU, currentParticipantId);
    const toMe = isCurrentUser(edge.toUser, YOU, currentParticipantId);
    if (fromMe === toMe) continue;
    const other = fromMe ? edge.toUser : edge.fromUser;
    const key = `${group.groupId}|${other.participant_id}|${edge.currency.toUpperCase()}`;
    figures.set(key, (figures.get(key) ?? 0) + (fromMe ? -edge.amount : edge.amount));
  }
  return figures;
}

Deno.test("peopleBalancesByCurrency per-group figures match the group page", () => {
  const groups = [
    // Three people, two currencies, no merge.
    context("phuket", "Phuket", [
      you("phuket", -1200.5, "INR"),
      you("phuket", 350, "THB"),
      balance(800.25, { user_id: "u-asha", participant_id: "p-asha-ph", full_name: "Asha", currency: "INR" }),
      balance(400.25, { participant_id: "p-rahul-ph", full_name: "Rahul", currency: "INR" }),
      balance(-350, { user_id: "u-asha", participant_id: "p-asha-ph", full_name: "Asha", currency: "THB" }),
    ]),
    // One combined currency with a custom rate.
    context("goa", "Goa", [
      you("goa", -1000, "INR"),
      you("goa", 200, "USD"),
      balance(1000, { user_id: "u-maya", participant_id: "p-maya-goa", full_name: "Maya", currency: "INR" }),
      balance(-200, { user_id: "u-maya", participant_id: "p-maya-goa", full_name: "Maya", currency: "USD" }),
    ], { unifyEnabled: true, rateBook: resolveRateBook(book, { "USD:INR": 80 }) }),
    // Two people you owe and are owed by; viewer not routed through others.
    context("flat", "Flat", [
      you("flat", 450),
      balance(-300, { user_id: "u-asha", participant_id: "p-asha-flat", full_name: "Asha" }),
      balance(-150, { participant_id: "p-rahul-flat", full_name: "Rahul" }),
    ]),
  ];

  const expected = new Map<string, number>();
  for (const group of groups) {
    for (const [key, value] of groupPageFigures(group)) expected.set(key, value);
  }

  const actual = new Map<string, number>();
  for (const person of select(groups)) {
    for (const group of person.groups) {
      for (const entry of group.currencies) {
        const participantIds = new Set(
          group.lines
            .filter((line) => line.currency.toUpperCase() === entry.currency)
            .map((line) => line.other.participant_id),
        );
        assertEquals(participantIds.size, 1);
        actual.set(`${group.groupId}|${[...participantIds][0]}|${entry.currency}`, entry.amount);
      }
    }
  }

  assertEquals(expected.size > 0, true);
  assertEquals(
    [...actual.entries()].sort(),
    [...expected.entries()].sort(),
  );
});

Deno.test("peopleBalancesByCurrency lists people you owe first, then by name", () => {
  const people = select([
    context("a", "A", [
      you("a", 100),
      balance(-100, { user_id: "u-zed", participant_id: "p-zed", full_name: "Zed" }),
    ]),
    context("b", "B", [
      you("b", -50, "USD"),
      you("b", 900, "INR"),
      balance(50, { user_id: "u-bea", participant_id: "p-bea", full_name: "Bea", currency: "USD" }),
      balance(-900, { user_id: "u-bea", participant_id: "p-bea", full_name: "Bea", currency: "INR" }),
    ]),
    context("c", "C", [
      you("c", 10),
      balance(-10, { user_id: "u-amy", participant_id: "p-amy", full_name: "Amy" }),
    ]),
  ]);
  assertEquals(people.map((person) => person.displayName), ["Bea", "Amy", "Zed"]);
});

Deno.test("peopleBalancesByCurrency keeps each group's kind, including one-off ledgers", () => {
  const people = select([
    context("ledger", "Asha, Dev +1", [
      you("ledger", -200),
      balance(200, { user_id: "u-asha", participant_id: "p-asha-ledger", full_name: "Asha" }),
    ], { kind: "oneoff" }),
    context("pair", "Direct", [
      you("pair", -100),
      balance(100, { user_id: "u-asha", participant_id: "p-asha-pair", full_name: "Asha" }),
    ], { kind: "direct" }),
    context("flat", "Flat", [
      you("flat", 50),
      balance(-50, { user_id: "u-asha", participant_id: "p-asha-flat", full_name: "Asha" }),
    ]),
  ]);

  assertEquals(people.length, 1);
  const kinds = Object.fromEntries(people[0].groups.map((group) => [group.groupId, group.kind]));
  assertEquals(kinds, { ledger: "oneoff", pair: "direct", flat: "standard" });
});
