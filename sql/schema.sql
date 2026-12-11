-- Run this script in Supabase Dashboard > SQL Editor.
-- New sign-ups are citizens. Create administrator accounts deliberately using
-- the instructions in README.md; never allow a browser to choose its own role.

create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null,
  phone text,
  role text not null default 'citizen'
    check (role in ('citizen', 'admin', 'collector')),
  created_at timestamptz not null default now()
);

create table if not exists public.collectors (
  id uuid primary key references public.users (id) on delete cascade,
  vehicle_details text,
  created_at timestamptz not null default now()
);

create table if not exists public.collection_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete restrict,
  waste_type text not null
    check (waste_type in ('PET bottles', 'Plastic bags', 'Packaging', 'Mixed plastics', 'Other')),
  quantity_kg numeric(10, 2) not null check (quantity_kg > 0),
  address text not null,
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  notes text,
  image_path text,
  status text not null default 'pending'
    check (status in ('pending', 'assigned', 'in_progress', 'collected', 'cancelled')),
  created_at timestamptz not null default now()
);

create table if not exists public.assignments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.collection_requests (id) on delete cascade,
  collector_id uuid not null references public.collectors (id) on delete restrict,
  assigned_by uuid not null references public.users (id) on delete restrict,
  assigned_at timestamptz not null default now()
);

create table if not exists public.collection_reports (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.collection_requests (id) on delete cascade,
  collector_id uuid not null references public.collectors (id) on delete restrict,
  collected_quantity_kg numeric(10, 2) not null check (collected_quantity_kg > 0),
  confirmation_image_path text not null,
  collected_at timestamptz not null default now()
);

create index if not exists collection_requests_user_created_idx
  on public.collection_requests (user_id, created_at desc);
create index if not exists collection_requests_status_created_idx
  on public.collection_requests (status, created_at desc);
create index if not exists assignments_collector_idx
  on public.assignments (collector_id, assigned_at desc);
create index if not exists collection_reports_collected_at_idx
  on public.collection_reports (collected_at desc);

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select role from public.users where id = (select auth.uid())
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.current_user_role() = 'admin', false)
$$;

revoke all on function public.current_user_role() from public;
revoke all on function public.is_admin() from public;
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.is_admin() to authenticated;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.users (id, full_name, phone)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'New citizen'),
    nullif(trim(new.raw_user_meta_data ->> 'phone'), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

alter table public.users enable row level security;
alter table public.collectors enable row level security;
alter table public.collection_requests enable row level security;
alter table public.assignments enable row level security;
alter table public.collection_reports enable row level security;

drop policy if exists "Users read own or assigned citizen profiles" on public.users;
create policy "Users read own or assigned citizen profiles"
  on public.users for select to authenticated
  using (
    id = (select auth.uid())
    or public.is_admin()
    or exists (
      select 1
      from public.collection_requests r
      join public.assignments a on a.request_id = r.id
      where r.user_id = users.id and a.collector_id = (select auth.uid())
    )
  );
drop policy if exists "Users update own contact details" on public.users;
create policy "Users update own contact details"
  on public.users for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "Collectors read own or admin reads all" on public.collectors;
create policy "Collectors read own or admin reads all"
  on public.collectors for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());
drop policy if exists "Admins manage collectors" on public.collectors;
create policy "Admins manage collectors"
  on public.collectors for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Citizens and assigned collectors read requests" on public.collection_requests;
create policy "Citizens and assigned collectors read requests"
  on public.collection_requests for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.is_admin()
    or exists (
      select 1 from public.assignments a
      where a.request_id = collection_requests.id
        and a.collector_id = (select auth.uid())
    )
  );
drop policy if exists "Citizens create own requests" on public.collection_requests;
create policy "Citizens create own requests"
  on public.collection_requests for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and public.current_user_role() = 'citizen'
    and status = 'pending'
  );
drop policy if exists "Admins and assigned collectors update request status" on public.collection_requests;
create policy "Admins and assigned collectors update request status"
  on public.collection_requests for update to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.assignments a
      where a.request_id = collection_requests.id
        and a.collector_id = (select auth.uid())
    )
  )
  with check (
    public.is_admin()
    or (
      status = 'in_progress'
      and exists (
        select 1 from public.assignments a
        where a.request_id = collection_requests.id
          and a.collector_id = (select auth.uid())
      )
    )
  );

drop policy if exists "Admins and assigned collectors read assignments" on public.assignments;
create policy "Admins and assigned collectors read assignments"
  on public.assignments for select to authenticated
  using (public.is_admin() or collector_id = (select auth.uid()));

drop policy if exists "Admins read all and owners read reports" on public.collection_reports;
create policy "Admins read all and owners read reports"
  on public.collection_reports for select to authenticated
  using (
    public.is_admin()
    or collector_id = (select auth.uid())
    or exists (
      select 1 from public.collection_requests r
      where r.id = collection_reports.request_id and r.user_id = (select auth.uid())
    )
  );

-- Only authenticated admins can assign, and only to a registered collector.
-- SECURITY DEFINER makes each workflow atomic while the function checks roles
-- explicitly; clients cannot write directly to the assignments table.
create or replace function public.assign_collection(p_request_id uuid, p_collector_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Administrator access is required.';
  end if;
  if not exists (select 1 from public.collectors where id = p_collector_id) then
    raise exception 'Choose an existing collector.';
  end if;
  update public.collection_requests
    set status = 'assigned'
    where id = p_request_id and status = 'pending';
  if not found then
    raise exception 'This request is no longer available for assignment.';
  end if;
  insert into public.assignments (request_id, collector_id, assigned_by)
    values (p_request_id, p_collector_id, auth.uid());
end;
$$;

create or replace function public.complete_collection(
  p_request_id uuid,
  p_collected_quantity_kg numeric,
  p_confirmation_image_path text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.current_user_role() is distinct from 'collector' then
    raise exception 'Collector access is required.';
  end if;
  if p_collected_quantity_kg <= 0 or p_collected_quantity_kg > 100000 then
    raise exception 'Collected quantity must be between 0 and 100,000 kg.';
  end if;
  if p_confirmation_image_path is null
      or split_part(p_confirmation_image_path, '/', 1) <> auth.uid()::text then
    raise exception 'Upload a valid collection confirmation image.';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'confirmation-images'
      and name = p_confirmation_image_path
  ) then
    raise exception 'The collection confirmation image was not uploaded.';
  end if;
  if not exists (
    select 1 from public.assignments
    where request_id = p_request_id and collector_id = auth.uid()
  ) then
    raise exception 'This collection is not assigned to you.';
  end if;
  update public.collection_requests
    set status = 'collected'
    where id = p_request_id and status = 'in_progress';
  if not found then
    raise exception 'Start this assigned collection before completing it.';
  end if;
  insert into public.collection_reports (
    request_id, collector_id, collected_quantity_kg, confirmation_image_path
  ) values (
    p_request_id, auth.uid(), p_collected_quantity_kg, p_confirmation_image_path
  );
end;
$$;

revoke all on function public.assign_collection(uuid, uuid) from public;
revoke all on function public.complete_collection(uuid, numeric, text) from public;
grant execute on function public.assign_collection(uuid, uuid) to authenticated;
grant execute on function public.complete_collection(uuid, numeric, text) to authenticated;

-- Prevent users from changing their own role, and limit direct request updates
-- to status only. The administrator RPC owns assignments and collection reports.
revoke update on public.users from authenticated;
grant update (full_name, phone) on public.users to authenticated;
revoke insert, update, delete on public.assignments from authenticated;
revoke insert, update, delete on public.collection_reports from authenticated;
revoke update on public.collection_requests from authenticated;
grant update (status) on public.collection_requests to authenticated;
grant select, insert on public.collection_requests to authenticated;
grant select on public.users, public.collectors, public.assignments, public.collection_reports to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('collection-images', 'collection-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('confirmation-images', 'confirmation-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Owners and assigned staff read request images" on storage.objects;
create policy "Owners and assigned staff read request images"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'collection-images'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or public.is_admin()
      or exists (
        select 1
        from public.collection_requests r
        join public.assignments a on a.request_id = r.id
        where r.image_path = name and a.collector_id = (select auth.uid())
      )
    )
  );
drop policy if exists "Citizens upload own request images" on storage.objects;
create policy "Citizens upload own request images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'collection-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.current_user_role() = 'citizen'
  );

drop policy if exists "Owners and admins read collection proof images" on storage.objects;
create policy "Owners and admins read collection proof images"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'confirmation-images'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or public.is_admin()
      or exists (
        select 1
        from public.collection_reports cr
        join public.collection_requests r on r.id = cr.request_id
        where cr.confirmation_image_path = name and r.user_id = (select auth.uid())
      )
    )
  );
drop policy if exists "Collectors upload own confirmation images" on storage.objects;
create policy "Collectors upload own confirmation images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'confirmation-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.current_user_role() = 'collector'
  );
