create table if not exists public.diagnoses (
  id uuid primary key default gen_random_uuid(),
  photo_id bigint not null,
  disease text not null,
  confidence numeric(4, 3)
);
alter table public.diagnoses add constraint diagnoses_photo_fk foreign key (photo_id) references public.photos (id);
alter table public.diagnoses enable row level security;
alter table public.plants add column if not exists cover_photo bigint references photos(id), add column notes text;
alter table photos alter column plant_id set not null;
create index on public.diagnoses (photo_id);
