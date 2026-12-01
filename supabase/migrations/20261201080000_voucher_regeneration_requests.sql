-- Single-use, short-lived authorisation to re-render an EXISTING voucher PDF
-- (generate-voucher { booking_id, regeneration_token }). Only the token hash is
-- stored. No policies: only the service role / database owner can create or
-- read requests. Regeneration never creates a voucher, never changes booking
-- or voucher status and never queues a confirmation e-mail.

create table if not exists public.voucher_regeneration_requests (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  reason text not null check (length(btrim(reason)) between 5 and 500),
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes',
  consumed_at timestamptz,
  unique (token_hash)
);

alter table public.voucher_regeneration_requests enable row level security;
revoke all on public.voucher_regeneration_requests from anon, authenticated;

create index if not exists voucher_regeneration_requests_booking_idx
  on public.voucher_regeneration_requests (booking_id, requested_at desc);
