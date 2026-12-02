-- Minimal dependencies of the Ride24 API payment migration, synthetic local stack only.
create type public.booking_status as enum
  ('pending','awaiting_payment','accepted','paid','cancelled','expired','payment_expired','rejected');
create table public.bookings (
  id uuid primary key, provider_type text, status public.booking_status, stripe_session_id text,
  online_payment_pln numeric, cancelled_at timestamptz, api_booking_reference text,
  payment_intent_id text, api_status text, partner_response_deadline timestamptz,
  payment_deadline timestamptz, expires_at timestamptz, manual_review boolean, api_response jsonb
);
create table public.payments (
  id bigserial primary key, booking_id uuid, stripe_session_id text,
  amount numeric, currency text, status text, provider text
);
alter table public.bookings enable row level security;
alter table public.payments enable row level security;
