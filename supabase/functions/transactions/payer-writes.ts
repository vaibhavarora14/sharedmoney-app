/**
 * Payer-row writes for the transactions function.
 *
 * Each call below is one PostgREST request, so it commits on its own. The
 * deferred constraint triggers from 20261128180000_transaction_payers.sql run
 * at the end of each of those requests:
 * - ensure_transaction_payer_row (transactions insert / update of amount,
 *   paid_by_participant_id, type): adds (tx, paid_by, amount) when an expense
 *   has a payer but no payer rows.
 * - transaction_amount_matches_payers (transactions update of amount): payer
 *   rows, if any, must add up to the new amount.
 * - transaction_payers_sum_matches_total (payer insert/update/delete): payer
 *   rows, if any, must add up to the transaction amount.
 */

export interface PayerRow {
  transaction_id: number;
  participant_id: string;
  amount: number;
}

export type PayerShare = { participant_id: string; amount: number };
export type DbError = { message: string; code?: string } | null;

/** The payer-table operations the transactions function needs. */
export interface PayerDb {
  selectPayers(transactionId: number): Promise<{ data: PayerShare[] | null; error: DbError }>;
  deletePayers(transactionId: number): Promise<{ error: DbError }>;
  insertPayers(rows: PayerRow[]): Promise<{ error: DbError }>;
  upsertPayers(rows: PayerRow[]): Promise<{ error: DbError }>;
}

// deno-lint-ignore no-explicit-any
export function supabasePayerDb(supabase: any): PayerDb {
  return {
    async selectPayers(transactionId) {
      const { data, error } = await supabase
        .from('transaction_payers')
        .select('participant_id, amount')
        .eq('transaction_id', transactionId);
      return {
        data: data
          ? (data as { participant_id: string | null; amount: number }[])
            .filter((row) => !!row.participant_id)
            .map((row) => ({ participant_id: row.participant_id as string, amount: Number(row.amount) }))
          : null,
        error,
      };
    },
    async deletePayers(transactionId) {
      const { error } = await supabase.from('transaction_payers').delete().eq('transaction_id', transactionId);
      return { error };
    },
    async insertPayers(rows) {
      const { error } = await supabase.from('transaction_payers').insert(rows);
      return { error };
    },
    async upsertPayers(rows) {
      const { error } = await supabase
        .from('transaction_payers')
        .upsert(rows, { onConflict: 'transaction_id,participant_id' });
      return { error };
    },
  };
}

/**
 * Create path: write payer rows after the transaction row was inserted.
 *
 * ensure_transaction_payer_row has already added (paid_by, amount) when the
 * insert committed, so a plain insert hits the unique key (23505). An upsert
 * on (transaction_id, participant_id) overwrites that row instead; paid_by is
 * always one of the payers, so the final set adds up to the amount.
 */
export async function writeCreatedPayers(db: PayerDb, rows: PayerRow[]): Promise<{ error: DbError }> {
  return await db.upsertPayers(rows);
}

/**
 * Update path: run the transaction update without tripping
 * transaction_amount_matches_payers.
 *
 * When the edit can touch the amount or the payers, the existing payer rows
 * are read, then deleted (a payer total of 0 is allowed) before the update
 * commits. ensure_transaction_payer_row may then add (paid_by, new amount);
 * the caller replaces that with the final set via replacePayers(). If the
 * update fails, the original rows are put back.
 *
 * Returns the payer shares read before the update so the caller can rescale
 * them for an amount-only edit.
 */
export async function updateTransactionKeepingPayers<T>(
  db: PayerDb,
  input: {
    transactionId: number;
    touchesPayers: boolean;
    updateTransaction: () => Promise<{ data: T | null; error: unknown }>;
  },
): Promise<{ data: T | null; error: unknown; previousPayers: PayerShare[] }> {
  if (!input.touchesPayers) {
    const { data, error } = await input.updateTransaction();
    return { data, error, previousPayers: [] };
  }

  const { data: existing, error: selectError } = await db.selectPayers(input.transactionId);
  if (selectError) return { data: null, error: selectError, previousPayers: [] };
  const previousPayers = existing ?? [];

  if (previousPayers.length > 0) {
    const { error: clearError } = await db.deletePayers(input.transactionId);
    if (clearError) return { data: null, error: clearError, previousPayers };
  }

  const { data, error } = await input.updateTransaction();
  if ((error || !data) && previousPayers.length > 0) {
    // The amount did not change, so the old rows still add up.
    await db.deletePayers(input.transactionId);
    await db.insertPayers(previousPayers.map((p) => ({ transaction_id: input.transactionId, ...p })));
  }
  return { data, error, previousPayers };
}

/**
 * Update path: replace the transaction's payer rows with `rows` (which add up
 * to the new amount). If that write fails, fall back to a single
 * (paid_by, amount) row so the expense never stays without payers.
 */
export async function replacePayers(
  db: PayerDb,
  transactionId: number,
  rows: PayerRow[],
  fallback: PayerRow | null,
): Promise<{ error: DbError }> {
  const { error: deleteError } = await db.deletePayers(transactionId);
  const { error } = deleteError ? { error: deleteError } : await db.insertPayers(rows);
  if (error && fallback) {
    await db.deletePayers(transactionId);
    await db.insertPayers([fallback]);
  }
  return { error };
}
