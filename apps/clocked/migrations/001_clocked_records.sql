-- Clocked sync storage. Rows are written when a signed-in person syncs or imports a backup they choose.
-- Additive only.
create table if not exists clocked_records (
  owner text not null,
  collection text not null,
  record_id text not null,
  body jsonb not null,
  updated_at timestamptz not null,
  deleted boolean not null default false,
  primary key (owner, collection, record_id)
);
