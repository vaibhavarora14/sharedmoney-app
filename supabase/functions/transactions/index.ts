import { verifyAuth } from '../_shared/auth.ts';
import { isUniqueViolation, parseClientRequestId } from '../_shared/clientRequestId.ts';
import { canWriteGroupRecord, loadCallerMembership } from '../_shared/active-membership.ts';
import { createErrorResponse, handleError } from '../_shared/error-handler.ts';
import { log } from '../_shared/logger.ts';
import {
  reportPostHogServerError,
  type PostHogErrorOperation,
} from '../_shared/posthog-error-reporting.ts';
import { createEmptyResponse, createSuccessResponse } from '../_shared/response.ts';
import {
  loadGroupTransactionsPage,
  parseTransactionListRequest,
  transactionListHttpResponse,
} from './list-transactions.ts';
import {
  loadExpenseSnapshot,
  safelyCreateTransactionNotifications,
} from '../_shared/transaction-notifications.ts';
import { isValidUUID, validateBodySize, validateTransactionData } from '../_shared/validation.ts';
import {
  buildTransactionSplitRows,
  parseCustomSplits,
  resolveParticipantIdsForSplits,
  scaleSplitsToTotal,
  type SplitShare,
} from '../_shared/splits.ts';
import {
  buildTransactionPayerRows,
  parseCustomPayers,
} from '../_shared/payers.ts';
import { broadcastToGroup } from '../_shared/realtime-broadcast.ts';
import { scheduleBackgroundWork } from '../_shared/background.ts';
import { runGroupBudgetAlertCheck } from '../_shared/group-budget-store.ts';
import { transactionAffectsBudget } from '../_shared/groupBudget.ts';
import {
  type PayerRow,
  replacePayers,
  supabasePayerDb,
  updateTransactionKeepingPayers,
  writeCreatedPayers,
} from './payer-writes.ts';

/**
 * Transactions Edge Function
 * 
 * Handles CRUD operations for transactions:
 * - GET /transactions?group_id=xxx - Fetch transactions (optionally filtered by group)
 * - GET /transactions?group_id=xxx&sort=created_at&limit=1 - Latest transaction entered in a group
 * - POST /transactions - Create new transaction
 * - PUT /transactions - Update existing transaction
 * - DELETE /transactions?id=xxx - Delete transaction
 * 
 * Supports expense splitting with equal shares by default, or exact
 * per-person amounts when `splits` is provided.
 * 
 * @route /functions/v1/transactions
 * @requires Authentication
 */

interface Transaction {
  id: number;
  amount: number;
  description: string;
  date: string;
  type: 'income' | 'expense';
  category?: string;
  user_id?: string;
  group_id?: string;
  currency?: string;
  paid_by_participant_id?: string; // Participant who paid
  split_among_participant_ids?: string[]; // Array of participant IDs to split among
  splits?: SplitShare[]; // Optional exact amounts; omit to split equally
  payers?: SplitShare[]; // Optional paid allocations; omit for a single paid_by_participant_id
}

interface TransactionSplit {
  transaction_id: number;
  participant_id: string | null; // New: participant reference (nullable for backward compatibility)
  user_id?: string | null; // Legacy: kept for backward compatibility
  email?: string | null; // Legacy: kept for backward compatibility
  amount: number;
  full_name?: string | null;
  avatar_url?: string | null;
}

interface Participant {
  id: string;
  group_id: string;
  user_id?: string | null;
  email?: string | null;
  type: 'member' | 'invited' | 'former';
  role?: 'owner' | 'member';
  full_name?: string | null;
  avatar_url?: string | null;
}

interface TransactionWithSplits extends Omit<Transaction, 'splits' | 'payers'> {
  transaction_splits?: TransactionSplit[];
  splits?: TransactionSplit[];
  transaction_payers?: TransactionSplit[];
  payers?: TransactionSplit[];
}

const TRANSACTION_DETAIL_SELECT = `
            *,
            transaction_splits (
              id,
              participant_id,
              amount,
              created_at
            ),
            transaction_payers (
              id,
              participant_id,
              amount,
              created_at
            ),
            transaction_receipts (
              id,
              transaction_id,
              group_id,
              storage_path,
              content_type,
              byte_size,
              sort_order,
              created_at
            )
          `;

function attachPayersToResponse<T extends {
  transaction_payers?: TransactionSplit[];
  payers?: TransactionSplit[];
}>(tx: T): T {
  if (tx.transaction_payers) {
    tx.payers = tx.transaction_payers;
    delete tx.transaction_payers;
  }
  return tx;
}

function resolveWritePayers(
  transactionData: Partial<Transaction>,
  amount: number,
): { present: boolean; payers: SplitShare[]; paidBy?: string; error?: string } {
  const parsed = parseCustomPayers(transactionData.payers);
  if (parsed.present && 'error' in parsed) {
    return { present: true, payers: [], error: parsed.error };
  }
  if (parsed.present && 'splits' in parsed) {
    const built = buildTransactionPayerRows(0, amount, parsed.splits.map((p) => p.participant_id), parsed.splits);
    if (built.error) return { present: true, payers: [], error: built.error };
    return {
      present: true,
      payers: parsed.splits,
      paidBy: parsed.splits[0]?.participant_id,
    };
  }
  if (transactionData.paid_by_participant_id) {
    return {
      present: true,
      payers: [{
        participant_id: transactionData.paid_by_participant_id,
        amount,
      }],
      paidBy: transactionData.paid_by_participant_id,
    };
  }
  return { present: false, payers: [] };
}

function reportTransactionFailure(
  userId: string | undefined,
  operation: PostHogErrorOperation,
  httpStatus: number,
  errorCode?: unknown,
): void {
  reportPostHogServerError({
    function: 'transactions',
    operation,
    userId,
    httpStatus,
    errorCode,
  });
}

function reportTransactionErrorResponse(
  response: Response,
  userId: string | undefined,
  operation: PostHogErrorOperation,
  error?: unknown,
): void {
  if (response.status < 500) return;
  const errorCode = error && typeof error === 'object'
    ? (error as { code?: unknown }).code
    : undefined;
  reportTransactionFailure(userId, operation, response.status, errorCode);
}

interface TransactionCursor {
  date: string;
  id: number;
}


function attachReceipts<T extends { transaction_receipts?: unknown; receipts?: unknown }>(tx: T): T {
  const rows = Array.isArray(tx.transaction_receipts) ? tx.transaction_receipts : [];
  const receipts = [...rows].sort((a: any, b: any) =>
    (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.created_at || '').localeCompare(String(b.created_at || ''))
  );
  const next = { ...tx, receipts };
  delete (next as { transaction_receipts?: unknown }).transaction_receipts;
  return next;
}

Deno.serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return createEmptyResponse(200, req);
  }

  let authenticatedUserId: string | undefined;
  try {
    // Validate request body size
    const body = await req.text().catch(() => null);
    const bodySizeValidation = validateBodySize(body);
    if (!bodySizeValidation.valid) {
      return createErrorResponse(413, bodySizeValidation.error || 'Request body too large', 'VALIDATION_ERROR', undefined, req);
    }

    // Verify authentication
    let authResult;
    try {
      authResult = await verifyAuth(req);
    } catch (authError) {
      return handleError(authError, 'authentication', req);
    }

    const { user, supabase } = authResult;
    authenticatedUserId = user.id;
    const httpMethod = req.method;
    const url = new URL(req.url);

    // Handle GET - Fetch transactions (optionally filtered by group_id)
    if (httpMethod === 'GET') {
      const parsed = parseTransactionListRequest(url);
      if (!parsed.ok) {
        return createErrorResponse(parsed.status, parsed.message, parsed.code, undefined, req);
      }
      const loaded = await loadGroupTransactionsPage(supabase, user, parsed);
      return transactionListHttpResponse(loaded, req);
    }

    // Handle POST - Create new transaction
    if (httpMethod === 'POST') {
      const operationStartedAt = new Date().toISOString();
      let transactionData: Partial<Transaction>;
      try {
        transactionData = body ? JSON.parse(body) : {};
      } catch {
        return createErrorResponse(400, 'Invalid JSON in request body', 'VALIDATION_ERROR', undefined, req);
      }

      if (!transactionData.amount || !transactionData.description || !transactionData.date || !transactionData.type) {
        return createErrorResponse(400, 'Missing required fields: amount, description, date, type', 'VALIDATION_ERROR', undefined, req);
      }

      const validation = validateTransactionData(transactionData);
      if (!validation.valid) {
        return createErrorResponse(400, validation.error || 'Invalid transaction data', 'VALIDATION_ERROR', undefined, req);
      }

      const requestId = parseClientRequestId(
        (transactionData as { client_request_id?: unknown }).client_request_id,
      );
      if (!requestId.ok) {
        return createErrorResponse(400, requestId.error, 'VALIDATION_ERROR', undefined, req);
      }
      if (requestId.id) {
        const { data: existing, error: existingError } = await supabase
          .from('transactions')
          .select('*')
          .eq('user_id', user.id)
          .eq('client_request_id', requestId.id)
          .maybeSingle();
        if (existingError) {
          const response = handleError(existingError, 'checking transaction idempotency', req);
          reportTransactionErrorResponse(response, user.id, 'create', existingError);
          return response;
        }
        if (existing) {
          return createSuccessResponse(existing, 200, 0, req);
        }
      }

      if (transactionData.group_id) {
        const { data: membership, error: membershipError } = await supabase
          .from('group_members')
          .select('id')
          .eq('group_id', transactionData.group_id)
          .eq('user_id', user.id)
          .eq('status', 'active')
          .single();

        if (membershipError || !membership) {
          return createErrorResponse(403, 'You must be an active member of the group to add transactions', 'PERMISSION_DENIED', undefined, req);
        }
      }

      const parsedSplits = parseCustomSplits(transactionData.splits);
      if (parsedSplits.present && 'error' in parsedSplits) {
        return createErrorResponse(400, parsedSplits.error, 'VALIDATION_ERROR', undefined, req);
      }
      const customSplits = parsedSplits.present && 'splits' in parsedSplits
        ? parsedSplits.splits
        : null;
      const resolvedSplits = resolveParticipantIdsForSplits(
        transactionData.split_among_participant_ids,
        customSplits,
      );
      if (resolvedSplits.error) {
        return createErrorResponse(400, resolvedSplits.error, 'VALIDATION_ERROR', undefined, req);
      }
      const participantIds = resolvedSplits.participantIds;

      if (participantIds.length > 0) {
        const preview = buildTransactionSplitRows(
          0,
          transactionData.amount,
          participantIds,
          customSplits,
        );
        if (preview.error) {
          return createErrorResponse(400, preview.error, 'VALIDATION_ERROR', undefined, req);
        }
      }

      const writePayers = resolveWritePayers(
        transactionData,
        Number(transactionData.amount),
      );
      if (writePayers.error) {
        return createErrorResponse(400, writePayers.error, 'VALIDATION_ERROR', undefined, req);
      }
      const payerParticipantIds = writePayers.payers.map((payer) => payer.participant_id);

      if (transactionData.group_id && transactionData.type === 'expense') {
        // Validate paid_by_participant_id
        if (transactionData.paid_by_participant_id) {
          const { data: participant, error: participantError } = await supabase
            .from('participants')
            .select('id, type')
            .eq('id', transactionData.paid_by_participant_id)
            .eq('group_id', transactionData.group_id)
            .single();

          if (participantError || !participant) {
            return createErrorResponse(400, 'paid_by_participant_id must be a valid participant in the group', 'VALIDATION_ERROR', undefined, req);
          }
        }

        if (payerParticipantIds.length > 0) {
          const { data: payerPeople, error: payerPeopleError } = await supabase
            .from('participants')
            .select('id')
            .eq('group_id', transactionData.group_id)
            .in('id', payerParticipantIds);

          if (payerPeopleError) {
            return createErrorResponse(400, 'Failed to validate payers', 'VALIDATION_ERROR', undefined, req);
          }
          const foundPayerIds = new Set((payerPeople || []).map((p: { id: string }) => p.id));
          const invalidPayerIds = payerParticipantIds.filter((id) => !foundPayerIds.has(id));
          if (invalidPayerIds.length > 0) {
            return createErrorResponse(400, `Invalid payer participant_ids: ${invalidPayerIds.join(', ')}`, 'VALIDATION_ERROR', undefined, req);
          }
        }

        if (participantIds.length > 0) {
          const { data: participants, error: participantsError } = await supabase
            .from('participants')
            .select('id')
            .eq('group_id', transactionData.group_id)
            .in('id', participantIds);

          if (participantsError) {
            return createErrorResponse(400, 'Failed to validate participants', 'VALIDATION_ERROR', undefined, req);
          }

          const foundParticipantIds = new Set((participants || []).map((p: { id: string }) => p.id));
          const invalidParticipantIds = participantIds.filter(id => !foundParticipantIds.has(id));
          
          if (invalidParticipantIds.length > 0) {
            return createErrorResponse(400, `Invalid participant_ids: ${invalidParticipantIds.join(', ')}`, 'VALIDATION_ERROR', undefined, req);
          }
        }
      }

      const { data: transaction, error } = await supabase
        .from('transactions')
        .insert({
          user_id: user.id,
          amount: transactionData.amount,
          description: transactionData.description,
          date: transactionData.date,
          type: transactionData.type,
          category: transactionData.category || null,
          group_id: transactionData.group_id || null,
          currency: transactionData.currency,
          paid_by_participant_id: writePayers.paidBy || transactionData.paid_by_participant_id || null,
          ...(requestId.id ? { client_request_id: requestId.id } : {}),
        })
        .select()
        .single();

      if (error && requestId.id && isUniqueViolation(error)) {
        const { data: existing } = await supabase
          .from('transactions')
          .select('*')
          .eq('user_id', user.id)
          .eq('client_request_id', requestId.id)
          .maybeSingle();
        if (existing) {
          return createSuccessResponse(existing, 200, 0, req);
        }
      }

      if (error) {
        const response = handleError(error, 'creating transaction', req);
        reportTransactionErrorResponse(response, user.id, 'create', error);
        return response;
      }

      if (transaction && participantIds.length > 0) {
        const builtSplits = buildTransactionSplitRows(
          transaction.id,
          transaction.amount,
          participantIds,
          customSplits,
        );
        if (builtSplits.error) {
          const { error: rollbackError } = await supabase
            .from('transactions')
            .delete()
            .eq('id', transaction.id);

          if (rollbackError) {
            log.error('Failed to rollback transaction after split validation failure', 'transaction-creation', {
              transactionId: transaction.id,
              error: rollbackError.message,
              code: rollbackError.code,
            });
          }

          return createErrorResponse(400, builtSplits.error, 'VALIDATION_ERROR', undefined, req);
        }

        const { error: splitsError } = await supabase
          .from('transaction_splits')
          .insert(builtSplits.splits);

        if (splitsError) {
          log.error('Failed to create transaction_splits, rolling back transaction', 'transaction-creation', {
            transactionId: transaction.id,
            error: splitsError.message,
            code: splitsError.code,
          });

          const { error: rollbackError } = await supabase
            .from('transactions')
            .delete()
            .eq('id', transaction.id);

          if (rollbackError) {
            log.error('Failed to rollback transaction after split insert failure', 'transaction-creation', {
              transactionId: transaction.id,
              error: rollbackError.message,
              code: rollbackError.code,
            });
          }

          reportTransactionFailure(user.id, 'create', 500, 'TRANSACTION_SPLIT_ERROR');
          return createErrorResponse(500, 'Failed to create transaction splits', 'TRANSACTION_SPLIT_ERROR', undefined, req);
        }
      }

      if (transaction && writePayers.present && writePayers.payers.length > 0) {
        const builtPayers = buildTransactionPayerRows(
          transaction.id,
          transaction.amount,
          writePayers.payers.map((payer) => payer.participant_id),
          writePayers.payers,
        );
        if (builtPayers.error) {
          const { error: rollbackError } = await supabase
            .from('transactions')
            .delete()
            .eq('id', transaction.id);
          if (rollbackError) {
            log.error('Failed to rollback transaction after payer validation failure', 'transaction-creation', {
              transactionId: transaction.id,
              error: rollbackError.message,
              code: rollbackError.code,
            });
          }
          return createErrorResponse(400, builtPayers.error, 'VALIDATION_ERROR', undefined, req);
        }

        const { error: payersError } = await writeCreatedPayers(
          supabasePayerDb(supabase),
          builtPayers.payers,
        );

        if (payersError) {
          log.error('Failed to create transaction_payers, rolling back transaction', 'transaction-creation', {
            transactionId: transaction.id,
            error: payersError.message,
            code: payersError.code,
          });
          const { error: rollbackError } = await supabase
            .from('transactions')
            .delete()
            .eq('id', transaction.id);
          if (rollbackError) {
            log.error('Failed to rollback transaction after payer insert failure', 'transaction-creation', {
              transactionId: transaction.id,
              error: rollbackError.message,
              code: rollbackError.code,
            });
          }
          reportTransactionFailure(user.id, 'create', 500, 'TRANSACTION_PAYER_ERROR');
          return createErrorResponse(500, 'Failed to create transaction payers', 'TRANSACTION_PAYER_ERROR', undefined, req);
        }
      }

      let responseTransaction = transaction;
      try {
        const { data: transactionWithSplits, error: fetchError } = await supabase
          .from('transactions')
          .select(TRANSACTION_DETAIL_SELECT)
          .eq('id', transaction.id)
          .single();

        if (!fetchError && transactionWithSplits) {
          responseTransaction = attachPayersToResponse(transactionWithSplits);
          if (responseTransaction.transaction_splits) {
            responseTransaction.splits = responseTransaction.transaction_splits;
            delete responseTransaction.transaction_splits;
          }
        }
      } catch (e) {
        log.warn('Could not fetch transaction with splits, using basic transaction', 'transaction-creation', {
          transactionId: transaction.id,
          error: e instanceof Error ? e.message : String(e),
        });
      }

      if (responseTransaction && responseTransaction.split_among) {
        if (Array.isArray(responseTransaction.split_among)) {
          responseTransaction.split_among = [...new Set(responseTransaction.split_among)];
        } else {
          responseTransaction.split_among = [];
        }
      }

      const notificationSnapshot = await loadExpenseSnapshot(supabase, transaction.id);
      await safelyCreateTransactionNotifications({
        actorUserId: user.id,
        action: 'created',
        before: null,
        after: notificationSnapshot,
        operationStartedAt,
      });

      if (transaction?.group_id) {
        broadcastToGroup(transaction.group_id, 'DATA_MUTATED', {
          entity: 'transactions',
          action: 'create',
          transactionId: transaction.id,
        }).catch(() => {});
        if (transactionAffectsBudget(transaction.type)) {
          scheduleBackgroundWork(
            runGroupBudgetAlertCheck({ groupId: transaction.group_id, actorUserId: user.id }),
            'group-budget',
          );
        }
      }

      return createSuccessResponse(attachReceipts(responseTransaction), 201, 0, req);
    }

    // Handle PUT - Update existing transaction
    if (httpMethod === 'PUT') {
      const operationStartedAt = new Date().toISOString();
      let transactionData: Partial<Transaction>;
      try {
        transactionData = body ? JSON.parse(body) : {};
      } catch {
        return createErrorResponse(400, 'Invalid JSON in request body', 'VALIDATION_ERROR', undefined, req);
      }

      if (!transactionData.id) {
        return createErrorResponse(400, 'Missing transaction id', 'VALIDATION_ERROR', undefined, req);
      }

      const notificationBefore = await loadExpenseSnapshot(supabase, transactionData.id);

      const validation = validateTransactionData(transactionData);
      if (!validation.valid) {
        return createErrorResponse(400, validation.error || 'Invalid transaction data', 'VALIDATION_ERROR', undefined, req);
      }

      const { data: existingTransaction, error: fetchError } = await supabase
        .from('transactions')
        .select('group_id, type, user_id, paid_by_participant_id, amount')
        .eq('id', transactionData.id)
        .single();

      if (fetchError || !existingTransaction) {
        return createErrorResponse(404, 'Transaction not found', 'NOT_FOUND', undefined, req);
      }

      // Group transactions: active membership of the group. Personal
      // transactions (no group): the owner.
      const canUpdate = canWriteGroupRecord({
        groupId: existingTransaction.group_id,
        ownerId: existingTransaction.user_id,
        currentUserId: user.id,
        membership: existingTransaction.group_id
          ? await loadCallerMembership(supabase, existingTransaction.group_id, user.id)
          : null,
      });

      if (!canUpdate) {
        return createErrorResponse(403, 'You can only update transactions you own or transactions in groups you belong to', 'PERMISSION_DENIED', undefined, req);
      }

      const groupId = transactionData.group_id !== undefined 
        ? transactionData.group_id 
        : existingTransaction.group_id;
      const transactionType = transactionData.type !== undefined 
        ? transactionData.type 
        : existingTransaction.type;

      const parsedSplits = parseCustomSplits(transactionData.splits);
      if (parsedSplits.present && 'error' in parsedSplits) {
        return createErrorResponse(400, parsedSplits.error, 'VALIDATION_ERROR', undefined, req);
      }
      const customSplits = parsedSplits.present && 'splits' in parsedSplits
        ? parsedSplits.splits
        : null;
      const replacingSplits = parsedSplits.present
        || transactionData.split_among_participant_ids !== undefined;
      const nextAmount = Number(
        transactionData.amount !== undefined
          ? transactionData.amount
          : existingTransaction.amount,
      );
      const writePayers = resolveWritePayers(
        transactionData,
        Number.isFinite(nextAmount) ? nextAmount : Number(existingTransaction.amount),
      );
      if (writePayers.error) {
        return createErrorResponse(400, writePayers.error, 'VALIDATION_ERROR', undefined, req);
      }
      const replacingPayers = writePayers.present;
      let nextSplitParticipantIds: string[] | null = null;
      if (replacingSplits) {
        const resolvedSplits = resolveParticipantIdsForSplits(
          transactionData.split_among_participant_ids,
          customSplits,
        );
        if (resolvedSplits.error) {
          return createErrorResponse(400, resolvedSplits.error, 'VALIDATION_ERROR', undefined, req);
        }
        nextSplitParticipantIds = resolvedSplits.participantIds;
        const nextAmount = Number(
          transactionData.amount !== undefined
            ? transactionData.amount
            : existingTransaction.amount,
        );
        if (nextSplitParticipantIds.length > 0 && Number.isFinite(nextAmount)) {
          const preview = buildTransactionSplitRows(
            0,
            nextAmount,
            nextSplitParticipantIds,
            customSplits,
          );
          if (preview.error) {
            return createErrorResponse(400, preview.error, 'VALIDATION_ERROR', undefined, req);
          }
        }
      }

      // Validate participant_ids for expense transactions
      if (groupId && transactionType === 'expense') {
        if (transactionData.paid_by_participant_id !== undefined && transactionData.paid_by_participant_id) {
          const { data: participant, error: participantError } = await supabase
            .from('participants')
            .select('id')
            .eq('id', transactionData.paid_by_participant_id)
            .eq('group_id', groupId)
            .single();

          if (participantError || !participant) {
            return createErrorResponse(400, 'paid_by_participant_id must be a valid participant in the group', 'VALIDATION_ERROR', undefined, req);
          }
        }

        const idsToValidate = nextSplitParticipantIds
          ?? (transactionData.split_among_participant_ids !== undefined && Array.isArray(transactionData.split_among_participant_ids)
            ? [...new Set(transactionData.split_among_participant_ids)]
            : []);
        if (idsToValidate.length > 0) {
          const { data: participants, error: participantsError } = await supabase
            .from('participants')
            .select('id')
            .eq('group_id', groupId)
            .in('id', idsToValidate);

          if (participantsError) {
            return createErrorResponse(400, 'Failed to validate participants', 'VALIDATION_ERROR', undefined, req);
          }

          const foundParticipantIds = new Set((participants || []).map((p: { id: string }) => p.id));
          const invalidParticipantIds = idsToValidate.filter(id => !foundParticipantIds.has(id));
          
          if (invalidParticipantIds.length > 0) {
            return createErrorResponse(400, `Invalid participant_ids: ${invalidParticipantIds.join(', ')}`, 'VALIDATION_ERROR', undefined, req);
          }
        }

        if (replacingPayers && writePayers.payers.length > 0) {
          const payerIds = writePayers.payers.map((payer) => payer.participant_id);
          const { data: payerPeople, error: payerPeopleError } = await supabase
            .from('participants')
            .select('id')
            .eq('group_id', groupId)
            .in('id', payerIds);
          if (payerPeopleError) {
            return createErrorResponse(400, 'Failed to validate payers', 'VALIDATION_ERROR', undefined, req);
          }
          const foundPayerIds = new Set((payerPeople || []).map((p: { id: string }) => p.id));
          const invalidPayerIds = payerIds.filter((id) => !foundPayerIds.has(id));
          if (invalidPayerIds.length > 0) {
            return createErrorResponse(400, `Invalid payer participant_ids: ${invalidPayerIds.join(', ')}`, 'VALIDATION_ERROR', undefined, req);
          }
        }
      }

      const updateData: Partial<Transaction> = {};
      if (transactionData.amount !== undefined) updateData.amount = transactionData.amount;
      if (transactionData.description !== undefined) updateData.description = transactionData.description;
      if (transactionData.date !== undefined) updateData.date = transactionData.date;
      if (transactionData.type !== undefined) updateData.type = transactionData.type;
      if (transactionData.category !== undefined) updateData.category = transactionData.category || undefined;
      if (transactionData.currency !== undefined) updateData.currency = transactionData.currency;
      if (writePayers.paidBy) {
        updateData.paid_by_participant_id = writePayers.paidBy;
      } else if (transactionData.paid_by_participant_id !== undefined) {
        updateData.paid_by_participant_id = transactionData.paid_by_participant_id || undefined;
      }

      const payerDb = supabasePayerDb(supabase);
      const { data: transaction, error, previousPayers } = await updateTransactionKeepingPayers<Transaction>(payerDb, {
        transactionId: transactionData.id,
        touchesPayers: (replacingPayers && writePayers.payers.length > 0) || transactionData.amount !== undefined,
        updateTransaction: async () =>
          await supabase
            .from('transactions')
            .update(updateData)
            .eq('id', transactionData.id)
            .select()
            .single(),
      });

      if (error) {
        const response = handleError(error, 'updating transaction', req);
        reportTransactionErrorResponse(response, user.id, 'edit', error);
        return response;
      }

      if (!transaction) {
        return createErrorResponse(404, 'Transaction not found', 'NOT_FOUND', undefined, req);
      }

      if (nextSplitParticipantIds !== null) {
        await supabase
          .from('transaction_splits')
          .delete()
          .eq('transaction_id', transactionData.id);

        if (nextSplitParticipantIds.length > 0) {
          const builtSplits = buildTransactionSplitRows(
            transaction.id,
            transaction.amount,
            nextSplitParticipantIds,
            customSplits,
          );
          if (builtSplits.error) {
            return createErrorResponse(400, builtSplits.error, 'VALIDATION_ERROR', undefined, req);
          }

          const { error: splitsError } = await supabase
            .from('transaction_splits')
            .insert(builtSplits.splits);

          if (splitsError) {
            log.error('Failed to update transaction_splits', 'transaction-update', {
              transactionId: transaction.id,
              error: splitsError.message,
              code: splitsError.code,
            });
            reportTransactionFailure(user.id, 'edit', 500, 'TRANSACTION_SPLIT_ERROR');
            return createErrorResponse(500, 'Failed to update transaction splits', 'TRANSACTION_SPLIT_ERROR', undefined, req);
          }
        }
      } else if (transactionData.amount !== undefined) {
        // Preserve existing share ratios when only the total changes.
        const { data: existingSplits, error: splitsFetchError } = await supabase
          .from('transaction_splits')
          .select('participant_id, amount')
          .eq('transaction_id', transactionData.id);

        if (!splitsFetchError && existingSplits && existingSplits.length > 0) {
          const scaled = scaleSplitsToTotal(
            existingSplits
              .filter((s: { participant_id: string | null; amount: number }) => !!s.participant_id)
              .map((s: { participant_id: string; amount: number }) => ({
                participant_id: s.participant_id,
                amount: Number(s.amount),
              })),
            transactionData.amount,
          );
          const builtSplits = buildTransactionSplitRows(
            transaction.id,
            transactionData.amount,
            scaled.map((split) => split.participant_id),
            scaled,
          );
          if (builtSplits.error) {
            return createErrorResponse(400, builtSplits.error, 'VALIDATION_ERROR', undefined, req);
          }

          await supabase
            .from('transaction_splits')
            .delete()
            .eq('transaction_id', transactionData.id);

          const { error: insertError } = await supabase
            .from('transaction_splits')
            .insert(builtSplits.splits);

          if (insertError) {
            log.error('Failed to insert recalculated splits', 'transaction-update', {
              transactionId: transaction.id,
              error: insertError.message,
              code: insertError.code,
            });
            reportTransactionFailure(user.id, 'edit', 500, 'TRANSACTION_SPLIT_ERROR');
            return createErrorResponse(500, 'Failed to update transaction splits', 'TRANSACTION_SPLIT_ERROR', undefined, req);
          }
        }
      }

      const fallbackPayer: PayerRow | null = transaction.paid_by_participant_id && transaction.type === 'expense'
        ? {
          transaction_id: transaction.id,
          participant_id: transaction.paid_by_participant_id,
          amount: Number(transaction.amount),
        }
        : null;

      if (replacingPayers && writePayers.payers.length > 0) {
        const builtPayers = buildTransactionPayerRows(
          transaction.id,
          transaction.amount,
          writePayers.payers.map((payer) => payer.participant_id),
          writePayers.payers,
        );
        if (builtPayers.error) {
          return createErrorResponse(400, builtPayers.error, 'VALIDATION_ERROR', undefined, req);
        }
        const { error: payersError } = await replacePayers(
          payerDb,
          transaction.id,
          builtPayers.payers,
          fallbackPayer,
        );
        if (payersError) {
          log.error('Failed to update transaction_payers', 'transaction-update', {
            transactionId: transaction.id,
            error: payersError.message,
            code: payersError.code,
          });
          reportTransactionFailure(user.id, 'edit', 500, 'TRANSACTION_PAYER_ERROR');
          return createErrorResponse(500, 'Failed to update transaction payers', 'TRANSACTION_PAYER_ERROR', undefined, req);
        }
      } else if (transactionData.amount !== undefined) {
        const existingPayers = previousPayers;

        if (existingPayers.length > 0) {
          const scaled = scaleSplitsToTotal(
            existingPayers
              .filter((s: { participant_id: string | null; amount: number }) => !!s.participant_id)
              .map((s: { participant_id: string; amount: number }) => ({
                participant_id: s.participant_id,
                amount: Number(s.amount),
              })),
            transactionData.amount,
          );
          const builtPayers = buildTransactionPayerRows(
            transaction.id,
            transactionData.amount,
            scaled.map((payer) => payer.participant_id),
            scaled,
          );
          if (builtPayers.error) {
            return createErrorResponse(400, builtPayers.error, 'VALIDATION_ERROR', undefined, req);
          }
          const { error: insertPayersError } = await replacePayers(
            payerDb,
            transaction.id,
            builtPayers.payers,
            fallbackPayer,
          );
          if (insertPayersError) {
            log.error('Failed to insert recalculated payers', 'transaction-update', {
              transactionId: transaction.id,
              error: insertPayersError.message,
              code: insertPayersError.code,
            });
            reportTransactionFailure(user.id, 'edit', 500, 'TRANSACTION_PAYER_ERROR');
            return createErrorResponse(500, 'Failed to update transaction payers', 'TRANSACTION_PAYER_ERROR', undefined, req);
          }
        }
      }

      const { data: transactionWithSplits } = await supabase
        .from('transactions')
        .select(TRANSACTION_DETAIL_SELECT)
        .eq('id', transaction.id)
        .single();

      const responseTransaction = attachPayersToResponse(transactionWithSplits || transaction);
      if (responseTransaction.transaction_splits) {
        responseTransaction.splits = responseTransaction.transaction_splits;
        delete responseTransaction.transaction_splits;
      }

      // Populate split_among_participant_ids from splits for backward compatibility in response
      if (responseTransaction.splits && Array.isArray(responseTransaction.splits)) {
        responseTransaction.split_among_participant_ids = responseTransaction.splits
          .map((s: TransactionSplit) => s.participant_id)
          .filter((id: string | null): id is string => !!id);
      }

      const notificationAfter = await loadExpenseSnapshot(supabase, transaction.id);
      await safelyCreateTransactionNotifications({
        actorUserId: user.id,
        action: 'updated',
        before: notificationBefore,
        after: notificationAfter,
        operationStartedAt,
      });

      if (existingTransaction.group_id) {
        broadcastToGroup(existingTransaction.group_id, 'DATA_MUTATED', {
          entity: 'transactions',
          action: 'update',
          transactionId: transaction.id,
        }).catch(() => {});
        // An edit can raise the amount or move the date into this month.
        // Settlements never count, so their edits skip the check.
        if (transactionAffectsBudget(transaction.type ?? existingTransaction.type)) {
          scheduleBackgroundWork(
            runGroupBudgetAlertCheck({ groupId: existingTransaction.group_id, actorUserId: user.id }),
            'group-budget',
          );
        }
      }

      return createSuccessResponse(attachReceipts(responseTransaction), 200, 0, req);
    }

    // Handle DELETE - Delete transaction
    if (httpMethod === 'DELETE') {
      const operationStartedAt = new Date().toISOString();
      const transactionId = url.searchParams.get('id');
      
      if (!transactionId) {
        return createErrorResponse(400, 'Missing transaction id in query parameters', 'VALIDATION_ERROR', undefined, req);
      }

      const id = parseInt(transactionId, 10);
      if (isNaN(id) || id <= 0) {
        return createErrorResponse(400, 'Invalid transaction id', 'VALIDATION_ERROR', undefined, req);
      }

      const { data: transaction, error: fetchError } = await supabase
        .from('transactions')
        .select('id, user_id, group_id')
        .eq('id', id)
        .single();

      if (fetchError || !transaction) {
        return createErrorResponse(404, 'Transaction not found', 'NOT_FOUND', undefined, req);
      }

      // Group transactions: active membership of the group. Personal
      // transactions (no group): the owner.
      const canDelete = canWriteGroupRecord({
        groupId: transaction.group_id,
        ownerId: transaction.user_id,
        currentUserId: user.id,
        membership: transaction.group_id
          ? await loadCallerMembership(supabase, transaction.group_id, user.id)
          : null,
      });

      if (!canDelete) {
        return createErrorResponse(403, 'Forbidden: You can only delete transactions you own or transactions in groups you belong to', 'PERMISSION_DENIED', undefined, req);
      }

      const notificationBefore = await loadExpenseSnapshot(supabase, id);

      const { data: deletedData, error: deleteError } = await supabase
        .from('transactions')
        .delete()
        .eq('id', id)
        .select();

      if (deleteError) {
        const response = handleError(deleteError, 'deleting transaction', req);
        reportTransactionErrorResponse(response, user.id, 'delete', deleteError);
        return response;
      }

      if (!deletedData || deletedData.length === 0) {
        return createErrorResponse(403, 'Transaction could not be deleted. You may not have permission.', 'PERMISSION_DENIED', undefined, req);
      }

      await safelyCreateTransactionNotifications({
        actorUserId: user.id,
        action: 'deleted',
        before: notificationBefore,
        after: null,
        operationStartedAt,
      });

      if (transaction?.group_id) {
        // Id-only delete signal: no full row payload on the wire.
        broadcastToGroup(transaction.group_id, 'TRANSACTION_PUSHED', {
          action: 'delete',
          transactionId: Number(id),
        }).catch(() => {});
      }

      return createSuccessResponse({ success: true, message: 'Transaction deleted successfully' }, 200, 0, req);
    }

    return createErrorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED', undefined, req);
  } catch (error: unknown) {
    const response = handleError(error, 'transactions handler', req);
    const operation: PostHogErrorOperation | undefined = req.method === 'POST'
      ? 'create'
      : req.method === 'PUT'
        ? 'edit'
        : req.method === 'DELETE'
          ? 'delete'
          : undefined;
    if (operation) {
      reportTransactionErrorResponse(response, authenticatedUserId, operation, error);
    }
    return response;
  }
});
