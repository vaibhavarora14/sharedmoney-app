import { assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  countUpFrameText,
  firstExpenseCardTitle,
  firstExpenseCardVariant,
  INITIAL_FIRST_EXPENSE_TRACKER,
  observeFirstExpense,
  type FirstExpenseObservation,
  type FirstExpenseTracker,
} from "./firstExpenseMoment.ts";

const mine = { type: "expense", user_id: "me" };
const theirs = { type: "expense", user_id: "riya" };

function obs(rows: FirstExpenseObservation["rows"], extra: Partial<FirstExpenseObservation> = {}): FirstExpenseObservation {
  return { ledgerReady: true, balancesReady: true, rows, viewerUserId: "me", viewerParticipantId: "p-me", ...extra };
}

function run(steps: FirstExpenseObservation[]): boolean[] {
  let tracker: FirstExpenseTracker = INITIAL_FIRST_EXPENSE_TRACKER;
  return steps.map((step) => {
    const result = observeFirstExpense(tracker, step);
    tracker = result.tracker;
    return result.fire;
  });
}

Deno.test("fires once when an empty group gets the viewer's first expense", () => {
  assertEquals(run([obs([]), obs([mine]), obs([mine]), obs([mine, mine])]), [false, true, false, false]);
});

Deno.test("never fires for a group that already had expenses when opened", () => {
  assertEquals(run([obs([mine]), obs([mine, mine])]), [false, false]);
});

Deno.test("refetches with no change never fire", () => {
  assertEquals(run([obs([]), obs([]), obs([])]), [false, false, false]);
});

Deno.test("waits for the ledger before taking a baseline", () => {
  // Loading snapshot shows zero rows; it must not become the baseline.
  assertEquals(run([obs([], { ledgerReady: false }), obs([mine])]), [false, false]);
});

Deno.test("someone else's first expense does not fire, and later ones by me do not either", () => {
  assertEquals(run([obs([]), obs([theirs]), obs([theirs, mine])]), [false, false, false]);
});

Deno.test("counts an expense the viewer paid via participant id", () => {
  assertEquals(
    run([obs([]), obs([{ type: "expense", user_id: "riya", paid_by_participant_id: "p-me" }])]),
    [false, true],
  );
});

Deno.test("income rows are not expenses", () => {
  assertEquals(run([obs([{ type: "income", user_id: "me" }]), obs([{ type: "income", user_id: "me" }, mine])]), [false, true]);
});

Deno.test("waits for balances to settle so the count-up lands on the real number", () => {
  assertEquals(
    run([obs([]), obs([mine], { balancesReady: false }), obs([mine], { balancesReady: true })]),
    [false, false, true],
  );
});

Deno.test("no viewer means no moment", () => {
  assertEquals(run([obs([], { viewerUserId: null }), obs([mine], { viewerUserId: null })]), [false, false]);
});

Deno.test("card variant and copy", () => {
  assertEquals(firstExpenseCardVariant("You're owed", 2), "owed");
  assertEquals(firstExpenseCardVariant("You owe", 1), "owe");
  assertEquals(firstExpenseCardVariant("You're even", 0), "square");
  assertEquals(firstExpenseCardVariant("You're owed", 0), "square");
  assertEquals(firstExpenseCardTitle("owed"), "Who owes you");
  assertEquals(firstExpenseCardTitle("owe"), "Who you owe");
  assertEquals(firstExpenseCardTitle("square"), "You're square");
});

Deno.test("count-up frames keep symbol, grouping and decimals and end exactly on the final text", () => {
  assertEquals(countUpFrameText("₹840", 0), "₹0");
  assertEquals(countUpFrameText("₹840", 0.5), "₹420");
  assertEquals(countUpFrameText("₹840", 1), "₹840");
  assertEquals(countUpFrameText("₹1,20,000", 0.5), "₹60,000");
  assertEquals(countUpFrameText("₹1,20,000", 0.999), "₹1,19,880");
  assertEquals(countUpFrameText("$1,200,000", 0.5), "$600,000");
  assertEquals(countUpFrameText("€42.50", 0.5), "€21.25");
  assertEquals(countUpFrameText("₹0", 0.3), "₹0");
  assertEquals(countUpFrameText("Show in one currency", 0.5), "Show in one currency");
});
