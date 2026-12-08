// Rent a Car Zone only: the partner-confirmed place list (Cristian, 8.12.2026).
// ONE physical office (Alsancak); every other place is delivery and collection of
// the car. `name` is the internal search key stored in partner_locations.location_name
// and bookings.pickup_location: never change it (location matching depends on it).
// pl/en are display labels only. Mirrored for the browser in
// assets/helper/rentacarzoneLocations.js (a test keeps both identical).

// Approved partner contact and emergency number. Used only when the API gives no
// number for the place; never presented as the number of a separate office.
export const RCZ_CONTACT_PHONE = '+90 533 885 55 33';

const DELIVERY_CITY = {
  note_pl: 'Samochód zostanie dostarczony na terenie miasta. Miejsce odbioru i zwrotu uzgodnij z Rent a Car Zone.',
  note_en: 'The car is delivered within the city. Agree the pick-up and return point with Rent a Car Zone.',
};

export const RCZ_PLACES = Object.freeze({
  ALSANCAK: Object.freeze({name: 'Alsancak – Rent a Car Zone office', city: 'Alsancak', region: 'Kyrenia (Girne)', type: 'office', service: 'office',
    pl: 'Alsancak – biuro Rent a Car Zone', en: 'Alsancak – Rent a Car Zone office',
    note_pl: 'Odbiór i zwrot w biurze Rent a Car Zone.', note_en: 'Pick-up and return at the Rent a Car Zone office.'}),
  ECN: Object.freeze({name: 'Ercan Airport (ECN)', city: 'Nicosia', region: 'Nicosia (Lefkoşa)', type: 'airport', iata: 'ECN', service: 'airport_delivery',
    pl: 'Lotnisko Ercan (ECN) – podstawienie auta', en: 'Ercan Airport (ECN) – car delivery',
    note_pl: 'Samochód zostanie podstawiony na lotnisko Ercan. Dokładne miejsce przekazania uzgodnij z Rent a Car Zone.',
    note_en: 'The car is delivered to Ercan Airport. Agree the exact hand-over point with Rent a Car Zone.'}),
  KYRENIA: Object.freeze({name: 'Kyrenia (Girne)', city: 'Kyrenia', region: 'Kyrenia (Girne)', type: 'city', service: 'city_delivery',
    pl: 'Kyrenia (Girne) – dostawa na terenie miasta', en: 'Kyrenia (Girne) – delivery within the city', ...DELIVERY_CITY}),
  NICOSIA: Object.freeze({name: 'Nicosia (Lefkoşa)', city: 'Nicosia', region: 'Nicosia (Lefkoşa)', type: 'city', service: 'city_delivery',
    pl: 'Nikozja (Lefkoşa) – dostawa na terenie miasta', en: 'Nicosia (Lefkoşa) – delivery within the city', ...DELIVERY_CITY}),
  FAMAGUSTA: Object.freeze({name: 'Famagusta (Gazimağusa)', city: 'Famagusta', region: 'Famagusta (Gazimağusa)', type: 'city', service: 'city_delivery',
    pl: 'Famagusta (Gazimağusa) – dostawa na terenie miasta', en: 'Famagusta (Gazimağusa) – delivery within the city', ...DELIVERY_CITY}),
});

export const RCZ_KIND_TEXT = Object.freeze({
  office: Object.freeze({pl: 'Biuro wypożyczalni', en: 'Rental office'}),
  delivery: Object.freeze({pl: 'Dostawa samochodu', en: 'Car delivery'}),
  phone: Object.freeze({pl: 'Kontakt i numer alarmowy Rent a Car Zone', en: 'Rent a Car Zone contact and emergency number'}),
});

const norm = v => String(v ?? '').trim().toLowerCase();

// Display data for one place, by partner code (ECN) or internal name
// ("Ercan Airport (ECN)"). Unknown places: null (callers keep the stored text).
// `phone` = the place's own API number when given, else the partner contact number.
export function rczLocationInfo(codeOrName, apiPhone = null) {
  const key = norm(codeOrName);
  if (!key) return null;
  const entry = Object.entries(RCZ_PLACES).find(([code, p]) => norm(code) === key || norm(p.name) === key);
  if (!entry) return null;
  const [code, p] = entry;
  const own = typeof apiPhone === 'string' && apiPhone.trim() ? apiPhone.trim().slice(0, 40) : null;
  return {code, location_name: p.name, service: p.service, delivery: p.service !== 'office',
    pl: p.pl, en: p.en, note_pl: p.note_pl, note_en: p.note_en,
    phone: own ?? RCZ_CONTACT_PHONE, phone_source: own ? 'location' : 'partner'};
}
