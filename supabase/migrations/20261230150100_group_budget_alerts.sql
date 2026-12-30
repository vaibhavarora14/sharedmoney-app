-- Only a session on a client with verified neutral entry can enroll for budget alerts.
-- An ordinary token registration is insufficient, and invalidates previous enrollment.
-- A token can rotate. Never infer a verified device from a push address.
-- Device continuity must be independently established before binding.
create table budget_private.devices (
  device_id text primary key check(length(trim(device_id))>0),
  account uuid not null references auth.users on delete cascade,
  verified_cycle uuid,
  shared boolean not null default false
);
create table budget_private.phones (
  token_id uuid primary key references public.push_tokens on delete cascade,
  account uuid not null references auth.users on delete cascade,
  session_id uuid references auth.sessions on delete cascade,
  registered timestamptz not null,
  binding_cycle uuid,
  bound_at timestamptz not null default clock_timestamp(),
  shared boolean not null default false
);
create function budget_private.invalidate_phone() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from budget_private.activation for share;
  if not found then return new; end if;
  if not exists (select 1 from budget_private.access where account=new.user_id)
    and not exists (select 1 from budget_private.phones where token_id=new.id)
    and not exists (select 1 from budget_private.devices where device_id=new.device_id)
    then return new; end if;
  if nullif(trim(new.device_id),'') is not null and (
    exists(select 1 from budget_private.devices where device_id=new.device_id and account<>new.user_id)
    or exists(select 1 from public.push_tokens where device_id=new.device_id and user_id<>new.user_id)
    or (tg_op='UPDATE' and old.user_id<>new.user_id)
  ) then
    -- Record only exclusions here. First use is never proof of ownership.
    insert into budget_private.devices(device_id,account,shared) values(new.device_id,new.user_id,true)
      on conflict(device_id) do update set shared=true;
  end if;
  if tg_op='INSERT' then return new; end if;
  if old.user_id is distinct from new.user_id or
     (old.device_id is not null and old.device_id is distinct from new.device_id) then
    update budget_private.devices set shared=true where device_id=old.device_id and old.user_id<>new.user_id;
    insert into budget_private.phones(token_id,account,registered,shared)
      values(old.id,new.user_id,clock_timestamp(),true)
      on conflict(token_id) do update set shared=true,session_id=null,account=excluded.account;
  else
    update budget_private.phones set session_id=null where token_id=old.id;
  end if;
  return new;
end $$;
create trigger budget_phone_changed after insert or update on public.push_tokens
for each row execute function budget_private.invalidate_phone();

create function public.bind_budget_phone(p_token uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
  if not public.is_app_feature_enabled('group_budgets') then return false; end if;
  insert into budget_private.phones(token_id,account,session_id,registered,binding_cycle)
    select t.id,t.user_id,s.id,t.updated_at,activation.cycle from public.push_tokens t
    join auth.sessions s on s.user_id=t.user_id and s.id=sid
    join budget_private.access a on a.account=t.user_id
    join budget_private.devices dv on dv.device_id=t.device_id and dv.account=t.user_id and not dv.shared
    join budget_private.activation activation on activation.cycle=dv.verified_cycle
    where t.id=p_token and t.active and t.user_id=auth.uid() and t.last_seen_at>now()-interval '1 minute'
    for update of t
  on conflict(token_id) do update set session_id=excluded.session_id,registered=excluded.registered,bound_at=clock_timestamp(),binding_cycle=excluded.binding_cycle
    where not phones.shared and phones.account=excluded.account;
  return found;
end $$;
revoke all on function public.bind_budget_phone(uuid) from public,anon,authenticated;
grant execute on function public.bind_budget_phone(uuid) to authenticated;

-- One short-lived candidate per group. No scheduling or backlog. A later mutation
-- supersedes an incomplete attempt. Only the successful expense handler can claim.
create table budget_private.candidates (
  group_id uuid primary key references public.groups on delete cascade,
  cycle uuid not null, revision uuid not null, tx bigint not null, actor uuid not null,
  stamp timestamp not null, captured timestamptz not null,
  previous numeric, previous_currency text, previous_date date
);
create table budget_private.routes (
  hint uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups on delete cascade,
  cycle uuid not null, revision uuid not null, period_key text not null,
  epoch uuid not null references budget_private.membership(epoch) on delete cascade, token_id uuid not null references public.push_tokens on delete cascade,
  session_id uuid not null references auth.sessions on delete cascade,
  cutoff timestamptz not null, created timestamptz not null default clock_timestamp(), claimed boolean not null default false
);
revoke all on all tables in schema budget_private from public,anon,authenticated;

create function budget_private.capture_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare b budget_private.limits; gid uuid; original_cycle uuid;
begin
  gid:=case when tg_op='DELETE' then old.group_id else new.group_id end;
  if gid is null then return null; end if;
  select cycle into original_cycle from budget_private.activation where started_at<=statement_timestamp();
  if not found then return null; end if;
  select * into b from budget_private.limits where group_id=gid and incarnation is not null for update;
  if not found then return null; end if;
  delete from budget_private.candidates where group_id=gid;
  if tg_op='DELETE' or new.type<>'expense' or auth.uid() is null or
     (tg_op='UPDATE' and old.group_id is distinct from gid) then return null; end if;
  -- Capture epochs before recording the crossing. A later rejoin gets
  -- a different epoch and cannot join this audience.
  insert into budget_private.membership(member)
    select gm.id from public.group_members gm join budget_private.access a on a.account=gm.user_id
      where gm.group_id=gid and gm.status='active' and gm.user_id<>auth.uid()
    on conflict do nothing;
  insert into budget_private.candidates values(gid,original_cycle,b.revision,new.id,auth.uid(),new.updated_at,clock_timestamp(),
    case when tg_op='UPDATE' and old.type='expense' then old.amount end,
    case when tg_op='UPDATE' then old.currency end,
    case when tg_op='UPDATE' then old.date end);
  return null;
exception when others then
  -- Optional alerts must never turn an accepted expense into a failed write.
  return null;
end $$;
create trigger budget_change after insert or update of amount,currency,date,type,group_id or delete
on public.transactions for each row execute function budget_private.capture_change();

create function budget_private.destinations(gid uuid, cutoff timestamptz)
returns table(account uuid,member uuid,phone uuid,sid uuid,address text)
language sql stable set search_path='' as $$
  select distinct on (gm.user_id) gm.user_id,gm.id,t.id,s.id,t.expo_push_token
    from public.group_members gm
    join public.groups g on g.id=gm.group_id and g.kind='standard'
    join budget_private.access a on a.account=gm.user_id and a.granted_at<=cutoff
    join budget_private.membership live on live.member=gm.id and live.started_at<=cutoff
    join public.notification_preferences p on p.user_id=gm.user_id and p.push_enabled and p.permission_status='granted'
    join public.push_tokens t on t.user_id=gm.user_id and t.active
    join budget_private.devices dv on dv.device_id=t.device_id and dv.account=t.user_id and not dv.shared
    join budget_private.activation activation on activation.cycle=dv.verified_cycle
    join budget_private.phones ph on ph.token_id=t.id and ph.account=gm.user_id and not ph.shared
      and ph.registered=t.updated_at and ph.bound_at<=cutoff and ph.binding_cycle=activation.cycle
    join auth.sessions s on s.id=ph.session_id and s.user_id=gm.user_id
    join auth.users u on u.id=gm.user_id and not coalesce(u.is_anonymous,false)
    where gm.group_id=gid and gm.status='active' and gm.joined_at<=cutoff
      and t.updated_at<=cutoff and p.updated_at<=cutoff and (s.not_after is null or s.not_after>now())
    order by gm.user_id,t.last_seen_at desc,t.id
$$;

create function public.reserve_budget_alerts(p_group uuid,p_tx bigint,p_stamp timestamp,p_actor uuid)
returns setof uuid language plpgsql security definer set search_path='' as $$
declare b budget_private.limits; c budget_private.candidates; month_start date;
  period_id text; prior numeric; total numeric; audience uuid[]; threshold_count int;
begin
  if not public.is_app_feature_enabled('group_budgets') then return; end if;
  select * into b from budget_private.limits where group_id=p_group and incarnation is not null for update;
  if not found then return; end if;
  delete from budget_private.candidates where group_id=p_group and revision=b.revision
    and tx=p_tx and stamp=p_stamp and actor=p_actor returning * into c;
  if not found or not exists (select 1 from budget_private.activation where cycle=c.cycle for share)
    or c.captured<clock_timestamp()-interval '30 seconds' or
    not exists(select 1 from public.transactions where id=p_tx and group_id=p_group and updated_at=p_stamp)
    then return; end if;
  if b.period='monthly' then
    month_start:=date_trunc('month',now() at time zone 'UTC')::date;
    if (c.captured at time zone 'UTC')::date<month_start then return; end if;
  end if;
  period_id:=coalesce(to_char(month_start,'YYYY-MM'),'total');
  select old_sum.spent,new_sum.spent into prior,total
    from budget_private.spending(p_group,b.currency,month_start,p_tx,c.previous,c.previous_currency,c.previous_date) old_sum
    cross join budget_private.spending(p_group,b.currency,month_start) new_sum;
  if total<=prior then return; end if;
  select array_agg(d.member) into audience from budget_private.destinations(p_group,c.captured) d
    where d.account<>p_actor;
  if audience is null then return; end if;
  insert into budget_private.used
    select p_group,b.revision,period_id,level from unnest(array[80,100]) level
    where prior*100<b.amount*level and total*100>=b.amount*level on conflict do nothing;
  get diagnostics threshold_count=row_count;
  if threshold_count=0 then return; end if;

  delete from budget_private.routes where group_id=p_group and created<now()-interval '1 day';
  return query
    insert into budget_private.routes(group_id,cycle,revision,period_key,epoch,token_id,session_id,cutoff)
    select p_group,c.cycle,b.revision,period_id,m.epoch,d.phone,d.sid,c.captured
      from budget_private.destinations(p_group,c.captured) d
      join budget_private.membership m on m.member=d.member
      where d.member=any(audience) and d.account<>p_actor
    returning hint;
end $$;

create function public.claim_budget_phone(p_hint uuid) returns text
language plpgsql security definer set search_path='' as $$
declare r budget_private.routes; destination text;
begin
  update budget_private.routes set claimed=true where hint=p_hint and not claimed
    and created>clock_timestamp()-interval '30 seconds' returning * into r;
  if not found or not exists (select 1 from budget_private.activation where cycle=r.cycle for share) then return null; end if;
  select d.address into destination from budget_private.destinations(r.group_id,r.cutoff) d
    join budget_private.membership m on m.member=d.member and m.epoch=r.epoch
    join budget_private.limits b on b.group_id=r.group_id and b.revision=r.revision
    where d.sid=r.session_id and d.phone=r.token_id and (r.period_key='total'
      or r.period_key=to_char(now() at time zone 'UTC','YYYY-MM'));
  return destination;
end $$;
revoke all on function public.reserve_budget_alerts(uuid,bigint,timestamp,uuid) from public,anon,authenticated;
revoke all on function public.claim_budget_phone(uuid) from public,anon,authenticated;
grant execute on function public.reserve_budget_alerts(uuid,bigint,timestamp,uuid) to service_role;
grant execute on function public.claim_budget_phone(uuid) to service_role;

create function public.open_budget_alert(p_hint uuid) returns uuid
language sql stable security definer set search_path='' as $$
  select r.group_id from budget_private.routes r
    join budget_private.membership m on m.epoch=r.epoch
    join public.group_members gm on gm.id=m.member and gm.group_id=r.group_id
      and gm.user_id=auth.uid() and gm.status='active'
    join public.groups g on g.id=r.group_id and g.kind='standard'
    join budget_private.access a on a.account=gm.user_id and a.granted_at<=r.cutoff
    join auth.sessions s on s.id=r.session_id and s.user_id=gm.user_id
    join budget_private.phones ph on ph.token_id=r.token_id and ph.session_id=s.id and not ph.shared and ph.binding_cycle=r.cycle
    join public.push_tokens t on t.id=ph.token_id and t.active and t.user_id=gm.user_id
    join budget_private.devices dv on dv.device_id=t.device_id and dv.account=gm.user_id and not dv.shared
      and dv.verified_cycle=r.cycle
    where r.hint=p_hint and r.claimed and r.created>now()-interval '1 day'
      and exists(select 1 from budget_private.activation where cycle=r.cycle)
      and (s.not_after is null or s.not_after>now())
      and s.id=(auth.jwt()->>'session_id')::uuid and not coalesce((auth.jwt()->>'is_anonymous')::boolean,false)
$$;
revoke all on function public.open_budget_alert(uuid) from public,anon,authenticated;
grant execute on function public.open_budget_alert(uuid) to authenticated;
