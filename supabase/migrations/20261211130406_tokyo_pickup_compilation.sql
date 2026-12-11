-- Preserve the exact card images and franchise backs used by the printed pages.
insert into storage.buckets (id, name, public) values
  ('tokyo-pickup-compilation-inputs', 'tokyo-pickup-compilation-inputs', false);

alter table public.tokyo_store_pickup_edition
  add column compilation_id uuid,
  add column compilation_status text check (compilation_status in ('queued','running','ready','failed')),
  add column compilation_started_at timestamptz,
  add column tiktok jsonb;

-- The source manifest and printed prices remain immutable after publication.
grant update (compilation_id, compilation_status, compilation_started_at, tiktok)
  on public.tokyo_store_pickup_edition to service_role;
