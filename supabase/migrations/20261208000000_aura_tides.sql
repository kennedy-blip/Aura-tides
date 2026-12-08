-- AURA-TIDES · durable state for the Python API (library sync + listening rooms).
--
-- The API reaches these tables through PostgREST with the service_role key (a Vercel
-- environment variable, never shipped to browsers).  anon / authenticated have no privileges
-- at all: RLS is on, there are no policies, and the two helper functions are not executable
-- by them.  Apply with `supabase db push`, or paste into the SQL editor.

create table if not exists public.aura_libraries (
  device_id text primary key check (device_id ~ '^[A-Za-z0-9_-]{16,64}$'),
  doc jsonb not null default '{"items": {}}'::jsonb,
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.aura_history (
  device_id text not null check (device_id ~ '^[A-Za-z0-9_-]{16,64}$'),
  row_id text not null,
  ts double precision not null,
  doc jsonb not null,
  primary key (device_id, row_id)
);
create index if not exists aura_history_recent on public.aura_history (device_id, ts desc);

create table if not exists public.aura_rooms (
  code text primary key check (code ~ '^[A-Z]{4}-[A-Z2-9]{6}$'),
  name text not null,
  host_id text not null,
  seq bigint not null default 1,
  members jsonb not null default '{}'::jsonb,
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists aura_rooms_updated on public.aura_rooms (updated_at);

create table if not exists public.aura_room_events (
  room_code text not null references public.aura_rooms (code) on delete cascade,
  seq bigint not null,
  type text not null,
  member_id text not null,
  payload jsonb not null default '{}'::jsonb,
  ts double precision not null,
  primary key (room_code, seq)
);

-- updated_at is maintained by the database, not by the client of the API.
create or replace function public.aura_touch_updated_at() returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists aura_libraries_touch on public.aura_libraries;
create trigger aura_libraries_touch before update on public.aura_libraries
  for each row execute function public.aura_touch_updated_at();

drop trigger if exists aura_rooms_touch on public.aura_rooms;
create trigger aura_rooms_touch before update on public.aura_rooms
  for each row execute function public.aura_touch_updated_at();

-- History sync in one round trip: upsert the rows a device just played, keep the newest
-- 5000 per device, answer with the newest 500.
create or replace function public.aura_sync_history(p_device text, p_rows jsonb)
returns jsonb
language plpgsql
as $$
declare
  latest jsonb;
begin
  insert into public.aura_history (device_id, row_id, ts, doc)
  select p_device, r->>'id', (r->>'ts')::double precision, r
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) as r
  where jsonb_typeof(r) = 'object' and r ? 'id' and r ? 'trackId' and r ? 'ts'
  on conflict (device_id, row_id) do update set ts = excluded.ts, doc = excluded.doc;

  delete from public.aura_history h
  where h.device_id = p_device
    and h.row_id not in (
      select row_id from public.aura_history where device_id = p_device order by ts desc limit 5000
    );

  select coalesce(jsonb_agg(doc order by ts desc), '[]'::jsonb) into latest
  from (select doc, ts from public.aura_history where device_id = p_device order by ts desc limit 500) s;

  return latest;
end;
$$;

-- Room poll in one round trip: the room snapshot plus every event after p_since.
-- `room` is null when the code does not exist.
create or replace function public.aura_poll_room(p_code text, p_since bigint)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'ok', true,
    'room', (
      select jsonb_build_object(
        'code', r.code, 'name', r.name, 'hostId', r.host_id, 'seq', r.seq, 'members', r.members, 'state', r.state
      )
      from public.aura_rooms r
      where r.code = p_code
    ),
    'events', coalesce((
      select jsonb_agg(
        jsonb_build_object('seq', e.seq, 'type', e.type, 'memberId', e.member_id, 'payload', e.payload, 'ts', e.ts)
        order by e.seq
      )
      from public.aura_room_events e
      where e.room_code = p_code and e.seq > p_since
    ), '[]'::jsonb),
    'serverTime', extract(epoch from clock_timestamp()) * 1000
  );
$$;

-- Lock the tables down: only the server-side key may touch them.
alter table public.aura_libraries enable row level security;
alter table public.aura_history enable row level security;
alter table public.aura_rooms enable row level security;
alter table public.aura_room_events enable row level security;

revoke all on table public.aura_libraries, public.aura_history, public.aura_rooms, public.aura_room_events from anon, authenticated;
grant all on table public.aura_libraries, public.aura_history, public.aura_rooms, public.aura_room_events to service_role;

revoke all on function public.aura_touch_updated_at() from public, anon, authenticated;
revoke all on function public.aura_sync_history(text, jsonb) from public, anon, authenticated;
revoke all on function public.aura_poll_room(text, bigint) from public, anon, authenticated;
grant execute on function public.aura_sync_history(text, jsonb) to service_role;
grant execute on function public.aura_poll_room(text, bigint) to service_role;
