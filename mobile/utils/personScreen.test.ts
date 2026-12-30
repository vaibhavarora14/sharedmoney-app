import { assertEquals } from "jsr:@std/assert@1";
import type { Balance, Settlement, Transaction } from "../types.ts";
import { createPreviewRateBook } from "./previewRates.ts";
import { clubPersonSettlements, type GroupSettlementContext } from "./peopleSettlements.ts";
import { peopleBalancesByCurrency, type PersonBalances } from "./peopleBalances.ts";
import {
  personBalanceTabs,
  mergedPersonHistory, recentDate, type HistorySource,
  personHistoryLines,
  personPayHint,
  personPayOption,
  personRemindMessage,
  personTabTitle,
  type PersonBalanceTab,
} from "./personScreen.ts";
import { accountUserId, personAccountStatus } from "./personStatus.ts";

const YOU = "u-you";
const book = createPreviewRateBook();

function balance(amount: number, extras: Partial<Balance> = {}): Balance {
  return { user_id: "", amount, currency: "INR", ...extras };
}

function you(groupId: string, amount: number, currency = "INR"): Balance {
  return balance(amount, { user_id: YOU, participant_id: `p-you-${groupId}`, full_name: "You", currency });
}

function context(id: string, name: string, balances: Balance[]): GroupSettlementContext {
  return {
    groupId: id,
    groupName: name,
    balances,
    unifyEnabled: false,
    settlementCurrency: "INR",
    rateBook: book,
    defaultCurrency: "INR",
  };
}

function people(groups: GroupSettlementContext[]): PersonBalances[] {
  return peopleBalancesByCurrency(clubPersonSettlements(groups, YOU));
}

function asha(): PersonBalances {
  const [person] = people([
    context("goa", "Goa trip", [
      you("goa", 1200),
      balance(-1200, { user_id: "u-asha", participant_id: "p-asha-goa", full_name: "Asha Rao" }),
    ]),
    context("nyc", "NYC weekend", [
      you("nyc", 40, "USD"),
      you("nyc", -250, "INR"),
      balance(-40, { user_id: "u-asha", participant_id: "p-asha-nyc", full_name: "Asha Rao", currency: "USD" }),
      balance(250, { user_id: "u-asha", participant_id: "p-asha-nyc", full_name: "Asha Rao", currency: "INR" }),
    ]),
  ]);
  return person;
}

function summary(tabs: PersonBalanceTab[]) {
  return tabs.map((tab) => [tab.id, tab.amount, tab.direction, tab.line.currency, tab.line.amount]);
}

Deno.test("personBalanceTabs gives one tab per group and currency, never summing two currencies", () => {
  const tabs = personBalanceTabs(asha());
  assertEquals(summary(tabs), [
    ["goa:INR", 1200, "receive", "INR", 1200],
    ["nyc:INR", -250, "pay", "INR", 250],
    ["nyc:USD", 40, "receive", "USD", 40],
  ]);
  // Every tab's settle line is in that tab's currency only.
  assertEquals(tabs.every((tab) => tab.line.currency === tab.currency), true);
});

Deno.test("personBalanceTabs leaves out groups the viewer has left", () => {
  const person = asha();
  const tabs = personBalanceTabs(person, {
    groups: [
      { id: "goa", user_status: "active" },
      { id: "nyc", user_status: "left" },
    ],
  });
  assertEquals(tabs.map((tab) => tab.id), ["goa:INR"]);
  // A group missing from the viewer's list is treated as former too.
  assertEquals(personBalanceTabs(person, { groups: [{ id: "nyc", user_status: "active" }] }).map((tab) => tab.id), [
    "nyc:INR",
    "nyc:USD",
  ]);
  assertEquals(personBalanceTabs(null), []);
});

Deno.test("personBalanceTabs skips settled currencies", () => {
  const person: PersonBalances = {
    ...asha(),
    groups: asha().groups.map((group) => ({
      ...group,
      currencies: group.currencies.map((entry) =>
        entry.currency === "USD" ? { ...entry, amount: 0, direction: "settled" as const } : entry
      ),
    })),
  };
  assertEquals(personBalanceTabs(person).map((tab) => tab.id), ["goa:INR", "nyc:INR"]);
});

Deno.test("personBalanceTabs merges same-currency lines of one group into one settle line", () => {
  const base = asha();
  const goa = base.groups.find((group) => group.groupId === "goa")!;
  const extra = { ...goa.lines[0], amount: 300, signedAmount: 300 };
  const person: PersonBalances = {
    ...base,
    groups: [{
      ...goa,
      currencies: [{ currency: "INR", amount: 1500, direction: "receive" }],
      lines: [goa.lines[0], extra],
    }],
  };
  const [tab] = personBalanceTabs(person);
  assertEquals([tab.amount, tab.line.amount, tab.line.signedAmount, tab.line.direction], [1500, 1500, 1500, "receive"]);
});

function payTab(currency: string, userId: string | undefined): PersonBalanceTab {
  const tab = personBalanceTabs(asha()).find((entry) => entry.id === "nyc:INR")!;
  return {
    ...tab,
    currency,
    line: { ...tab.line, currency, other: { ...tab.line.other, user_id: userId as string } },
  };
}

Deno.test("personPayOption hides UPI for name-only payees and non-INR currencies", () => {
  assertEquals(personPayOption(payTab("INR", "u-asha")), { upi: false, reason: "unknown" });
  assertEquals(personPayOption(payTab("INR", "u-asha"), "asha@upi"), { upi: true });
  assertEquals(personPayOption(payTab("INR", undefined)), { upi: false, reason: "name_only" });
  assertEquals(personPayOption(payTab("INR", "")), { upi: false, reason: "name_only" });
  assertEquals(personPayOption(payTab("USD", "u-asha")), { upi: false, reason: "not_inr" });
  assertEquals(personPayOption(payTab("INR", "u-asha"), null), { upi: false, reason: "no_upi_id" });
  assertEquals(personPayOption(payTab("INR", "u-asha"), "  "), { upi: false, reason: "no_upi_id" });
  const receive = personBalanceTabs(asha()).find((entry) => entry.id === "goa:INR")!;
  assertEquals(personPayOption(receive, "asha@upi"), { upi: false, reason: "not_paying" });
});

Deno.test("personPayHint never promises UPI when it is hidden", () => {
  const tab = payTab("INR", "u-asha");
  assertEquals(
    personPayHint({ upi: true }, tab, "Asha Rao"),
    "Pay ₹250 to Asha with your UPI app on the next screen. When you come back, we ask if it went through.",
  );
  // Pay opens the settle form first, so no hint claims to open the UPI app.
  for (const option of [
    { upi: true } as const,
    ...(["name_only", "not_inr", "no_upi_id", "unknown", "not_paying"] as const).map((reason) => ({ upi: false as const, reason })),
  ]) {
    assertEquals(personPayHint(option, tab, "Asha").includes("Opens your UPI app"), false);
    assertEquals(personPayHint(option, tab, "Asha").includes("with your UPI app"), option.upi);
  }
  assertEquals(personPayHint({ upi: false, reason: "name_only" }, tab, "Asha").includes("UPI ID"), true);
  assertEquals(personPayHint({ upi: false, reason: "not_inr" }, payTab("USD", "u-asha"), "Asha"),
    "UPI works in rupees only. Record how you paid in USD.");
  assertEquals(personPayHint({ upi: false, reason: "unknown" }, tab, "Asha"), "Choose how you paid on the next screen.");
  assertEquals(personPayHint({ upi: false, reason: "not_paying" }, tab, "Asha"), "");
});

Deno.test("balance rows distinguish direct, one-off and standard ledgers", () => {
  assertEquals(personTabTitle({ groupName: "Asha, Dev +1", kind: "oneoff" }), "Bill with Asha, Dev +1");
  assertEquals(personTabTitle({ groupName: " ", kind: "oneoff" }), "Shared bill");
  // Unchanged for named groups and 1:1 ledgers.
  assertEquals(personTabTitle({ groupName: "Goa trip", kind: "standard" }), "Goa trip");
  assertEquals(personTabTitle({ groupName: "Asha", kind: "direct" }), "Just you two");
});

const ME = { participantId: "p-you", userId: YOU };
const THEM = { participantId: "p-asha", userId: "u-asha", name: "Asha Rao" };

function bill(id: number, extras: Partial<Transaction>): Transaction {
  return {
    id,
    amount: 3600,
    description: `Bill ${id}`,
    date: "2026-12-12",
    type: "expense",
    group_id: "goa",
    currency: "INR",
    paid_by_participant_id: "p-you",
    splits: [
      { participant_id: "p-you", amount: 1200 },
      { participant_id: "p-asha", amount: 1200 },
      { participant_id: "p-ravi", amount: 1200 },
    ],
    ...extras,
  };
}

function payment(id: string, extras: Partial<Settlement>): Settlement {
  return {
    id,
    group_id: "goa",
    from_user_id: "u-asha",
    to_user_id: YOU,
    from_participant_id: "p-asha",
    to_participant_id: "p-you",
    amount: 300,
    currency: "INR",
    created_by: YOU,
    created_at: "2026-12-13T10:00:00Z",
    ...extras,
  };
}

Deno.test("personHistoryLines keeps only this group and this currency", () => {
  const lines = personHistoryLines({
    transactions: [
      bill(1, { description: "Dinner" }),
      bill(2, { currency: "USD", description: "Dollar taxi" }),
      bill(3, { group_id: "nyc", description: "Other group" }),
      bill(4, { currency: undefined, description: "Old row, default currency" }),
      bill(5, { type: "income", description: "Income" }),
    ],
    settlements: [
      payment("s1", { notes: "UPI · for Dinner" }),
      payment("s2", { currency: "USD" }),
      payment("s3", { group_id: "nyc" }),
    ],
    groupId: "goa",
    currency: "INR",
    you: ME,
    them: THEM,
    fallbackCurrency: "INR",
  });
  // Newest day first; same-day rows without a timestamp keep their feed order.
  assertEquals(lines.map((line) => line.id), ["payment:s1", "bill:1", "bill:4"]);
});

Deno.test("personHistoryLines shows only bills between the two of you, with stored shares", () => {
  const lines = personHistoryLines({
    transactions: [
      bill(1, { description: "Dinner", date: "2026-12-12" }),
      bill(2, {
        description: "Cab",
        date: "2026-12-11",
        amount: 900,
        paid_by_participant_id: "p-asha",
        splits: [{ participant_id: "p-you", amount: 450 }, { participant_id: "p-asha", amount: 450 }],
      }),
      // Ravi paid and Asha owes Ravi: not between you two.
      bill(3, {
        date: "2026-12-10",
        paid_by_participant_id: "p-ravi",
        splits: [{ participant_id: "p-asha", amount: 1800 }, { participant_id: "p-ravi", amount: 1800 }],
      }),
      // You paid only for yourself and Ravi.
      bill(4, {
        date: "2026-12-09",
        splits: [{ participant_id: "p-you", amount: 1800 }, { participant_id: "p-ravi", amount: 1800 }],
      }),
    ],
    settlements: [],
    groupId: "goa",
    currency: "INR",
    you: ME,
    them: THEM,
  });
  assertEquals(lines.length, 2);
  const [dinner, cab] = lines;
  if (dinner.kind !== "bill" || cab.kind !== "bill") throw new Error("expected bills");
  assertEquals([dinner.title, dinner.detail, dinner.shareLabel, dinner.share, dinner.tone], [
    "Dinner",
    "You paid ₹3,600 · 3 ways",
    "Their share",
    "₹1,200",
    "receive",
  ]);
  assertEquals([cab.detail, cab.shareLabel, cab.share, cab.tone], ["Asha paid ₹900 · 2 ways", "Your share", "₹450", "pay"]);
});

Deno.test("personHistoryLines falls back to split participant ids and legacy user ids", () => {
  const lines = personHistoryLines({
    transactions: [bill(1, { splits: [], split_among_participant_ids: ["p-you", "p-asha"] })],
    settlements: [payment("s1", { from_participant_id: undefined, to_participant_id: undefined, created_by: "u-asha" })],
    groupId: "goa",
    currency: "INR",
    you: ME,
    them: THEM,
  });
  const [paid, dinner] = lines;
  if (paid.kind !== "payment" || dinner.kind !== "bill") throw new Error("unexpected order");
  assertEquals([paid.title, paid.amountLabel, paid.amount, paid.recordedBy], ["Asha paid you", "received", "₹300", "Recorded by Asha"]);
  assertEquals([dinner.detail, dinner.share], ["You paid ₹3,600 · 2 ways", null]);
});

Deno.test("personHistoryLines keeps paise and Indian grouping, and labels your payments", () => {
  const [line] = personHistoryLines({
    transactions: [],
    settlements: [payment("s1", {
      amount: 123456.5,
      from_participant_id: "p-you",
      to_participant_id: "p-asha",
      from_user_id: YOU,
      to_user_id: "u-asha",
    })],
    groupId: "goa",
    currency: "INR",
    you: ME,
    them: THEM,
  });
  if (line.kind !== "payment") throw new Error("expected payment");
  assertEquals([line.title, line.amountLabel, line.amount, line.recordedBy, line.tone], [
    "You paid Asha",
    "paid",
    "₹1,23,456.50",
    "Recorded by you",
    "pay",
  ]);
});

Deno.test("Recent uses calendar dates and the year only for older years", () => {
  const now = new Date(2026, 11, 17, 12);
  assertEquals(recentDate({year:2026,month:12,day:17},now),"17 Dec");
  assertEquals(recentDate({year:2025,month:12,day:12},now),"12 Dec 2025");
  assertEquals(recentDate(null,now),"Earlier");
});

Deno.test("personRemindMessage matches Settle up copy for app members and off-app people", () => {
  const tab = personBalanceTabs(asha()).find((entry) => entry.id === "goa:INR")!;
  assertEquals(
    personRemindMessage(tab.line, "https://example.test/g/goa"),
    "Hi Asha, quick one from Goa trip: you owe me ₹1,200. No rush. Once you've paid, mark it settled in the group:\n\nhttps://example.test/g/goa",
  );
  const offApp = { ...tab.line, other: { ...tab.line.other, user_id: "" } };
  assertEquals(
    personRemindMessage(offApp, "https://example.test/g/goa"),
    "Hi Asha, quick one from Goa trip: you owe me ₹1,200. No rush, just let me know once you've paid.",
  );
  assertEquals(personRemindMessage({ ...tab.line, direction: "pay" }, "x"), "");
});

// --- People without an account, as the balances function returns them ------
// A participant with no account comes back with `user_id` set to the same
// value as `participant_id`, no email and no profile fields.

const RAVI_PID = "e2222222-2222-2222-2222-222222222222";

function placeholderRow(amount: number, extras: Partial<Balance> = {}): Balance {
  return balance(amount, {
    user_id: RAVI_PID,
    participant_id: RAVI_PID,
    full_name: "Ravi",
    avatar_url: null,
    ...extras,
  });
}

function ravi(extras: Partial<Balance> = {}, youAmount = -500): PersonBalances {
  const [person] = people([
    context("demo", "You Owe Demo", [you("demo", youAmount), placeholderRow(-youAmount, extras)]),
  ]);
  return person;
}

Deno.test("accountUserId ignores a participant ID echoed in user_id", () => {
  assertEquals(accountUserId({ user_id: RAVI_PID, participant_id: RAVI_PID }), null);
  assertEquals(accountUserId({ user_id: "", participant_id: RAVI_PID }), null);
  assertEquals(accountUserId({ user_id: null, participant_id: RAVI_PID }), null);
  assertEquals(accountUserId(null), null);
  assertEquals(accountUserId({ user_id: "u-asha", participant_id: "p-asha" }), "u-asha");
  assertEquals(accountUserId({ user_id: "u-asha" }), "u-asha");
});

Deno.test("a name-only person from the balances response is Name only, not Joined", () => {
  const person = ravi();
  // The upstream selector passes the echoed ID through; the Person screen must not trust it.
  assertEquals(person.userId, RAVI_PID);
  assertEquals(person.email, null);
  assertEquals(personAccountStatus(person), "name_only");
  const [tab] = personBalanceTabs(person);
  assertEquals([tab.id, tab.direction, tab.amount], ["demo:INR", "pay", -500]);
  assertEquals(tab.line.other.user_id, "", "no account ID reaches the settle form");
  assertEquals(tab.line.other.participant_id, RAVI_PID, "the participant is still recorded against");
});

Deno.test("an email-only person from the balances response is Invited", () => {
  const person = ravi({ email: "ravi@example.test" });
  assertEquals(personAccountStatus(person), "invited");
  assertEquals(personBalanceTabs(person)[0].line.other.user_id, "");
});

Deno.test("a name-only payee gets the name-only Pay reason, never a UPI ID lookup result", () => {
  const [tab] = personBalanceTabs(ravi());
  // Even if a UPI ID were somehow supplied, a name-only payee is never offered UPI.
  assertEquals(personPayOption(tab), { upi: false, reason: "name_only" });
  assertEquals(personPayOption(tab, "someone@upi"), { upi: false, reason: "name_only" });
  assertEquals(personPayOption(tab, null), { upi: false, reason: "name_only" });
  // The raw response shape, before the tab clears it, is name-only too.
  const raw = { ...tab, line: { ...tab.line, other: { ...tab.line.other, user_id: RAVI_PID } } };
  assertEquals(personPayOption(raw, "someone@upi"), { upi: false, reason: "name_only" });
  assertEquals(
    personPayHint(personPayOption(tab), tab, "Ravi"),
    "Ravi isn't on SharedMoney, so there's no UPI ID to pay. Record cash or another way.",
  );
});

Deno.test("Remind for a name-only person uses the off-app copy without a group link", () => {
  const [tab] = personBalanceTabs(ravi({}, 500));
  assertEquals(tab.direction, "receive");
  const raw = { ...tab.line, other: { ...tab.line.other, user_id: RAVI_PID } };
  for (const line of [tab.line, raw]) {
    assertEquals(
      personRemindMessage(line, "https://example.test/g/demo"),
      "Hi Ravi, quick one from You Owe Demo: you owe me ₹500. No rush, just let me know once you've paid.",
    );
  }
});

Deno.test("a joined person keeps their account through the same path", () => {
  const person = asha();
  assertEquals(personAccountStatus(person), "joined");
  const tab = personBalanceTabs(person).find((entry) => entry.id === "nyc:INR")!;
  assertEquals(tab.line.other.user_id, "u-asha");
  assertEquals(personPayOption(tab, "asha@upi"), { upi: true });
});

Deno.test("Recent waits for a complete date across group pages and retains the source group", () => {
  const tabs = personBalanceTabs(asha());
  const feed = (group: string, id: number, date: string): HistorySource => ({
    transactions: [bill(id, { group_id:group, date, paid_by_participant_id:"p-you-"+group,
      splits:[{participant_id:"p-asha-"+group,amount:1200}] })],
    settlements:[], loading:false, more:false, failed:false,
  });
  const goa = feed("goa",1,"2026-12-12");
  const nyc = feed("nyc",2,"2026-12-13");
  const sources = new Map([["goa",goa]]);
  const visible = () => mergedPersonHistory(tabs,sources,YOU,"Asha").map(e => [e.groupId,e.line.id]);
  assertEquals(visible(),[]);
  sources.set("nyc",nyc);
  goa.more = true;
  assertEquals(visible(),[["nyc","bill:2"]]);
  goa.more = false;
  assertEquals(visible(),[["nyc","bill:2"],["goa","bill:1"]]);
  sources.set("nyc",{...nyc,transactions:[],failed:true});
  assertEquals(visible(),[["goa","bill:1"]]);
  sources.set("nyc", {...nyc, transactions:[], loading:true, retrying:true});
  assertEquals(visible(),[["goa","bill:1"]]);
  assertEquals(recentDate({year:2025,month:7,day:15},new Date(2026,11,30)),"15 Jul 2025");
});

Deno.test("Recent shows the viewer net for multiple payers, including zero and reversed direction", () => {
  for (const [mine, amount, direction] of [[20,"₹30","pay"],[50,"₹0","settled"],[80,"₹30","receive"]] as const) {
    const [row] = personHistoryLines({
      groupId:"goa",currency:"INR",you:ME,them:THEM,settlements:[],
      transactions:[bill(44, {amount:100,
        payers:[{participant_id:"p-you",amount:mine},{participant_id:"p-asha",amount:100-mine}],
        splits:[{participant_id:"p-you",amount:50},{participant_id:"p-asha",amount:50}],
      })],
    });
    if (row.kind !== "bill") throw Error("missing shared expense");
    assertEquals([row.share,row.tone],[amount,direction]);
  }
});
