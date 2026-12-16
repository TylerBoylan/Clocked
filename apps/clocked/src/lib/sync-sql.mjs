export const UPSERT_SQL = `
insert into clocked_records (owner, collection, record_id, body, updated_at, deleted)
values ($1, $2, $3, $4::jsonb, $5::timestamptz, $6)
on conflict (owner, collection, record_id) do update
set body = excluded.body,
    updated_at = excluded.updated_at,
    deleted = excluded.deleted
where clocked_records.updated_at < excluded.updated_at
`;

export const COUNT_SQL = `
select count(*)::int as n from clocked_records where owner = $1
`;

export const SELECT_SQL = `
select collection, record_id, body, updated_at, deleted
from clocked_records
where owner = $1
order by collection, record_id
`;
