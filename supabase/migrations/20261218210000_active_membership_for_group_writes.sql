-- Require an active group membership for group writes, and scope invitation
-- and participant reads to group membership (#755).
--
-- groups             UPDATE "Group owners can update groups": an active owner, or the creator while an active member.
-- participants       INSERT "Users can create participants for invitations": an active member of the group.
-- participants       DELETE "Users can delete unlinked participants in their groups": an unlinked row and an active member of the group.
-- participants       SELECT "Users can view participants in their groups": a membership row in that group (any status), or the caller's own participant row.
-- group_invitations  SELECT "Users can view relevant invitations": an active member of the group.
-- transactions       INSERT "Users can insert own transactions": own row, and an active member when the row has a group.
-- transactions       UPDATE "Users can update own transactions or group transactions": an active member for a group row; the owner for a row without a group.
-- transactions       DELETE "Users can delete own transactions or group transactions": an active member for a group row; the owner for a row without a group.
-- settlements        UPDATE "Users can update settlements in their groups": an active member for a group row; the creator for a row without a group.
-- settlements        DELETE "Users can delete settlements in their groups": an active member for a group row; the creator for a row without a group.
-- transaction_payers INSERT/UPDATE/DELETE "Users can create|update|delete payers for group transactions": the transaction is a group row and the caller is an active member, or it has no group and the caller owns it.
-- transaction_splits INSERT/UPDATE/DELETE "Users can create|update|delete splits for group transactions": the transaction is a group row and the caller is an active member, or it has no group and the caller owns it.
--
-- Policy names, commands and roles (default PUBLIC) are unchanged. UPDATE
-- policies state WITH CHECK equal to USING. Only policies change: no
-- functions, grants or data. Safe to re-run.

BEGIN;

-- groups ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Group owners can update groups" ON public.groups;
CREATE POLICY "Group owners can update groups"
  ON public.groups
  FOR UPDATE
  USING (
    public.is_user_active_group_owner(id, auth.uid())
    OR (created_by = auth.uid() AND public.is_user_active_group_member(id, auth.uid()))
  )
  WITH CHECK (
    public.is_user_active_group_owner(id, auth.uid())
    OR (created_by = auth.uid() AND public.is_user_active_group_member(id, auth.uid()))
  );

-- participants ---------------------------------------------------------------

DROP POLICY IF EXISTS "Users can create participants for invitations" ON public.participants;
CREATE POLICY "Users can create participants for invitations"
  ON public.participants
  FOR INSERT
  WITH CHECK (
    public.is_user_active_group_member(group_id, auth.uid())
  );

DROP POLICY IF EXISTS "Users can delete unlinked participants in their groups" ON public.participants;
CREATE POLICY "Users can delete unlinked participants in their groups"
  ON public.participants
  FOR DELETE
  USING (
    user_id IS NULL
    AND public.is_user_active_group_member(group_id, auth.uid())
  );

DROP POLICY IF EXISTS "Users can view participants in their groups" ON public.participants;
CREATE POLICY "Users can view participants in their groups"
  ON public.participants
  FOR SELECT
  USING (
    public.is_user_group_member(group_id, auth.uid())
    OR user_id = auth.uid()
  );

-- group_invitations ----------------------------------------------------------

DROP POLICY IF EXISTS "Users can view relevant invitations" ON public.group_invitations;
CREATE POLICY "Users can view relevant invitations"
  ON public.group_invitations
  FOR SELECT
  USING (
    public.is_user_active_group_member(group_id, auth.uid())
  );

-- transactions ---------------------------------------------------------------

DROP POLICY IF EXISTS "Users can insert own transactions" ON public.transactions;
CREATE POLICY "Users can insert own transactions"
  ON public.transactions
  FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND (group_id IS NULL OR public.is_user_active_group_member(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS "Users can update own transactions or group transactions" ON public.transactions;
CREATE POLICY "Users can update own transactions or group transactions"
  ON public.transactions
  FOR UPDATE
  USING (
    (group_id IS NULL AND auth.uid() = user_id)
    OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
  )
  WITH CHECK (
    (group_id IS NULL AND auth.uid() = user_id)
    OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS "Users can delete own transactions or group transactions" ON public.transactions;
CREATE POLICY "Users can delete own transactions or group transactions"
  ON public.transactions
  FOR DELETE
  USING (
    (group_id IS NULL AND auth.uid() = user_id)
    OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
  );

-- settlements ----------------------------------------------------------------

DROP POLICY IF EXISTS "Users can update settlements in their groups" ON public.settlements;
CREATE POLICY "Users can update settlements in their groups"
  ON public.settlements
  FOR UPDATE
  USING (
    (group_id IS NULL AND auth.uid() = created_by)
    OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
  )
  WITH CHECK (
    (group_id IS NULL AND auth.uid() = created_by)
    OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS "Users can delete settlements in their groups" ON public.settlements;
CREATE POLICY "Users can delete settlements in their groups"
  ON public.settlements
  FOR DELETE
  USING (
    (group_id IS NULL AND auth.uid() = created_by)
    OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
  );

-- transaction_payers ---------------------------------------------------------

DROP POLICY IF EXISTS "Users can create payers for group transactions" ON public.transaction_payers;
CREATE POLICY "Users can create payers for group transactions"
  ON public.transaction_payers
  FOR INSERT
  WITH CHECK (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  );

DROP POLICY IF EXISTS "Users can update payers for group transactions" ON public.transaction_payers;
CREATE POLICY "Users can update payers for group transactions"
  ON public.transaction_payers
  FOR UPDATE
  USING (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  )
  WITH CHECK (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  );

DROP POLICY IF EXISTS "Users can delete payers for group transactions" ON public.transaction_payers;
CREATE POLICY "Users can delete payers for group transactions"
  ON public.transaction_payers
  FOR DELETE
  USING (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  );

-- transaction_splits ---------------------------------------------------------

DROP POLICY IF EXISTS "Users can create splits for group transactions" ON public.transaction_splits;
CREATE POLICY "Users can create splits for group transactions"
  ON public.transaction_splits
  FOR INSERT
  WITH CHECK (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  );

DROP POLICY IF EXISTS "Users can update splits for group transactions" ON public.transaction_splits;
CREATE POLICY "Users can update splits for group transactions"
  ON public.transaction_splits
  FOR UPDATE
  USING (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  )
  WITH CHECK (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  );

DROP POLICY IF EXISTS "Users can delete splits for group transactions" ON public.transaction_splits;
CREATE POLICY "Users can delete splits for group transactions"
  ON public.transaction_splits
  FOR DELETE
  USING (
    transaction_id IN (
      SELECT id FROM public.transactions
      WHERE (group_id IS NULL AND user_id = auth.uid())
        OR (group_id IS NOT NULL AND public.is_user_active_group_member(group_id, auth.uid()))
    )
  );

COMMIT;
