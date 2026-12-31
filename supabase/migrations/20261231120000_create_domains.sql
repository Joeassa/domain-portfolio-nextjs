create table public.domains (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  domain text not null check (domain = btrim(domain) and length(domain) > 0),
  domain_key text generated always as (lower(domain)) stored,
  data jsonb not null check (
    jsonb_typeof(data) = 'object'
    and data ->> 'domain' = domain
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint domains_user_domain_key unique (user_id, domain_key)
);

alter table public.domains enable row level security;
revoke all on table public.domains from anon, authenticated;
grant select, insert, update, delete on table public.domains to authenticated;

create policy "Users can read their own domains"
on public.domains for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "Users can insert their own domains"
on public.domains for insert
to authenticated
with check ((select auth.uid()) = user_id);

create policy "Users can update their own domains"
on public.domains for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "Users can delete their own domains"
on public.domains for delete
to authenticated
using ((select auth.uid()) = user_id);

create function public.replace_my_domains(p_domains jsonb, p_expect_empty boolean default false)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    raise exception 'Authentication is required.' using errcode = '42501';
  end if;

  if jsonb_typeof(p_domains) is distinct from 'array' or jsonb_array_length(p_domains) > 5000 then
    raise exception 'Domain list must be a JSON array with at most 5000 entries.' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_domains) as submitted(item)
    where jsonb_typeof(submitted.item) is distinct from 'object'
      or jsonb_typeof(submitted.item -> 'domain') is distinct from 'string'
      or length(btrim(submitted.item ->> 'domain')) = 0
      or submitted.item ->> 'domain' <> btrim(submitted.item ->> 'domain')
  ) then
    raise exception 'Every domain entry must be an object with a trimmed domain name.' using errcode = '22023';
  end if;

  if exists (
    select lower(submitted.item ->> 'domain')
    from jsonb_array_elements(p_domains) as submitted(item)
    group by lower(submitted.item ->> 'domain')
    having count(*) > 1
  ) then
    raise exception 'Domain names must be unique within an account.' using errcode = '23505';
  end if;

  if p_expect_empty and exists (
    select 1 from public.domains where user_id = current_user_id
  ) then
    raise exception 'Local import is only allowed when the account has no saved domains.' using errcode = '23505';
  end if;

  delete from public.domains as saved
  where saved.user_id = current_user_id
    and not exists (
      select 1
      from jsonb_array_elements(p_domains) as submitted(item)
      where lower(btrim(submitted.item ->> 'domain')) = saved.domain_key
    );

  insert into public.domains (user_id, domain, data)
  select current_user_id, btrim(submitted.item ->> 'domain'), submitted.item
  from jsonb_array_elements(p_domains) as submitted(item)
  on conflict (user_id, domain_key)
  do update set
    domain = excluded.domain,
    data = excluded.data,
    updated_at = now();
end;
$$;

revoke all on function public.replace_my_domains(jsonb, boolean) from public, anon;
grant execute on function public.replace_my_domains(jsonb, boolean) to authenticated;
