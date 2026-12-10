-- Keep the prices composited into a Tokyo store PNG together with that image's key.
alter table public.generated_page add column tokyo_store_rendered jsonb;

create table public.tokyo_store_pickup_edition (
  id uuid primary key,
  store text not null default 'manman-akihabara' check (store = 'manman-akihabara'),
  run_id uuid not null,
  business_date date not null,
  checked_at timestamptz not null,
  published_at timestamptz not null default now(),
  manifest jsonb not null,
  reference_prices jsonb not null,
  foreign key (store, run_id) references public.run (store, id) on delete cascade
);
create index tokyo_store_pickup_by_date on public.tokyo_store_pickup_edition
  (business_date, checked_at desc, published_at desc, id desc);
create index tokyo_store_pickup_by_run on public.tokyo_store_pickup_edition (run_id);
alter table public.tokyo_store_pickup_edition enable row level security;
revoke all on public.tokyo_store_pickup_edition from public, anon, authenticated, service_role;
grant select, insert on public.tokyo_store_pickup_edition to service_role;
