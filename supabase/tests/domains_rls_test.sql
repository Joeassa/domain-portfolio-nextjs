begin;

select plan(12);

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('00000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rls-user-a@example.test', '', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'rls-user-b@example.test', '', now(), now(), now());

insert into public.domains (user_id, domain, data)
values
  ('00000000-0000-4000-8000-000000000001', 'user-a.example', '{"domain":"user-a.example","notes":"user A original"}'),
  ('00000000-0000-4000-8000-000000000002', 'user-b.example', '{"domain":"user-b.example","notes":"user B original"}');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is((select count(*)::integer from public.domains), 1, 'user A reads only their own row');
select is((select count(*)::integer from public.domains where domain = 'user-b.example'), 0, 'user A cannot read user B row');
select lives_ok($$update public.domains set data = '{"domain":"user-b.example","notes":"changed by A"}' where domain = 'user-b.example'$$, 'user A cannot update user B row');
select lives_ok($$delete from public.domains where domain = 'user-b.example'$$, 'user A cannot delete user B row');
select throws_ok(
  $$insert into public.domains (user_id, domain, data) values ('00000000-0000-4000-8000-000000000002', 'forbidden.example', '{"domain":"forbidden.example"}')$$,
  '42501',
  null,
  'user A cannot insert a row for user B'
);

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

select is((select count(*)::integer from public.domains), 1, 'user B reads only their own row');
select is((select count(*)::integer from public.domains where domain = 'user-a.example'), 0, 'user B cannot read user A row');
select is((select data ->> 'notes' from public.domains where domain = 'user-b.example'), 'user B original', 'user A did not change user B row');
select lives_ok($$update public.domains set data = '{"domain":"user-a.example","notes":"changed by B"}' where domain = 'user-a.example'$$, 'user B cannot update user A row');
select lives_ok($$delete from public.domains where domain = 'user-a.example'$$, 'user B cannot delete user A row');

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select data ->> 'notes' from public.domains where domain = 'user-a.example'), 'user A original', 'user B did not change user A row');

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select count(*)::integer from public.domains), 1, 'both users still retain exactly one row');

select * from finish();
rollback;
