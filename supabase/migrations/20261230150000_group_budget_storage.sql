-- Group history, exports and legacy group writes never carry a budget.
-- Neither a switch nor a cohort assignment is created by this migration.
create schema budget_private;
revoke all on schema budget_private from public, anon, authenticated;
create table budget_private.access (
  account uuid primary key references auth.users on delete cascade,
  granted_at timestamptz not null default clock_timestamp(),
  grant_id uuid not null unique default gen_random_uuid()
);
create table budget_private.membership (
  member uuid primary key references public.group_members on delete cascade,
  epoch uuid not null unique default gen_random_uuid(),
  started_at timestamptz not null default clock_timestamp()
);
-- The global switch's timestamp is not a generation counter. Give each
-- activation its own identity without changing the flag or its audience.
create table budget_private.activation (
  singleton boolean primary key default true check(singleton),
  cycle uuid not null unique default gen_random_uuid(),
  started_at timestamptz not null default clock_timestamp()
);
create function budget_private.switch_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.enabled=new.enabled and old.key=new.key then return null; end if;
  if tg_op<>'INSERT' and old.key='group_budgets' then
    delete from budget_private.activation;
  end if;
  if tg_op<>'DELETE' and new.key='group_budgets' and new.enabled then
    insert into budget_private.activation(singleton) values(true);
  end if;
  return null;
end $$;
create trigger budget_switch_changed after insert or update of key,enabled or delete
on public.app_feature_flags for each row execute function budget_private.switch_changed();
insert into budget_private.activation(singleton)
  select true where public.is_app_feature_enabled('group_budgets');

-- Opaque client handles are distinct from membership and session identifiers.
create table budget_private.contexts (
  handle uuid primary key default gen_random_uuid(),
  membership uuid not null references budget_private.membership(epoch) on delete cascade,
  session_id uuid not null references auth.sessions on delete cascade,
  grant_id uuid not null references budget_private.access(grant_id) on delete cascade,
  cycle uuid not null,
  unique(membership,session_id,grant_id,cycle)
);
-- A rejoin can reuse the same membership row.
create function budget_private.reset_membership() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (old.status,old.user_id,old.group_id) is distinct from (new.status,new.user_id,new.group_id) then
    delete from budget_private.membership where member=old.id;
  end if;
  return new;
end $$;
create trigger budget_membership_changed after update of status,user_id,group_id
on public.group_members for each row execute function budget_private.reset_membership();

-- Keep a tombstone revision for absence. A stale setup cannot revive a deleted limit.
create table budget_private.limits (
  group_id uuid primary key references public.groups on delete cascade,
  revision uuid not null default gen_random_uuid(),
  incarnation uuid,
  amount numeric check (amount > 0 and amount <= 1000000000 and amount=round(amount,2)),
  currency text check (currency ~ '^[A-Z]{3}$'),
  period text check (period in ('total','monthly')),
  changed_at timestamptz not null default clock_timestamp(),
  check (num_nonnulls(incarnation,amount,currency,period) in (0,4))
);
-- A lost write can only arrive within its server-issued window. The read-only
-- check shares the budget lock with apply, so expiry is definitive.
create table budget_private.intents (
  group_id uuid references public.groups on delete cascade,
  epoch uuid references budget_private.contexts(handle) on delete cascade,
  operation uuid not null,
  base_revision uuid not null,
  deadline timestamptz not null default clock_timestamp() + interval '30 seconds',
  primary key(group_id,epoch,operation)
);
create table budget_private.receipts (
  group_id uuid references public.groups on delete cascade,
  epoch uuid references budget_private.contexts(handle) on delete cascade,
  operation uuid not null,
  revision uuid not null,
  applied boolean not null,
  primary key(group_id,epoch,operation)
);
create table budget_private.used (
  group_id uuid references public.groups on delete cascade,
  revision uuid not null,
  period_key text not null,
  threshold integer check(threshold in (80,100)),
  primary key(group_id,revision,period_key,threshold)
);
revoke all on all tables in schema budget_private from public, anon, authenticated;

-- One statement snapshot for all rates. Sum first, round once with numeric.
create function budget_private.spending(
  p_group uuid, p_currency text, p_month date,
  p_replace bigint default null, p_previous numeric default null,
  p_previous_currency text default null, p_previous_date date default null
) returns table(spent numeric, missing text[])
language sql stable set search_path='' as $$
  with expenses as (
    select t.currency,t.amount,t.date from public.transactions t
    where t.group_id=p_group and t.type='expense'
      and t.id is distinct from p_replace
    union all select p_previous_currency,p_previous,p_previous_date where p_previous is not null
  ), totals as (
    select t.currency, sum(t.amount) as amount from expenses t
    where p_month is null or (t.date>=p_month and t.date<p_month + interval '1 month')
    group by t.currency
  ), converted as (
    select t.currency, case
      when t.currency=p_currency then amount
      when d.rate is not null then amount*d.rate
      when i.rate is not null then amount/i.rate
      else amount*(case when p_currency='USD' then 1 else dest.rate end)
        /(case when t.currency='USD' then 1 else src.rate end)
    end as value
    from totals t
    left join public.group_exchange_rates d on d.group_id=p_group
      and d.from_currency=t.currency and d.to_currency=p_currency
    left join public.group_exchange_rates i on i.group_id=p_group
      and i.from_currency=p_currency and i.to_currency=t.currency
    left join public.exchange_rates src on src.base_currency='USD' and src.quote_currency=t.currency
    left join public.exchange_rates dest on dest.base_currency='USD' and dest.quote_currency=p_currency
  )
  select round(coalesce(sum(value),0),2),
    coalesce(array_agg(currency::text order by currency) filter(where value is null),'{}'::text[])
  from converted
$$;

-- Only the authenticated session can open or change its current budget.
-- The epoch is an opaque concurrency check, never a substitute for authorization.
create function public.group_budget(p_group uuid,p_account uuid,p_action text,p_input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  m uuid; e uuid; op uuid; b budget_private.limits; r budget_private.receipts;
  intent budget_private.intents;
  current_member uuid; active_cycle uuid; access_id uuid;
  sid uuid:=(auth.jwt()->>'session_id')::uuid;
  month_start date; total numeric; missing text[]; result jsonb; accepted boolean;
  now_utc date; new_amount numeric; new_period text; new_currency text;
begin
  if p_action is null or auth.uid() is distinct from p_account or p_account is null
    or not exists(select 1 from auth.sessions where id=(auth.jwt()->>'session_id')::uuid
      and user_id=p_account and (not_after is null or not_after>clock_timestamp()))
    or coalesce((auth.jwt()->>'is_anonymous')::boolean,false)
    or public.is_app_feature_enabled('group_budgets') is not true
    or not exists(select 1 from budget_private.access where account=p_account)
  then return null; end if;

  select gm.id into m from public.group_members gm join public.groups g on g.id=gm.group_id
    where gm.group_id=p_group and gm.user_id=p_account and gm.status='active' and g.kind='standard'
    for share of gm,g;
  if not found then return null; end if;
  if p_action='lookup' then
    insert into budget_private.membership(member) values(m) on conflict do nothing;
  end if;


  if p_action='lookup' then
    insert into budget_private.limits(group_id) values(p_group) on conflict do nothing;
  end if;
  select * into b from budget_private.limits where group_id=p_group for update;
  if not found then return null; end if;
  -- Authorization is checked again after all potential budget row waits.
  -- Share locks keep a concurrent logout, toggle or exit ordered with this call.
  select live.epoch,ac.cycle,a.grant_id into current_member,active_cycle,access_id
    from budget_private.membership live
    join budget_private.access a on a.account=p_account
    join auth.sessions ss on ss.id=sid and ss.user_id=p_account
    join public.app_feature_flags f on f.key='group_budgets' and f.enabled
    cross join budget_private.activation ac
    where live.member=m and (ss.not_after is null or ss.not_after>clock_timestamp())
    for share of live,a,ss,f,ac;
  if not found then return null; end if;
  if p_action='lookup' then
    insert into budget_private.contexts(membership,session_id,grant_id,cycle)
      values(current_member,sid,access_id,active_cycle) on conflict do nothing;
  end if;
  select handle into e from budget_private.contexts
    where membership=current_member and session_id=sid and grant_id=access_id and cycle=active_cycle;
  if e is null or (p_action<>'lookup' and (p_input->>'epoch')::uuid is distinct from e)
    then return null; end if;
  now_utc := (clock_timestamp() at time zone 'UTC')::date;
  if p_action='prepare' then
    delete from budget_private.intents where group_id=p_group and epoch=e
      and deadline < clock_timestamp()-interval '1 day';
    op := (p_input->>'operation')::uuid;
    if op is null then return null; end if;
    insert into budget_private.intents(group_id,epoch,operation,base_revision)
      values(p_group,e,op,b.revision) on conflict do nothing;
    return jsonb_build_object('epoch',e,'revision',b.revision,'incarnation',b.incarnation);
  end if;
  if p_action in ('save','remove','check') then
    op := (p_input->>'operation')::uuid;
    if op is null then return null; end if;
    select * into r from budget_private.receipts where group_id=p_group and epoch=e and operation=op;
    if found then
      return jsonb_build_object('outcome',case when r.revision<>b.revision then 'superseded'
        when r.applied then 'applied' else 'rejected' end);
    end if;
    select * into intent from budget_private.intents where group_id=p_group and epoch=e and operation=op;
    if not found then return jsonb_build_object('outcome','superseded'); end if;
    if intent.deadline<=clock_timestamp() then
      return jsonb_build_object('outcome',case when intent.base_revision=b.revision
        then 'rejected' else 'superseded' end);
    end if;
    if p_action='check' then return jsonb_build_object('outcome','pending'); end if;
    -- Deliberate edits may supersede another edit, never a replacement.
    accepted := (p_input->>'incarnation')::uuid is not distinct from b.incarnation
      and ((p_input->>'revision')::uuid is not distinct from b.revision or
        (p_action='save' and b.incarnation is not null and p_input->'retry'='false'::jsonb));
    if accepted is not true then
      insert into budget_private.receipts values(p_group,e,op,intent.base_revision,false);
      return jsonb_build_object('outcome','superseded');
    end if;
    if p_action='save' then
      new_amount := (p_input->>'amount')::numeric;
      new_currency := p_input->>'currency';
      new_period := p_input->>'period';
      if new_amount is null or new_amount<=0 or new_amount>1000000000 or new_amount<>round(new_amount,2)
        or new_currency is null or new_currency !~ '^[A-Z]{3}$'
        or new_period is null or new_period not in ('total','monthly') then
        insert into budget_private.receipts values(p_group,e,op,b.revision,false);
        return jsonb_build_object('outcome','rejected');
      end if;
    end if;
    if (b.amount,b.currency,b.period) is distinct from (new_amount,new_currency,new_period) then
      update budget_private.limits set revision=gen_random_uuid(),
        incarnation=case when p_action='save' then coalesce(b.incarnation,gen_random_uuid()) end,
        amount=new_amount,currency=new_currency,period=new_period,changed_at=clock_timestamp()
        where group_id=p_group returning * into b;
      if b.amount is not null then
        if b.period='monthly' then month_start:=date_trunc('month',now_utc::timestamp)::date; end if;
        select s.spent into total from budget_private.spending(p_group,b.currency,month_start) s;
        insert into budget_private.used select p_group,b.revision,
          coalesce(to_char(month_start,'YYYY-MM'),'total'),level
          from unnest(array[80,100]) level where total*100>=b.amount*level;
      end if;
    end if;
    insert into budget_private.receipts values(p_group,e,op,b.revision,true);
    return jsonb_build_object('outcome','applied');
  end if;

  result:=jsonb_build_object('epoch',e,'revision',b.revision,'incarnation',b.incarnation);
  if p_action='lookup' then return result; end if;
  if p_action='totals' and b.amount is not null and (p_input->>'revision')::uuid=b.revision then
    if b.period='monthly' then month_start:=date_trunc('month',now_utc::timestamp)::date; end if;
    select s.spent,s.missing into total,missing from budget_private.spending(p_group,b.currency,month_start) s;
    return result || jsonb_build_object('amount',b.amount,'currency',b.currency,'period',b.period,
      'period_key',coalesce(to_char(month_start,'YYYY-MM'),'total'),
      'spent',total,'remaining',b.amount-total,'unconverted_currencies',missing,
      'ratio',total/b.amount,'level',case when total>b.amount then 'over'
        when total=b.amount then 'full' when total*100>=b.amount*80 then 'near' else 'under' end);
  end if;
  return null;
end $$;
revoke all on function public.group_budget(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.group_budget(uuid,uuid,text,jsonb) to authenticated;
