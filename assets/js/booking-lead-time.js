// Generated mirror of supabase/functions/_shared/booking-lead-time.mjs (keep in sync; tested).
(() => {
"use strict";
// Ride24 minimum booking lead time (hours between "now" and pickup), one rule
// for search-api, create-booking-request, create_checkout_session, WWW
// (assets/js/booking-lead-time.js mirrors this file) and the Android client.
//
// Source of truth: partners.min_booking_lead_hours (0..720).
// When it is NULL the defaults below apply:
//   - local partners (requests the partner accepts within 24 h): 48 h,
//   - Fast Rent a Car (KayFleet): 48 h (unchanged, Cyprus time),
//   - Arvent: 47 h (unchanged, UTC+3),
//   - Caravel: 48 h (measured supplier answer lead_time_too_short, Greece),
//   - any other API partner with instant confirmation: 0 h (no restriction).
// Setting the column overrides the default for that partner only.

const DEFAULT_LOCAL_LEAD_HOURS = 48;
const FAST_PARTNER_ID = "776e8e67-0d41-4349-801c-f48fecfdc1d5";
const ARVENT_PARTNER_ID = "bf29a373-c464-4cec-87a7-c3218ea1ea51";
const CARAVEL_PARTNER_ID = "78721481-7619-44df-a9b7-5faa344b69bb";

const PARTNER_DEFAULTS = Object.freeze({
  [FAST_PARTNER_ID]: { hours: 48, zone: "Asia/Nicosia" },
  [ARVENT_PARTNER_ID]: { hours: 47, zone: "+03:00" },
  [CARAVEL_PARTNER_ID]: { hours: 48, zone: "Europe/Athens" },
});

// IANA zone of the pickup country (wall-clock pickup time); every active country is listed.
const COUNTRY_ZONES = Object.freeze({
  greece: "Europe/Athens", cyprus: "Asia/Nicosia", "north cyprus": "Asia/Famagusta", "northern cyprus": "Asia/Famagusta", turkey: "Europe/Istanbul", türkiye: "Europe/Istanbul",
  kosovo: "Europe/Belgrade", montenegro: "Europe/Podgorica", albania: "Europe/Tirane", croatia: "Europe/Zagreb",
  serbia: "Europe/Belgrade", "bosnia and herzegovina": "Europe/Sarajevo", "north macedonia": "Europe/Skopje",
  bulgaria: "Europe/Sofia", italy: "Europe/Rome", spain: "Europe/Madrid", portugal: "Europe/Lisbon",
  poland: "Europe/Warsaw", egypt: "Africa/Cairo", tanzania: "Africa/Dar_es_Salaam", oman: "Asia/Muscat",
  georgia: "Asia/Tbilisi", jordan: "Asia/Amman", indonesia: "Asia/Makassar", malta: "Europe/Malta",
  morocco: "Africa/Casablanca", zanzibar: "Africa/Dar_es_Salaam",
});
// Unknown country: never assume Warsaw. UTC+14 is the earliest wall clock on
// Earth, so the computed lead is never shorter than the real one (fail-safe).
const UNKNOWN_COUNTRY_ZONE = "Etc/GMT-14";

function zoneForCountry(country) {
  return COUNTRY_ZONES[String(country || "").trim().toLowerCase()] || UNKNOWN_COUNTRY_ZONE;
}

/** Effective lead time in hours for a partner row ({id, provider_type, min_booking_lead_hours}). */
function effectiveLeadHours(partner) {
  const configured = partner?.min_booking_lead_hours;
  if (Number.isInteger(configured) && configured >= 0 && configured <= 720) return configured;
  const known = PARTNER_DEFAULTS[partner?.id];
  if (known) return known.hours;
  return partner?.provider_type === "api" ? 0 : DEFAULT_LOCAL_LEAD_HOURS;
}

function partnerZone(partner, country) {
  return PARTNER_DEFAULTS[partner?.id]?.zone || zoneForCountry(country);
}

function offsetMinutes(zone, ms) {
  if (/^[+-]\d{2}:\d{2}$/.test(zone)) {
    const sign = zone[0] === "-" ? -1 : 1;
    return sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - ms) / 60000);
}

/** Pickup wall time at the location -> epoch ms (NaN for invalid input). */
function pickupEpoch(date, time, zone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) || !/^([01]\d|2[0-3]):[0-5]\d/.test(String(time || ""))) return NaN;
  const wall = Date.parse(`${date}T${String(time).slice(0, 5)}:00Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 10) !== date) return NaN;
  let guess = wall - offsetMinutes(zone, wall) * 60000;
  guess = wall - offsetMinutes(zone, guess) * 60000;
  return guess;
}

/** true when the pickup respects the partner's lead time. */
function leadTimeAllowed(partner, country, date, time, now = Date.now()) {
  const hours = effectiveLeadHours(partner);
  if (hours <= 0) return true;
  const pickup = pickupEpoch(date, time, partnerZone(partner, country));
  return Number.isFinite(pickup) && pickup - now >= hours * 3600000;
}

function leadTimeMessage(hours) {
  return {
    pl: `Rezerwacja u tego partnera wymaga co najmniej ${hours} godzin wyprzedzenia. Wybierz późniejszy termin odbioru lub zapytaj Ride24 o pilny wynajem.`,
    en: `This partner requires at least ${hours} hours' advance booking. Choose a later pickup or ask Ride24 about an urgent rental.`,
  };
}

window.Ride24LeadTime = { effectiveLeadHours, partnerZone, pickupEpoch, leadTimeAllowed, leadTimeMessage, zoneForCountry };
})();
