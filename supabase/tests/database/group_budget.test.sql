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
insert into budget_private.access values('11111111-1111-4111-8111-111111111111');
create temp table original as select pg_temp.budget('lookup') || jsonb_build_object(
  'operation',gen_random_uuid(),'amount',100,'currency','INR','period','total','retry',false) as request;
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
select is((select pg_temp.budget('remove',snapshot||jsonb_build_object('operation',gen_random_uuid()))->>'outcome'
  from saved),'applied','S16 remove');
select is((select pg_temp.budget('save',request)->>'outcome' from original),'superseded','S39 no stale recreation');
select is((select amount from public.transactions where id=822001),100.01,'expense intact');
update public.app_feature_flags set enabled=false where key='group_budgets';
select ok(pg_temp.budget('lookup') is null,'S35 disabled');
select * from finish();
rollback;
