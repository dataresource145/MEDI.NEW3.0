-- MediScan personal client tracking backend
-- Run this complete file in Supabase Dashboard > SQL Editor.
-- It upgrades the earlier portfolio schema and is safe to re-run.

create extension if not exists pgcrypto;
create schema if not exists private;

-- Core records
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  full_name text not null default '' check (char_length(full_name) <= 100),
  age smallint check (age between 1 and 120),
  consent_at timestamptz,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists profiles_name_idx on public.profiles (lower(full_name));
create index if not exists profiles_last_seen_idx on public.profiles (last_seen_at desc);

create table if not exists public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  email text not null check (char_length(email) between 5 and 160),
  message text not null check (char_length(message) between 1 and 1500),
  source text not null default 'mediscan-portfolio' check (source = 'mediscan-portfolio'),
  status text not null default 'new' check (status in ('new', 'read', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.medicines (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  category text not null default 'Medicine guide' check (char_length(category) <= 80),
  strength text not null default 'Check your label' check (char_length(strength) <= 100),
  timing text not null default 'Follow your prescription label' check (char_length(timing) <= 200),
  summary text not null check (char_length(summary) between 1 and 1200),
  safety_note text not null check (char_length(safety_note) between 1 and 1200),
  source_url text check (source_url is null or char_length(source_url) <= 500),
  is_published boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.medicines add column if not exists source_url text;

create index if not exists medicines_public_name_idx
  on public.medicines (is_published, lower(name));

create table if not exists public.site_settings (
  key text primary key check (char_length(key) between 1 and 80),
  value jsonb not null default 'null'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.medical_uploads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  storage_path text not null unique check (char_length(storage_path) between 3 and 500),
  original_name text not null check (char_length(original_name) between 1 and 200),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf')),
  size_bytes bigint not null check (size_bytes between 1 and 8388608),
  upload_type text not null check (upload_type in ('medicine_photo', 'prescription', 'clinic_document')),
  clinic_name text not null default '' check (char_length(clinic_name) <= 140),
  doctor_name text not null default '' check (char_length(doctor_name) <= 140),
  notes text not null default '' check (char_length(notes) <= 1200),
  review_status text not null default 'pending' check (review_status in ('pending', 'reviewed', 'needs_information')),
  review_notes text not null default '' check (char_length(review_notes) <= 1600),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create index if not exists medical_uploads_user_created_idx on public.medical_uploads (user_id, created_at desc);
create index if not exists medical_uploads_review_idx on public.medical_uploads (review_status, created_at desc);

create table if not exists public.user_medicines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  library_id uuid references public.medicines(id) on delete set null,
  source_upload_id uuid,
  name text not null check (char_length(name) between 1 and 100),
  dose text not null check (char_length(dose) between 1 and 100),
  instructions text not null default 'As directed' check (char_length(instructions) <= 500),
  source text not null default 'self' check (source in ('self', 'prescription', 'admin', 'library')),
  start_date date not null default current_date,
  end_date date check (end_date is null or end_date >= start_date),
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint user_medicines_upload_owner_fk
    foreign key (source_upload_id, user_id)
    references public.medical_uploads(id, user_id)
    on delete set null (source_upload_id)
);

create index if not exists user_medicines_user_active_idx on public.user_medicines (user_id, active, created_at desc);

create table if not exists public.medicine_schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  user_medicine_id uuid not null,
  time_of_day time not null,
  days_of_week smallint[] not null default array[0,1,2,3,4,5,6]::smallint[],
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint medicine_schedules_days_check
    check (cardinality(days_of_week) between 1 and 7 and days_of_week <@ array[0,1,2,3,4,5,6]::smallint[]),
  constraint medicine_schedules_medicine_owner_fk
    foreign key (user_medicine_id, user_id)
    references public.user_medicines(id, user_id)
    on delete cascade
);

create index if not exists medicine_schedules_user_time_idx on public.medicine_schedules (user_id, enabled, time_of_day);

create table if not exists public.dose_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  schedule_id uuid not null,
  dose_date date not null default current_date,
  status text not null check (status in ('taken', 'snoozed', 'skipped')),
  taken_at timestamptz,
  snoozed_until timestamptz,
  note text not null default '' check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (schedule_id, dose_date),
  constraint dose_logs_schedule_owner_fk
    foreign key (schedule_id, user_id)
    references public.medicine_schedules(id, user_id)
    on delete cascade
);

create index if not exists dose_logs_user_date_idx on public.dose_logs (user_id, dose_date desc);

-- Trusted helpers are kept outside the exposed API schema.
create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

revoke all on function private.is_admin() from public;
grant usage on schema private to authenticated;
grant execute on function private.is_admin() to authenticated;

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  profile_name text;
  profile_age smallint;
begin
  profile_name := left(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 100);
  if coalesce(new.raw_user_meta_data ->> 'age', '') ~ '^([1-9]|[1-9][0-9]|1[01][0-9]|120)$' then
    profile_age := (new.raw_user_meta_data ->> 'age')::smallint;
  end if;

  insert into public.profiles (id, email, full_name, age, consent_at)
  values (
    new.id,
    coalesce(new.email, ''),
    profile_name,
    profile_age,
    case when coalesce(new.raw_user_meta_data ->> 'consent_given', 'false') = 'true' then now() else null end
  )
  on conflict (id) do update set
    email = excluded.email,
    full_name = case when excluded.full_name <> '' then excluded.full_name else public.profiles.full_name end,
    age = coalesce(excluded.age, public.profiles.age),
    updated_at = now();
  return new;
end;
$$;

revoke all on function private.handle_new_user() from public;

create or replace function private.protect_medicine_provenance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    if tg_op = 'INSERT' then
      if new.source not in ('self', 'library') or new.source_upload_id is not null then
        raise exception 'Clients cannot create admin-reviewed medicine provenance';
      end if;
    else
      new.user_id := old.user_id;
      new.source := old.source;
      new.source_upload_id := old.source_upload_id;
      new.library_id := old.library_id;
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.protect_medicine_provenance() from public;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert or update of email, raw_user_meta_data on auth.users
for each row execute function private.handle_new_user();

drop trigger if exists protect_user_medicine_provenance on public.user_medicines;
create trigger protect_user_medicine_provenance
before insert or update on public.user_medicines
for each row execute function private.protect_medicine_provenance();

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'profiles', 'contact_messages', 'medicines', 'site_settings',
    'medical_uploads', 'user_medicines', 'medicine_schedules', 'dose_logs'
  ] loop
    execute format('drop trigger if exists %I_touch_updated_at on public.%I', table_name, table_name);
    execute format(
      'create trigger %I_touch_updated_at before update on public.%I for each row execute function private.touch_updated_at()',
      table_name, table_name
    );
  end loop;
end $$;

-- Row level security
alter table public.admins enable row level security;
alter table public.profiles enable row level security;
alter table public.contact_messages enable row level security;
alter table public.medicines enable row level security;
alter table public.site_settings enable row level security;
alter table public.medical_uploads enable row level security;
alter table public.user_medicines enable row level security;
alter table public.medicine_schedules enable row level security;
alter table public.dose_logs enable row level security;

drop policy if exists "Admins can read their own allowlist record" on public.admins;
create policy "Admins can read their own allowlist record" on public.admins
for select to authenticated using (private.is_admin());

drop policy if exists "Clients and admins can read profiles" on public.profiles;
create policy "Clients and admins can read profiles" on public.profiles
for select to authenticated using (id = auth.uid() or private.is_admin());
drop policy if exists "Clients can create their own profile" on public.profiles;
create policy "Clients can create their own profile" on public.profiles
for insert to authenticated with check (id = auth.uid());
drop policy if exists "Clients and admins can update profiles" on public.profiles;
create policy "Clients and admins can update profiles" on public.profiles
for update to authenticated
using (id = auth.uid() or private.is_admin())
with check (id = auth.uid() or private.is_admin());

drop policy if exists "Anyone can submit a valid contact message" on public.contact_messages;
create policy "Anyone can submit a valid contact message" on public.contact_messages
for insert to anon, authenticated
with check (
  source = 'mediscan-portfolio' and status = 'new'
  and char_length(name) between 1 and 80
  and char_length(email) between 5 and 160
  and char_length(message) between 1 and 1500
);
drop policy if exists "Admins can read contact messages" on public.contact_messages;
create policy "Admins can read contact messages" on public.contact_messages
for select to authenticated using (private.is_admin());
drop policy if exists "Admins can update contact messages" on public.contact_messages;
create policy "Admins can update contact messages" on public.contact_messages
for update to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists "Admins can delete contact messages" on public.contact_messages;
create policy "Admins can delete contact messages" on public.contact_messages
for delete to authenticated using (private.is_admin());

drop policy if exists "Anyone can read published medicine cards" on public.medicines;
create policy "Anyone can read published medicine cards" on public.medicines
for select to anon, authenticated using (is_published = true);
drop policy if exists "Admins can read all medicine cards" on public.medicines;
create policy "Admins can read all medicine cards" on public.medicines
for select to authenticated using (private.is_admin());
drop policy if exists "Admins can create medicine cards" on public.medicines;
create policy "Admins can create medicine cards" on public.medicines
for insert to authenticated with check (private.is_admin());
drop policy if exists "Admins can update medicine cards" on public.medicines;
create policy "Admins can update medicine cards" on public.medicines
for update to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists "Admins can delete medicine cards" on public.medicines;
create policy "Admins can delete medicine cards" on public.medicines
for delete to authenticated using (private.is_admin());

drop policy if exists "Anyone can read public site settings" on public.site_settings;
create policy "Anyone can read public site settings" on public.site_settings
for select to anon, authenticated using (true);
drop policy if exists "Admins can create site settings" on public.site_settings;
create policy "Admins can create site settings" on public.site_settings
for insert to authenticated with check (private.is_admin());
drop policy if exists "Admins can update site settings" on public.site_settings;
create policy "Admins can update site settings" on public.site_settings
for update to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists "Admins can delete site settings" on public.site_settings;
create policy "Admins can delete site settings" on public.site_settings
for delete to authenticated using (private.is_admin());

drop policy if exists "Clients and admins can read uploads" on public.medical_uploads;
create policy "Clients and admins can read uploads" on public.medical_uploads
for select to authenticated using (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients can create pending uploads" on public.medical_uploads;
create policy "Clients can create pending uploads" on public.medical_uploads
for insert to authenticated
with check (user_id = auth.uid() and review_status = 'pending' and reviewed_by is null and reviewed_at is null);
drop policy if exists "Admins can review uploads" on public.medical_uploads;
create policy "Admins can review uploads" on public.medical_uploads
for update to authenticated using (private.is_admin()) with check (private.is_admin());
drop policy if exists "Clients and admins can delete uploads" on public.medical_uploads;
create policy "Clients and admins can delete uploads" on public.medical_uploads
for delete to authenticated using (user_id = auth.uid() or private.is_admin());

drop policy if exists "Clients and admins can read medicine plans" on public.user_medicines;
create policy "Clients and admins can read medicine plans" on public.user_medicines
for select to authenticated using (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can create medicine plans" on public.user_medicines;
create policy "Clients and admins can create medicine plans" on public.user_medicines
for insert to authenticated
with check (
  ((user_id = auth.uid()) and (created_by is null or created_by = auth.uid()) and source in ('self', 'library') and source_upload_id is null)
  or private.is_admin()
);
drop policy if exists "Clients and admins can update medicine plans" on public.user_medicines;
create policy "Clients and admins can update medicine plans" on public.user_medicines
for update to authenticated
using (user_id = auth.uid() or private.is_admin())
with check (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can delete medicine plans" on public.user_medicines;
create policy "Clients and admins can delete medicine plans" on public.user_medicines
for delete to authenticated using (user_id = auth.uid() or private.is_admin());

drop policy if exists "Clients and admins can read schedules" on public.medicine_schedules;
create policy "Clients and admins can read schedules" on public.medicine_schedules
for select to authenticated using (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can create schedules" on public.medicine_schedules;
create policy "Clients and admins can create schedules" on public.medicine_schedules
for insert to authenticated with check (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can update schedules" on public.medicine_schedules;
create policy "Clients and admins can update schedules" on public.medicine_schedules
for update to authenticated
using (user_id = auth.uid() or private.is_admin())
with check (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can delete schedules" on public.medicine_schedules;
create policy "Clients and admins can delete schedules" on public.medicine_schedules
for delete to authenticated using (user_id = auth.uid() or private.is_admin());

drop policy if exists "Clients and admins can read dose logs" on public.dose_logs;
create policy "Clients and admins can read dose logs" on public.dose_logs
for select to authenticated using (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can create dose logs" on public.dose_logs;
create policy "Clients and admins can create dose logs" on public.dose_logs
for insert to authenticated with check (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can update dose logs" on public.dose_logs;
create policy "Clients and admins can update dose logs" on public.dose_logs
for update to authenticated
using (user_id = auth.uid() or private.is_admin())
with check (user_id = auth.uid() or private.is_admin());
drop policy if exists "Clients and admins can delete dose logs" on public.dose_logs;
create policy "Clients and admins can delete dose logs" on public.dose_logs
for delete to authenticated using (user_id = auth.uid() or private.is_admin());

-- Private storage. The first folder is always the authenticated user's id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'medical-uploads', 'medical-uploads', false, 8388608,
  array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf']
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Clients and admins can view medical files" on storage.objects;
create policy "Clients and admins can view medical files" on storage.objects
for select to authenticated
using (
  bucket_id = 'medical-uploads'
  and ((storage.foldername(name))[1] = auth.uid()::text or private.is_admin())
);
drop policy if exists "Clients can upload their own medical files" on storage.objects;
create policy "Clients can upload their own medical files" on storage.objects
for insert to authenticated
with check (bucket_id = 'medical-uploads' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Clients and admins can update medical files" on storage.objects;
create policy "Clients and admins can update medical files" on storage.objects
for update to authenticated
using (
  bucket_id = 'medical-uploads'
  and ((storage.foldername(name))[1] = auth.uid()::text or private.is_admin())
)
with check (
  bucket_id = 'medical-uploads'
  and ((storage.foldername(name))[1] = auth.uid()::text or private.is_admin())
);
drop policy if exists "Clients and admins can delete medical files" on storage.objects;
create policy "Clients and admins can delete medical files" on storage.objects
for delete to authenticated
using (
  bucket_id = 'medical-uploads'
  and ((storage.foldername(name))[1] = auth.uid()::text or private.is_admin())
);

-- Explicit Data API privileges (required in addition to RLS).
revoke all on table public.admins, public.profiles, public.contact_messages,
  public.medicines, public.site_settings, public.medical_uploads,
  public.user_medicines, public.medicine_schedules, public.dose_logs
from anon, authenticated;

grant insert on table public.contact_messages to anon, authenticated;
grant select on table public.medicines, public.site_settings to anon, authenticated;
grant select on table public.admins to authenticated;
grant select, insert, update on table public.profiles to authenticated;
grant select, update, delete on table public.contact_messages to authenticated;
grant insert, update, delete on table public.medicines, public.site_settings to authenticated;
grant select, insert, update, delete on table public.medical_uploads,
  public.user_medicines, public.medicine_schedules, public.dose_logs to authenticated;

-- Remove the older exposed helper after legacy policies have been replaced.
drop function if exists public.is_admin();
drop function if exists public.touch_updated_at();

-- Curated, source-linked starter information (general education, not advice).
-- Older v5 demo rows are upgraded; later admin-edited source records are preserved.
do $$
declare
  seed record;
begin
  for seed in
    select * from (values
      ('Metformin', 'Diabetes medicine', 'Check your own label', 'Follow your prescription label',
       'Metformin is a prescription medicine used for type 2 diabetes and some other clinician-diagnosed conditions.',
       'This overview cannot determine your dose or whether metformin is suitable for you. Follow your label and ask your prescriber or pharmacist about side effects, missed doses, or interactions.',
       'https://www.nhs.uk/medicines/metformin/', true),
      ('Amlodipine', 'Calcium-channel blocker', 'Check your own label', 'Follow your prescription label',
       'Amlodipine is used to lower high blood pressure and to help prevent angina attacks.',
       'Do not start, stop, or change the dose from this overview. Follow your prescription and contact a qualified clinician or pharmacist with questions.',
       'https://www.nhs.uk/medicines/amlodipine/', true),
      ('Atorvastatin', 'Statin', 'Check your own label', 'Follow your prescription label',
       'Atorvastatin is used to treat high cholesterol and help prevent heart attacks and strokes.',
       'This is general information, not a personal recommendation. Follow your prescription and ask a clinician or pharmacist about interactions or concerning symptoms.',
       'https://www.nhs.uk/medicines/atorvastatin/', true),
      ('Paracetamol', 'Pain and fever relief', 'Check every product label', 'Follow the package or prescription label',
       'Acetaminophen, also called paracetamol, is used to temporarily relieve pain and reduce fever.',
       'Taking too much can cause severe liver damage. Check combination-product ingredients, never exceed your label, and get urgent professional help after a possible overdose.',
       'https://www.fda.gov/drugs/safe-use-over-counter-pain-relievers-and-fever-reducers/acetaminophen', true)
    ) as values_to_seed(name, category, strength, timing, summary, safety_note, source_url, is_published)
  loop
    update public.medicines existing set
      category = seed.category,
      strength = seed.strength,
      timing = seed.timing,
      summary = seed.summary,
      safety_note = seed.safety_note,
      source_url = seed.source_url,
      is_published = seed.is_published
    where lower(existing.name) = lower(seed.name)
      and (existing.source_url is null or existing.category = 'Curated example');

    if not exists (select 1 from public.medicines existing where lower(existing.name) = lower(seed.name)) then
      insert into public.medicines (name, category, strength, timing, summary, safety_note, source_url, is_published)
      values (seed.name, seed.category, seed.strength, seed.timing, seed.summary, seed.safety_note, seed.source_url, seed.is_published);
    end if;
  end loop;
end $$;

insert into public.site_settings (key, value)
values
  ('contact_email', '"dharmsenjaliya2@gmail.com"'::jsonb),
  ('hero_badge', '"Personal medicine tracking · Mobile ready"'::jsonb),
  ('announcement', '""'::jsonb)
on conflict (key) do nothing;

-- ADMIN BOOTSTRAP
-- 1. Create the admin account in Authentication > Users.
-- 2. Replace the email below, uncomment the statement, and run it once.
-- insert into public.admins (user_id, email)
-- select id, email from auth.users where email = 'YOUR_ADMIN_EMAIL'
-- on conflict (user_id) do update set email = excluded.email;
