-- Synthetic only. All assignments and switch state are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select ok(not has_schema_privilege('authenticated','budget_private','USAGE'), 'no direct client reads');
select ok(not has_function_privilege('anon','public.group_budget(uuid,uuid,text,jsonb)','execute'),
  'anonymous access refused');
select ok(not has_function_privilege('authenticated','public.claim_budget_phone(uuid)','execute'),
  'clients cannot claim a destination');

insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111');
insert into auth.sessions(id,user_id) values
  ('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111');
insert into public.groups(id,name,created_by) values
  ('33333333-3333-4333-8333-333333333333','Fixture','11111111-1111-4111-8111-111111111111');
insert into public.group_members(group_id,user_id,role,status) values
  ('33333333-3333-4333-8333-333333333333','11111111-1111-4111-8111-111111111111','owner','active')
  on conflict(group_id,user_id) do nothing;
insert into public.participants(id,group_id,user_id,type,role,full_name) values
  ('44444444-4444-4444-8444-444444444444','33333333-3333-4333-8333-333333333333',
   '11111111-1111-4111-8111-111111111111','member','owner','Fixture');
set local request.jwt.claims='{"sub":"11111111-1111-4111-8111-111111111111","session_id":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
create function pg_temp.budget(action text, args jsonb default '{}') returns jsonb
language sql as $$
  select public.group_budget('33333333-3333-4333-8333-333333333333',auth.uid(),action,args)
$$;
insert into public.app_feature_flags(key,enabled) values('group_budgets',true)
  on conflict(key) do update set enabled=excluded.enabled;
select ok(pg_temp.budget('lookup') is null,'S35 no cohort, no access');
insert into budget_private.access(account) values('11111111-1111-4111-8111-111111111111');
create temp table original as select pg_temp.budget('lookup') || jsonb_build_object(
  'operation',gen_random_uuid(),'amount',100,'currency','INR','period','total','retry',false) as request;
select pg_temp.budget('prepare',request) from original;
select is((select pg_temp.budget('save',request)->>'outcome' from original),'applied','S3 create');
create temp table saved as select pg_temp.budget('lookup') as snapshot;
select is((select pg_temp.budget('save',request)->>'outcome' from original),'applied','W4 duplicate receipt');
select is(pg_temp.budget('lookup'),(select snapshot from saved),'S37 no revision change');
insert into public.transactions(id,amount,description,date,type,currency,user_id,paid_by_participant_id,group_id)
  values(822001,79.99,'test',current_date,'expense','INR',auth.uid(),
    '44444444-4444-4444-8444-444444444444','33333333-3333-4333-8333-333333333333');
select is((select pg_temp.budget('totals',snapshot)->>'level' from saved),'under','79.99');
update public.transactions set amount=80 where id=822001;
select is((select pg_temp.budget('totals',snapshot)->>'level' from saved),'near','80.00');
update public.transactions set amount=99.99 where id=822001;
select is((select pg_temp.budget('totals',snapshot)->>'level' from saved),'near','99.99');
update public.transactions set amount=100 where id=822001;
select is((select pg_temp.budget('totals',snapshot)->>'level' from saved),'full','100.00');
update public.transactions set amount=100.01 where id=822001;
select is((select pg_temp.budget('totals',snapshot)->>'level' from saved),'over','100.01');
create temp table lost as select snapshot||jsonb_build_object('operation',gen_random_uuid()) as request from saved;
select pg_temp.budget('prepare',request) from lost;
select is((select pg_temp.budget('check',request)->>'outcome' from lost),'pending','W4 unconfirmed');
update budget_private.intents set deadline=now()-interval '1 second'
  where operation=(select (request->>'operation')::uuid from lost);
select is((select pg_temp.budget('check',request)->>'outcome' from lost),'rejected','W4 proven unsent');
select is((select pg_temp.budget('remove',request)->>'outcome' from lost),'rejected','W4 late write cannot land');
select is(pg_temp.budget('lookup'),(select snapshot from saved),'W4 original state intact');
create temp table removal as select snapshot||jsonb_build_object('operation',gen_random_uuid()) as request from saved;
select pg_temp.budget('prepare',request) from removal;
select is((select pg_temp.budget('remove',request)->>'outcome' from removal),'applied','S16 remove');
select is((select pg_temp.budget('save',request)->>'outcome' from original),'superseded','S39 no stale recreation');
select is((select amount from public.transactions where id=822001),100.01,'expense intact');
-- Synthetic exchange quotes and dates exercise the same aggregate used by
-- the card and the crossing check. No rate-provider requests.
update public.transactions set amount=0.01,currency='EUR',date=date '2026-12-31' where id=822001;
insert into public.group_exchange_rates(group_id,from_currency,to_currency,rate)
  values ('33333333-3333-4333-8333-333333333333','EUR','INR',1.50);
select is((select spent from budget_private.spending('33333333-3333-4333-8333-333333333333','INR',date '2026-12-01')),
  0.02,'S18 exact half-up after conversion');
select is((select spent from budget_private.spending('33333333-3333-4333-8333-333333333333','INR',date '2027-01-01')),
  0::numeric,'S11 previous month excluded');
select is((select missing from budget_private.spending('33333333-3333-4333-8333-333333333333','ZZZ',null)),
  array['EUR'],'S19 excluded currency identified');
select is((select count(*) from budget_private.used where group_id='33333333-3333-4333-8333-333333333333'),
  0::bigint,'no dispatch reservation without a qualifying audience');

-- Same row reused on rejoin must not validate the previous operation.
update public.group_members set status='left',left_at=now() where group_id='33333333-3333-4333-8333-333333333333';
select ok(pg_temp.budget('lookup') is null,'S22 departed creator denied');
update public.group_members set status='active',left_at=null where group_id='33333333-3333-4333-8333-333333333333';
select isnt(pg_temp.budget('lookup')->>'epoch',(select snapshot->>'epoch' from saved),'R4 new membership');
select ok((select pg_temp.budget('save',request) is null from original),'R4 old write denied');
create temp table pre_toggle as select pg_temp.budget('lookup') ||
  jsonb_build_object('operation',gen_random_uuid(),'amount',80,'period','monthly','currency','INR') request;
select pg_temp.budget('prepare',request) from pre_toggle;
update public.app_feature_flags set enabled=false where key='group_budgets';
select ok(pg_temp.budget('lookup') is null,'S35 disabled');
insert into auth.users(id) values('55555555-5555-4555-8555-555555555555');
-- Both accounts qualify independently. Only the disabled switch may suppress this write.
insert into budget_private.access(account) values('55555555-5555-4555-8555-555555555555');
insert into public.push_tokens(id,user_id,platform,expo_push_token,device_id)
  values('66666666-6666-4666-8666-666666666666',auth.uid(),'ios','synthetic-fixture-822','synthetic-device-822');
update public.push_tokens set user_id='55555555-5555-4555-8555-555555555555'
  where id='66666666-6666-4666-8666-666666666666';
select ok(not exists(select 1 from budget_private.phones where token_id='66666666-6666-4666-8666-666666666666')
  and not exists(select 1 from budget_private.devices where device_id='synthetic-device-822'),
  'S35 disabled registration and reassignment write no budget records');
update public.app_feature_flags set enabled=true where key='group_budgets';
select isnt(pg_temp.budget('lookup')->>'epoch',(select request->>'epoch' from pre_toggle),'fresh feature activation');
select ok((select pg_temp.budget('save',request) is null from pre_toggle),'S35 pending write not replayed');
create temp table pre_revoke as select pg_temp.budget('lookup') snapshot;
delete from budget_private.access where account=auth.uid();
insert into budget_private.access(account) values(auth.uid());
select isnt(pg_temp.budget('lookup')->>'epoch',(select snapshot->>'epoch' from pre_revoke),'account grant continuity');
select * from finish();
rollback;
