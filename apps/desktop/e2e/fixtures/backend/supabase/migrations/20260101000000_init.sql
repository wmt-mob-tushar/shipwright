-- LeafCheck: owners, plants and their photos.
create extension if not exists "uuid-ossp";

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  plan text not null default 'free',
  created_at timestamptz not null default now()
);

create table public.plants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  species text,
  nickname varchar(80),
  saved_at timestamptz,
  constraint plants_nickname_len check (char_length(nickname) <= 80)
);

create table photos (
  id bigserial primary key,
  plant_id uuid,
  object_key text not null unique,
  "media type" text not null,
  created_at timestamptz default now(),
  foreign key (plant_id) references plants (id) on delete set null
);

create index plants_owner_idx on public.plants using btree (owner_id, saved_at desc);
create unique index if not exists photos_plant_key on photos (plant_id, object_key);

alter table public.profiles enable row level security;
alter table public.plants enable row level security;

create policy "Owners read their profile" on public.profiles
  for select to authenticated using (auth.uid() = id);
create policy "Owners update their profile" on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
create policy "Owners manage plants" on public.plants
  for all to authenticated using (owner_id = auth.uid());

-- Storage policies live on storage.objects.
create policy "Owners read photos" on storage.objects for select using (bucket_id = 'photos' and owner = auth.uid());

create or replace function public.touch() returns trigger language plpgsql as $$
begin
  new.created_at := now(); -- semicolons inside the body don't split statements
  return new;
end;
$$;
