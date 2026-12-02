-- One common minimum booking lead time per partner (hours before pickup).
-- NULL = Ride24 default: local partners 48 h; Fast 48 h, Arvent 47 h, Caravel 48 h;
-- other (instant-confirmation) API partners 0 h. See _shared/booking-lead-time.mjs.
alter table public.partners
  add column if not exists min_booking_lead_hours integer
  check (min_booking_lead_hours is null or (min_booking_lead_hours between 0 and 720));
comment on column public.partners.min_booking_lead_hours is
  'Minimum hours between booking and pickup; NULL uses the Ride24 default for the partner type.';
