-- Durable, service-only command receipts. No command body or bot credentials.
-- Unique request identity prevents re-execution even across processes.
create table public.crm_telegram_command_receipts (
  request_id uuid primary key,
  agency_id uuid not null,
  owner_id text not null check (char_length(owner_id) between 1 and 128),
  clone_id uuid not null,
  action text not null check (action in (
    'creator.status','creator.toggle','media.price','campaign.winback',
    'business.name','business.bio','payout.record'
  )),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null check (state in ('running','succeeded','rejected','uncertain')),
  code text check (code is null or code in ('stale','not_found','not_configured','permission_denied','invalid','unsupported','unconfirmed')),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((state='running' and finished_at is null and code is null) or
         (state='succeeded' and finished_at is not null and code is null) or
         (state in ('rejected','uncertain') and finished_at is not null and code is not null))
);
alter table public.crm_telegram_command_receipts enable row level security;
revoke all on table public.crm_telegram_command_receipts from public, anon, authenticated, service_role;
grant select, insert, update on table public.crm_telegram_command_receipts to service_role;
create index crm_telegram_command_receipts_scope_time
  on public.crm_telegram_command_receipts (agency_id, clone_id, created_at desc);
