---

status: done
owner: db-designer
depends: [03-prd, 04-architecture]
---

# LeafCheck database

## Schema

```mermaid
erDiagram
  profiles ||--o{ plants : owns
  plants ||--o{ photos : has
  photos ||--o{ diagnoses : "diagnosed by"
  profiles {
    uuid id PK "references auth.users.id"
    text display_name
  }
  reminders {
    uuid id PK
    uuid plant_id FK "-> plants.id"
    timestamptz due_at
  }
```

### reminders

| Column   | Type        | Nullable | Key            | Default           |
| -------- | ----------- | -------- | -------------- | ----------------- |
| id       | uuid        | no       | PK             | gen_random_uuid() |
| plant_id | uuid        | no       | FK → plants.id |                   |
| due_at   | timestamptz | no       |                |                   |
| note     | text        | yes      |                |                   |

## Access rules

```sql
alter table public.reminders enable row level security;
create policy "Owners manage reminders" on public.reminders for all using (
  exists (select 1 from public.plants p where p.id = plant_id and p.owner_id = auth.uid())
);
```
