import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  type DbError,
  type PayerDb,
  type PayerRow,
  type PayerShare,
  replacePayers,
  updateTransactionKeepingPayers,
  writeCreatedPayers,
} from "./payer-writes.ts";

// In-memory stand-in for Postgres + PostgREST. Every method is one request:
// it applies its statement, then runs the DEFERRABLE INITIALLY DEFERRED
// constraint triggers from 20261128180000_transaction_payers.sql at "commit",
// and rolls the whole request back if one of them raises.
type Tx = { id: number; amount: number; type: "expense" | "income"; paid_by_participant_id: string | null };

class FakeDb implements PayerDb {
  txs = new Map<number, Tx>();
  payers: PayerRow[] = [];
  payerWrites = 0;

  private snapshot() {
    return { txs: new Map([...this.txs].map(([k, v]) => [k, { ...v }])), payers: this.payers.map((p) => ({ ...p })) };
  }

  private restore(s: ReturnType<FakeDb["snapshot"]>) {
    this.txs = s.txs;
    this.payers = s.payers;
  }

  private sumFor(id: number) {
    return this.payers.filter((p) => p.transaction_id === id).reduce((a, p) => a + p.amount, 0);
  }

  // public.transaction_payer_rows_match_total(): rows (if any) must add up to the amount.
  private payerTotalError(id: number): DbError {
    const tx = this.txs.get(id);
    if (!tx) return null;
    const paid = this.sumFor(id);
    if (paid === 0) return null;
    return Math.abs(paid - tx.amount) > 0.01
      ? { message: "Payer amounts must add up to the expense total", code: "23514" }
      : null;
  }

  private request(statement: () => DbError, deferred: () => DbError): { error: DbError } {
    const before = this.snapshot();
    const error = statement() ?? deferred();
    if (error) this.restore(before);
    return { error };
  }

  /** Deferred triggers queued by a transactions INSERT/UPDATE. */
  private afterTransactionWrite(id: number, amountChanged: boolean): DbError {
    const tx = this.txs.get(id)!;
    // public.ensure_transaction_payer_row()
    if (tx.type === "expense" && tx.paid_by_participant_id && !this.payers.some((p) => p.transaction_id === id)) {
      this.payers.push({ transaction_id: id, participant_id: tx.paid_by_participant_id, amount: tx.amount });
    }
    // transaction_amount_matches_payers (UPDATE OF amount) and
    // transaction_payers_sum_matches_total (for a row ensure_row added) run the
    // same check: payer rows, if any, must add up to the amount.
    void amountChanged;
    return this.payerTotalError(id);
  }

  insertTransaction(tx: Tx) {
    return this.request(() => {
      this.txs.set(tx.id, { ...tx });
      return null;
    }, () => this.afterTransactionWrite(tx.id, false));
  }

  async updateTransaction(id: number, patch: Partial<Tx>): Promise<{ data: Tx | null; error: DbError }> {
    const prevAmount = this.txs.get(id)?.amount;
    const { error } = this.request(() => {
      this.txs.set(id, { ...this.txs.get(id)!, ...patch });
      return null;
    }, () => this.afterTransactionWrite(id, patch.amount !== undefined && patch.amount !== prevAmount));
    return await Promise.resolve({ data: error ? null : { ...this.txs.get(id)! }, error });
  }

  // --- PayerDb -------------------------------------------------------------
  async selectPayers(id: number) {
    const data: PayerShare[] = this.payers
      .filter((p) => p.transaction_id === id)
      .map((p) => ({ participant_id: p.participant_id, amount: p.amount }));
    return await Promise.resolve({ data, error: null });
  }

  async deletePayers(id: number) {
    this.payerWrites++;
    return await Promise.resolve(this.request(() => {
      this.payers = this.payers.filter((p) => p.transaction_id !== id);
      return null;
    }, () => this.payerTotalError(id))); // transaction_payers_sum_matches_total
  }

  async insertPayers(rows: PayerRow[]) {
    this.payerWrites++;
    return await Promise.resolve(this.request(() => {
      for (const row of rows) {
        // UNIQUE (transaction_id, participant_id): checked immediately.
        if (this.payers.some((p) => p.transaction_id === row.transaction_id && p.participant_id === row.participant_id)) {
          return { message: "duplicate key value violates unique constraint", code: "23505" };
        }
        this.payers.push({ ...row });
      }
      return null;
    }, () => this.firstTotalError(rows)));
  }

  async upsertPayers(rows: PayerRow[]) {
    this.payerWrites++;
    return await Promise.resolve(this.request(() => {
      for (const row of rows) {
        const hit = this.payers.find((p) => p.transaction_id === row.transaction_id && p.participant_id === row.participant_id);
        if (hit) hit.amount = row.amount;
        else this.payers.push({ ...row });
      }
      return null;
    }, () => this.firstTotalError(rows)));
  }

  private firstTotalError(rows: PayerRow[]): DbError {
    for (const id of new Set(rows.map((r) => r.transaction_id))) {
      const e = this.payerTotalError(id);
      if (e) return e;
    }
    return null;
  }

  /** Put an already-consistent expense in place (no triggers), as a prior create would. */
  seed(tx: Tx, payers: PayerRow[]) {
    this.txs.set(tx.id, { ...tx });
    this.payers.push(...payers.map((p) => ({ ...p })));
  }

  rowsFor(id: number) {
    return this.payers
      .filter((p) => p.transaction_id === id)
      .map((p) => [p.participant_id, p.amount] as const)
      .sort();
  }
}

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const row = (transaction_id: number, participant_id: string, amount: number): PayerRow => ({ transaction_id, participant_id, amount });

// The create path as index.ts runs it: insert the transaction, then its payers.
async function create(db: FakeDb, tx: Tx, payers: PayerRow[]) {
  const inserted = db.insertTransaction(tx);
  assertEquals(inserted.error, null);
  return await writeCreatedPayers(db, payers);
}

// The update path as index.ts runs it: update the transaction (keeping payers
// consistent), then replace or rescale payer rows.
async function edit(
  db: FakeDb,
  id: number,
  patch: Partial<Tx>,
  payers: PayerShare[] | null,
): Promise<{ error: unknown }> {
  const touchesPayers = payers !== null || patch.amount !== undefined;
  const { data, error, previousPayers } = await updateTransactionKeepingPayers(db, {
    transactionId: id,
    touchesPayers,
    updateTransaction: () => db.updateTransaction(id, patch),
  });
  if (error || !data) return { error: error ?? "not found" };
  const fallback = data.paid_by_participant_id && data.type === "expense"
    ? row(id, data.paid_by_participant_id, data.amount)
    : null;
  if (payers) {
    return await replacePayers(db, id, payers.map((p) => row(id, p.participant_id, p.amount)), fallback);
  }
  if (patch.amount !== undefined && previousPayers.length > 0) {
    const total = previousPayers.reduce((a, p) => a + p.amount, 0);
    const scaled = previousPayers.map((p) => row(id, p.participant_id, Math.round((p.amount / total) * patch.amount! * 100) / 100));
    return await replacePayers(db, id, scaled, fallback);
  }
  return { error: null };
}

Deno.test("fake DB reproduces the bug class: a second insert of the trigger-made payer row is 23505", async () => {
  const db = new FakeDb();
  db.insertTransaction({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A });
  assertEquals(db.rowsFor(1), [[A, 100]]);
  const { error } = await db.insertPayers([row(1, A, 100)]);
  assertEquals(error?.code, "23505");
});

Deno.test("create: expense with one payer succeeds with exactly one full-amount payer row", async () => {
  const db = new FakeDb();
  const { error } = await create(db, { id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 100)]);
  assertEquals(error, null);
  assertEquals(db.rowsFor(1), [[A, 100]]);
});

Deno.test("create: expense with two payers (60/40) succeeds", async () => {
  const db = new FakeDb();
  const { error } = await create(db, { id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 60), row(1, B, 40)]);
  assertEquals(error, null);
  assertEquals(db.rowsFor(1), [[A, 60], [B, 40]]);
});

Deno.test("create: income has no payer trigger and still writes nothing extra", () => {
  const db = new FakeDb();
  const inserted = db.insertTransaction({ id: 1, amount: 50, type: "income", paid_by_participant_id: null });
  assertEquals(inserted.error, null);
  assertEquals(db.rowsFor(1), []);
});

Deno.test("edit: amount-only edit 100 -> 150 succeeds and rescales the single payer", async () => {
  const db = new FakeDb();
  db.seed({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 100)]);
  const { error } = await edit(db, 1, { amount: 150 }, null);
  assertEquals(error, null);
  assertEquals(db.txs.get(1)!.amount, 150);
  assertEquals(db.rowsFor(1), [[A, 150]]);
});

Deno.test("edit: amount-only edit with two payers rescales both and keeps the total", async () => {
  const db = new FakeDb();
  db.seed({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 60), row(1, B, 40)]);
  const { error } = await edit(db, 1, { amount: 200 }, null);
  assertEquals(error, null);
  assertEquals(db.rowsFor(1), [[A, 120], [B, 80]]);
});

Deno.test("edit: replacing payers and the amount at once succeeds", async () => {
  const db = new FakeDb();
  db.seed({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 100)]);
  const { error } = await edit(db, 1, { amount: 90, paid_by_participant_id: B }, [
    { participant_id: B, amount: 50 },
    { participant_id: A, amount: 40 },
  ]);
  assertEquals(error, null);
  assertEquals(db.rowsFor(1), [[A, 40], [B, 50]]);
});

Deno.test("edit: description-only edit performs no payer writes", async () => {
  const db = new FakeDb();
  db.seed({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 100)]);
  const writes = db.payerWrites;
  const { error } = await edit(db, 1, {}, null);
  assertEquals(error, null);
  assertEquals(db.payerWrites, writes);
  assertEquals(db.rowsFor(1), [[A, 100]]);
});

Deno.test("edit: a failed transaction update leaves the original payer rows in place", async () => {
  const db = new FakeDb();
  db.seed({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 60), row(1, B, 40)]);
  const { error } = await updateTransactionKeepingPayers(db, {
    transactionId: 1,
    touchesPayers: true,
    updateTransaction: async () => await Promise.resolve({ data: null, error: { message: "boom" } }),
  });
  assert(error);
  assertEquals(db.rowsFor(1), [[A, 60], [B, 40]]);
});

Deno.test("edit: if writing the new payer set fails, a single paid_by payer row is left", async () => {
  const db = new FakeDb();
  db.seed({ id: 1, amount: 100, type: "expense", paid_by_participant_id: A }, [row(1, A, 60), row(1, B, 40)]);
  // Rows that do not add up to the new amount make the final write fail (23514).
  const { error } = await edit(db, 1, { amount: 150 }, [{ participant_id: A, amount: 10 }]);
  assertEquals((error as DbError)?.code, "23514");
  assertEquals(db.txs.get(1)!.amount, 150);
  assertEquals(db.rowsFor(1), [[A, 150]]);
});
