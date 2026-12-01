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

/** Create path: write payer rows after the transaction row was inserted. */
export async function writeCreatedPayers(db: PayerDb, rows: PayerRow[]): Promise<{ error: DbError }> {
  return await db.insertPayers(rows);
}

/**
 * Update path: run the transaction update, keeping payer rows consistent.
 * Returns the existing payer shares (read before the update) so the caller
 * can rescale them for an amount-only edit.
 */
export async function updateTransactionKeepingPayers<T>(
  db: PayerDb,
  input: {
    transactionId: number;
    touchesPayers: boolean;
    updateTransaction: () => Promise<{ data: T | null; error: unknown }>;
  },
): Promise<{ data: T | null; error: unknown; previousPayers: PayerShare[] }> {
  let previousPayers: PayerShare[] = [];
  if (input.touchesPayers) {
    const { data } = await db.selectPayers(input.transactionId);
    previousPayers = data ?? [];
  }
  const { data, error } = await input.updateTransaction();
  return { data, error, previousPayers };
}

/** Update path: replace the transaction's payer rows with `rows`. */
export async function replacePayers(
  db: PayerDb,
  transactionId: number,
  rows: PayerRow[],
  _fallback: PayerRow | null,
): Promise<{ error: DbError }> {
  await db.deletePayers(transactionId);
  return await db.insertPayers(rows);
}
