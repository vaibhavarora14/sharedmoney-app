-- Group budgets: one spending limit per group, either for the group's whole
-- life (total, e.g. a trip) or per UTC calendar month (monthly, e.g. a flat).
-- Any active member can set, change or clear it. Expense rows are never read
-- or written here; spending is summed by the edge functions.

ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS budget_amount NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS budget_currency TEXT,
  ADD COLUMN IF NOT EXISTS budget_period TEXT,
  ADD COLUMN IF NOT EXISTS budget_updated_at TIMESTAMPTZ;

-- All or nothing: a budget has an amount, currency, period and save time,
-- or none of them. Added only when missing, so the migration stays additive.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'groups_budget_complete'
      AND conrelid = 'public.groups'::regclass
  ) THEN
    ALTER TABLE public.groups
      ADD CONSTRAINT groups_budget_complete CHECK (
        (
          budget_amount IS NULL
          AND budget_currency IS NULL
          AND budget_period IS NULL
          AND budget_updated_at IS NULL
        )
        OR (
          budget_amount IS NOT NULL
          AND budget_amount > 0
          AND budget_amount <= 1000000000
          AND budget_currency IS NOT NULL
          AND budget_currency ~ '^[A-Z]{3}$'
          AND budget_period IS NOT NULL
          AND budget_period IN ('total', 'monthly')
          AND budget_updated_at IS NOT NULL
        )
      );
  END IF;
END;
$$;

COMMENT ON COLUMN public.groups.budget_amount IS
  'Group spending limit in budget_currency. NULL when the group has no budget.';
COMMENT ON COLUMN public.groups.budget_period IS
  'total: counts every expense. monthly: counts expenses dated in the current UTC month.';

-- One row per alert sent: threshold 80 or 100, once per budget period
-- (period_key is total or YYYY-MM). The primary key makes sending idempotent
-- when two expenses are saved at once. Changing the budget clears the rows,
-- then marks the thresholds that spending already reached as sent.
CREATE TABLE IF NOT EXISTS public.group_budget_alerts (
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL CHECK (period_key = 'total' OR period_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  threshold SMALLINT NOT NULL CHECK (threshold IN (80, 100)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, period_key, threshold)
);

-- Written and read by edge functions with the service role only.
ALTER TABLE public.group_budget_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.group_budget_alerts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.group_budget_alerts TO service_role;

-- Sets, changes or clears a group's budget. Any active member (D2).
-- p_reached_thresholds: thresholds the current spending already reaches
-- under the new budget, computed by the edge function. They are recorded as
-- sent for the current period so they do not alert again. Saving the same
-- budget again (or clearing an absent one) writes nothing.
-- The current month is the UTC month (owner decision D3).
CREATE OR REPLACE FUNCTION public.update_group_budget(
  p_group_id UUID,
  p_amount NUMERIC,
  p_currency TEXT,
  p_period TEXT,
  p_reached_thresholds SMALLINT[] DEFAULT '{}'::SMALLINT[]
)
RETURNS public.groups
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_group public.groups;
  updated_group public.groups;
  normalized_currency TEXT;
  current_period_key TEXT;
  reached SMALLINT[] := coalesce(p_reached_thresholds, '{}'::SMALLINT[]);
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.group_members
    WHERE group_id = p_group_id
      AND user_id = auth.uid()
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Not an active group member';
  END IF;

  SELECT * INTO current_group FROM public.groups WHERE id = p_group_id FOR UPDATE;
  IF current_group.id IS NULL THEN
    RAISE EXCEPTION 'Group not found';
  END IF;

  IF current_group.kind IN ('direct', 'oneoff') THEN
    RAISE EXCEPTION 'budgets are not available for this group';
  END IF;

  IF NOT reached <@ ARRAY[80, 100]::SMALLINT[] THEN
    RAISE EXCEPTION 'budget thresholds must be 80 or 100';
  END IF;

  IF p_amount IS NULL THEN
    -- Already removed (for example by another member): nothing to do.
    IF current_group.budget_amount IS NULL THEN
      RETURN current_group;
    END IF;

    UPDATE public.groups
    SET
      budget_amount = NULL,
      budget_currency = NULL,
      budget_period = NULL,
      budget_updated_at = NULL,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = p_group_id
    RETURNING * INTO updated_group;

    -- Removing the budget clears both alerts.
    DELETE FROM public.group_budget_alerts WHERE group_id = p_group_id;
    RETURN updated_group;
  END IF;

  IF p_amount <= 0 OR p_amount > 1000000000 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'budget amount must be more than 0 with at most 2 decimal places';
  END IF;

  normalized_currency := upper(btrim(coalesce(p_currency, '')));
  IF normalized_currency !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'budget currency must be a 3-letter currency code';
  END IF;

  IF p_period IS DISTINCT FROM 'total' AND p_period IS DISTINCT FROM 'monthly' THEN
    RAISE EXCEPTION 'budget period must be total or monthly';
  END IF;

  -- Same budget saved again: write nothing, re-arm nothing.
  IF current_group.budget_amount = p_amount
    AND current_group.budget_currency = normalized_currency
    AND current_group.budget_period = p_period THEN
    RETURN current_group;
  END IF;

  UPDATE public.groups
  SET
    budget_amount = p_amount,
    budget_currency = normalized_currency,
    budget_period = p_period,
    budget_updated_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP
  WHERE id = p_group_id
  RETURNING * INTO updated_group;

  -- A changed budget re-arms both alerts, except thresholds that spending
  -- already reached: those count as sent for the current period.
  DELETE FROM public.group_budget_alerts WHERE group_id = p_group_id;
  IF cardinality(reached) > 0 THEN
    current_period_key := CASE
      WHEN p_period = 'monthly' THEN to_char(timezone('UTC', CURRENT_TIMESTAMP), 'YYYY-MM')
      ELSE 'total'
    END;
    INSERT INTO public.group_budget_alerts (group_id, period_key, threshold)
    SELECT p_group_id, current_period_key, t
    FROM unnest(reached) AS t
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN updated_group;
END;
$$;

REVOKE ALL ON FUNCTION public.update_group_budget(UUID, NUMERIC, TEXT, TEXT, SMALLINT[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_group_budget(UUID, NUMERIC, TEXT, TEXT, SMALLINT[])
  TO authenticated, service_role;
