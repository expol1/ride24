-- Relations consumed by the existing voucher Edge function in PostgREST.
create table profiles(id uuid primary key, name text, email text, phone text);
create table partners(id uuid primary key, api_provider text, company_name text, phone text, emergency_phone text, currency text);
create table car_classes(id uuid primary key, class_code text);
create table partner_locations(id uuid primary key, location_name text, display_name text);
alter table bookings
  add column client_id uuid constraint fk_client references profiles,
  add column partner_id uuid references partners,
  add column car_class_id uuid references car_classes,
  add column pickup_location_id uuid references partner_locations,
  add column dropoff_location_id uuid references partner_locations,
  add column api_quote_id uuid, add column main_driver_name text, add column add_driver_name text, add column stripe_currency text,
  add column stripe_amount_cents bigint, add column caravel_stripe_payment_confirmed_at timestamptz,
  add column caravel_supplier_dispatch_claimed_at timestamptz, add column caravel_supplier_quote_id text,
  add column caravel_supplier_id text, add column caravel_terms_document_id text,
  add column caravel_terms_content_hash text, add column caravel_terms_language text,
  add column terms_accepted boolean, add column terms_accepted_at timestamptz,
  add column reservation_code text, add column start_date date, add column end_date date,
  add column pickup_time time, add column return_time time, add column pickup_location text,
  add column return_location text, add column deposit_snapshot numeric, add column mileage_limit_snapshot int,
  add column driver_included_snapshot boolean, add column driver_hours_snapshot text,
  add column pricing_items_snapshot jsonb, add column pickup_payment_partner_currency numeric,
  add column partner_currency text;
create table vouchers(id uuid primary key default gen_random_uuid(), booking_id uuid unique references bookings,
  status text, reservation_code text, pdf_path text);
create table email_logs(booking_id uuid references bookings, type text, status text, unique(booking_id,type));
alter table profiles enable row level security;
alter table partners enable row level security;
alter table car_classes enable row level security;
alter table partner_locations enable row level security;
alter table vouchers enable row level security;
alter table email_logs enable row level security;
grant all on profiles,partners,car_classes,partner_locations,bookings,payments,vouchers,email_logs to service_role;
