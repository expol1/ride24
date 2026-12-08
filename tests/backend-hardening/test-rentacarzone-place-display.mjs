// Rent a Car Zone only: PL/EN place labels, office vs car delivery, agree-the-place note,
// approved partner contact number. Search results, client booking details and voucher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { RCZ_PLACES, RCZ_CONTACT_PHONE, RCZ_KIND_TEXT, rczLocationInfo } from '../../supabase/functions/_shared/rentacarzone-locations.mjs';
import { RCZ_LOCATION_LABELS } from '../../supabase/functions/_shared/rentacarzone-catalog.mjs';
import { partnerVoucherNotice, appendPartnerVoucherNotice, rczVoucherPlaceDetail, premtimiVoucherBorderDetail }
  from '../../supabase/functions/_shared/partner-voucher-notices.mjs';
const { PDFDocument, rgb } = await import(process.env.PDF_LIB_MODULE || 'pdf-lib');
const fontkit = (await import(process.env.FONTKIT_MODULE || '@pdf-lib/fontkit')).default;
const REGULAR = process.env.VOUCHER_FONT_REGULAR || '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const BOLD = process.env.VOUCHER_FONT_BOLD || '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

const RCZ = '7fe075ea-60b1-44af-8f83-a18cd269e445';
const OTHERS = ['510e5ce5-60e7-4c51-82d5-0308bcf9b446', '78721481-7619-44df-a9b7-5faa344b69bb', 'a2a18fc8-7d80-434c-893e-fb16c3e111f6', null];
const root = new URL('../../', import.meta.url);
const src = p => readFile(new URL(p, root), 'utf8');

async function browserHelper() {
  const ctx = {}; ctx.globalThis = ctx;
  vm.runInNewContext(await src('assets/helper/rentacarzoneLocations.js'), ctx);
  return ctx.Ride24RentACarZoneLocations;
}

// Internal search keys must never change (partner_locations.location_name / bookings.pickup_location).
const KEYS = {ALSANCAK: 'Alsancak – Rent a Car Zone office', ECN: 'Ercan Airport (ECN)', KYRENIA: 'Kyrenia (Girne)',
  NICOSIA: 'Nicosia (Lefkoşa)', FAMAGUSTA: 'Famagusta (Gazimağusa)'};

test('internal ids and matching keys unchanged; one office, four delivery points', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(RCZ_PLACES).map(([c, p]) => [c, p.name])), KEYS);
  assert.deepEqual(Object.fromEntries(Object.entries(RCZ_PLACES).map(([c, p]) => [c, p.service])),
    {ALSANCAK: 'office', ECN: 'airport_delivery', KYRENIA: 'city_delivery', NICOSIA: 'city_delivery', FAMAGUSTA: 'city_delivery'});
  assert.deepEqual(Object.keys(RCZ_LOCATION_LABELS), Object.keys(KEYS));
});

test('PL and EN labels, by code or stored name; unknown -> null', () => {
  const expected = {
    ALSANCAK: ['Alsancak – biuro Rent a Car Zone', 'Alsancak – Rent a Car Zone office'],
    ECN: ['Lotnisko Ercan (ECN) – podstawienie auta', 'Ercan Airport (ECN) – car delivery'],
    KYRENIA: ['Kyrenia (Girne) – dostawa na terenie miasta', 'Kyrenia (Girne) – delivery within the city'],
    NICOSIA: ['Nikozja (Lefkoşa) – dostawa na terenie miasta', 'Nicosia (Lefkoşa) – delivery within the city'],
    FAMAGUSTA: ['Famagusta (Gazimağusa) – dostawa na terenie miasta', 'Famagusta (Gazimağusa) – delivery within the city'],
  };
  for (const [code, [pl, en]] of Object.entries(expected)) {
    for (const key of [code, KEYS[code], KEYS[code].toUpperCase(), ' ' + code.toLowerCase() + ' ']) {
      const i = rczLocationInfo(key);
      assert.deepEqual([i.code, i.pl, i.en, i.location_name], [code, pl, en, KEYS[code]], key);
    }
  }
  for (const key of [null, undefined, '', 'Larnaca Airport (LCA)', 'Prishtina', '__proto__', 'toString']) assert.equal(rczLocationInfo(key), null, String(key));
});

test('office vs delivery: only delivery points ask to agree the place; office note never says delivery', () => {
  for (const code of ['ECN', 'KYRENIA', 'NICOSIA', 'FAMAGUSTA']) {
    const i = rczLocationInfo(code);
    assert.equal(i.delivery, true);
    assert.match(i.note_pl, /uzgodnij z Rent a Car Zone/); assert.match(i.note_en, /Agree .* with Rent a Car Zone/);
  }
  const office = rczLocationInfo('ALSANCAK');
  assert.equal(office.delivery, false);
  assert.doesNotMatch(office.note_pl + office.note_en, /dostaw|deliver|uzgodnij|agree/i);
});

test('approved contact number: used when the API gives none, never presented as an office number', () => {
  assert.equal(RCZ_CONTACT_PHONE, '+90 533 885 55 33');
  for (const code of Object.keys(KEYS)) {
    assert.deepEqual([rczLocationInfo(code).phone, rczLocationInfo(code).phone_source], [RCZ_CONTACT_PHONE, 'partner']);
  }
  assert.deepEqual([rczLocationInfo('ECN', '+90 392 000 00 00').phone, rczLocationInfo('ECN', '+90 392 000 00 00').phone_source],
    ['+90 392 000 00 00', 'location'], 'a number reported by the API for the place wins');
  assert.equal(rczLocationInfo('ECN', '   ').phone, RCZ_CONTACT_PHONE);
  assert.deepEqual(RCZ_KIND_TEXT.phone, {pl: 'Kontakt i numer alarmowy Rent a Car Zone', en: 'Rent a Car Zone contact and emergency number'});
  assert.doesNotMatch(RCZ_KIND_TEXT.phone.pl + RCZ_KIND_TEXT.phone.en, /biur|office/i);
});

test('browser helper mirrors the server data exactly', async () => {
  const h = await browserHelper();
  assert.equal(h.CONTACT_PHONE, RCZ_CONTACT_PHONE);
  assert.equal(h.PARTNER_ID, RCZ);
  assert.deepEqual(JSON.parse(JSON.stringify(h.KIND)), JSON.parse(JSON.stringify(RCZ_KIND_TEXT)));
  for (const [code, p] of Object.entries(RCZ_PLACES)) {
    const b = h.PLACES[code];
    assert.deepEqual([b.name, b.service, b.pl, b.en, b.note_pl, b.note_en], [p.name, p.service, p.pl, p.en, p.note_pl, p.note_en], code);
  }
  assert.deepEqual(Object.keys(h.PLACES), Object.keys(RCZ_PLACES));
});

test('booking details (PL/EN): labels only for Rent a Car Zone bookings; other partners keep the stored text', async () => {
  const h = await browserHelper();
  assert.equal(h.displayName(RCZ, 'Nicosia (Lefkoşa)', 'pl'), 'Nikozja (Lefkoşa) – dostawa na terenie miasta');
  assert.equal(h.displayName(RCZ, 'Nicosia (Lefkoşa)', 'en'), 'Nicosia (Lefkoşa) – delivery within the city');
  assert.equal(h.displayName(RCZ, 'Ercan Airport (ECN)', 'pl'), 'Lotnisko Ercan (ECN) – podstawienie auta');
  assert.equal(h.displayName(RCZ, 'Somewhere else', 'pl'), 'Somewhere else', 'unknown place unchanged');
  for (const other of OTHERS) {
    assert.equal(h.displayName(other, 'Ercan Airport (ECN)', 'pl'), 'Ercan Airport (ECN)', String(other));
    assert.equal(h.detailText(other, 'Ercan Airport (ECN)', 'en'), '', String(other));
  }
  assert.equal(h.detailText(RCZ, 'Kyrenia (Girne)', 'pl'),
    'Dostawa samochodu – Samochód zostanie dostarczony na terenie miasta. Miejsce odbioru i zwrotu uzgodnij z Rent a Car Zone. Kontakt i numer alarmowy Rent a Car Zone: +90 533 885 55 33.');
  assert.equal(h.detailText(RCZ, 'Alsancak – Rent a Car Zone office', 'en'),
    'Rental office – Pick-up and return at the Rent a Car Zone office. Rent a Car Zone contact and emergency number: +90 533 885 55 33.');
});

test('search card (PL/EN): office and delivery are visibly different, local partner only, contact after booking, text escaped', async () => {
  const h = await browserHelper();
  const delivery = h.cardHtml(rczLocationInfo('FAMAGUSTA'), 'pl');
  assert.match(delivery, /r24-rcz-kind--delivery">Dostawa samochodu</);
  assert.match(delivery, /Famagusta \(Gazimağusa\) – dostawa na terenie miasta/);
  assert.match(delivery, /Miejsce odbioru i zwrotu uzgodnisz z lokalnym partnerem po rezerwacji\./);
  assert.match(delivery, /Dane kontaktowe lokalnego partnera otrzymasz po rezerwacji\./);
  const office = h.cardHtml(rczLocationInfo('ALSANCAK'), 'en');
  assert.match(office, /r24-rcz-kind--office">Rental office</);
  assert.match(office, /Alsancak – local partner office/);
  assert.match(office, /You will receive the local partner&#39;s contact details after booking\./);
  assert.doesNotMatch(office, /delivery/i);
  // Before booking: no partner name, phone number or tel: link on any public card (PL/EN).
  for (const code of ['ALSANCAK', 'ECN', 'KYRENIA', 'NICOSIA', 'FAMAGUSTA']) {
    for (const lang of ['pl', 'en']) {
      const card = h.cardHtml(rczLocationInfo(code), lang);
      assert.doesNotMatch(card, /Rent a Car Zone|tel:|\+90|533/, code + ' ' + lang);
      assert.ok(h.publicLabel(rczLocationInfo(code), lang).length > 0);
      assert.doesNotMatch(h.publicLabel(rczLocationInfo(code), lang), /Rent a Car Zone/);
    }
  }
  assert.equal(h.publicLabel({code: 'UNKNOWN', pl: 'X – Rent a Car Zone', en: 'X – Rent a Car Zone'}, 'pl'), 'Miejsce lokalnego partnera');
  assert.equal(h.cardHtml(null, 'pl'), '');
  const hostile = h.cardHtml({...rczLocationInfo('ECN'), service: '"><img src=x onerror=alert(1)>'}, 'en');
  assert.doesNotMatch(hostile, /<img/);
});

test('voucher notice page (PL/EN): place, office/delivery, agree-the-place note and contact number', () => {
  const b = {partner_id: RCZ, pickupLocation: {location_name: 'Ercan Airport (ECN)', display_name: 'Ercan Airport (ECN)'},
    dropoffLocation: {location_name: 'Nicosia (Lefkoşa)'}};
  assert.equal(rczVoucherPlaceDetail(b, 'en'),
    'Pick-up: Ercan Airport (ECN) – car delivery (Car delivery). Return: Nicosia (Lefkoşa) – delivery within the city (Car delivery). '
    + 'The car is delivered to Ercan Airport. Agree the exact hand-over point with Rent a Car Zone. '
    + 'The car is delivered within the city. Agree the pick-up and return point with Rent a Car Zone. '
    + 'Rent a Car Zone contact and emergency number: +90 533 885 55 33.');
  assert.equal(rczVoucherPlaceDetail({partner_id: RCZ, pickup_location: 'Alsancak – Rent a Car Zone office'}, 'pl'),
    'Miejsce odbioru: Alsancak – biuro Rent a Car Zone (Biuro wypożyczalni). Miejsce zwrotu: Alsancak – biuro Rent a Car Zone (Biuro wypożyczalni). '
    + 'Odbiór i zwrot w biurze Rent a Car Zone. Kontakt i numer alarmowy Rent a Car Zone: +90 533 885 55 33.');
  for (const other of OTHERS) assert.equal(rczVoucherPlaceDetail({...b, partner_id: other}, 'en'), '', String(other));
  assert.equal(rczVoucherPlaceDetail({partner_id: RCZ, pickup_location: 'Unknown'}, 'en'), '', 'unknown place: no invented text');
  assert.equal(premtimiVoucherBorderDetail(b, 'en'), '', 'Premtimi detail untouched for RCZ');
  assert.match(partnerVoucherNotice(RCZ).en.body, /passport or ID card at pick-up\.$/, 'no "desk" for delivery points');
});

for (const lang of ['en', 'pl']) {
  test(`voucher PDF (${lang.toUpperCase()}): Rent a Car Zone notice page renders the place block within bounds`, async () => {
    const pdfDoc = await PDFDocument.create(); pdfDoc.registerFontkit(fontkit);
    const font = await pdfDoc.embedFont(await readFile(REGULAR), {subset: true});
    const bold = await pdfDoc.embedFont(await readFile(BOLD), {subset: true});
    const drawn = [];
    const watch = (p, index) => { const text = p.drawText.bind(p);
      p.drawText = (t, o) => { drawn.push({page: index(), text: t});
        assert.ok(o.y >= 30 && o.y <= 760, `${t} outside vertical bounds`);
        assert.ok(o.x >= 40 && o.x + o.font.widthOfTextAtSize(t, o.size) <= 560.1, `${t} outside width`); text(t, o); }; return p; };
    const first = watch(pdfDoc.addPage([600, 800]), () => 0);
    const realAdd = pdfDoc.addPage.bind(pdfDoc);
    pdfDoc.addPage = size => { const p = realAdd(size); const i = pdfDoc.getPageCount() - 1; return watch(p, () => i); };
    const booking = {partner_id: RCZ, reservation_code: 'R24-RCZ-TEST1', pickupLocation: {location_name: 'Famagusta (Gazimağusa)'},
      dropoffLocation: {location_name: 'Ercan Airport (ECN)'}};
    assert.ok(appendPartnerVoucherNotice({pdfDoc, firstPage: first, font, bold, rgb, booking}));
    const text = drawn.filter(d => d.page === 1).map(d => d.text).join(' ').replace(/\s+/g, ' ');
    const detail = rczVoucherPlaceDetail(booking, lang);
    assert.ok(text.includes(detail), 'place block rendered verbatim');
    assert.ok(text.includes(lang === 'pl' ? 'Famagusta (Gazimağusa) – dostawa na terenie miasta' : 'Famagusta (Gazimağusa) – delivery within the city'));
    assert.ok(text.includes('+90 533 885 55 33'));
    await pdfDoc.save();
  });
}

test('wiring: search-api, results, client panel and voucher change only Rent a Car Zone', async () => {
  const search = await src('supabase/functions/search-api/index.ts');
  assert.match(search, /if \(pickupLocation\.partner_id === "7fe075ea-60b1-44af-8f83-a18cd269e445"\) \{\s*const \{ rczLocationInfo \}/);
  assert.match(search, /\.\.\.\(rentACarZoneLocation \? \{ rentacarzone_location: rentACarZoneLocation \} : \{\}\)/);
  assert.match(search, /location_name: location\.location_name,/, 'returned location names unchanged');
  const results = await src('results.html');
  assert.match(results, /<script src="assets\/helper\/rentacarzoneLocations\.js\?v=/);
  assert.match(results, /isPartner\(car\.partners && car\.partners\.id\)/);
  assert.match(results, /const contactBadgeHtml = window\.Ride24LocationContact\.showForPickup\(car, loc\) && !rczPlaceHtml/,
    'generic contact chip unchanged for every other partner (rczPlaceHtml is "" for them)');
  assert.match(results, /: rczPlaceHtml;/);
  const client = await src('klient.html');
  assert.match(client, /<script src="assets\/helper\/rentacarzoneLocations\.js\?v=/);
  assert.match(client, /displayName\(booking && booking\.partner_id, storedName, lang\)/);
  // Guarded: code extracted without the helper (tests, partial pages) keeps the stored text.
  assert.equal((client.match(/\(typeof rczPlaceName === "function" \? rczPlaceName : \(b, n\) => n\)\(booking,booking\.(pickup|return)_location/g) || []).length, 6);
  assert.match(client, /function rczPlaceName\(booking, storedName, en\) \{/);
  assert.match(client, /detailText\(booking\.partner_id,booking\.pickup_location,/);
  const voucher = await src('supabase/functions/generate-voucher/index.ts');
  assert.match(voucher, /const isRentACarZone = booking\.partner_id === "7fe075ea-60b1-44af-8f83-a18cd269e445";/);
  assert.match(voucher, /booking\.partner\.phone \|\| \(isRentACarZone \? RCZ_CONTACT_PHONE : booking\.partner\.phone\)/);
  assert.match(voucher, /booking\.partner\.emergency_phone \|\| \(isRentACarZone \? RCZ_CONTACT_PHONE : booking\.partner\.emergency_phone\)/);
  const notices = await src('supabase/functions/_shared/partner-voucher-notices.mjs');
  assert.match(notices, /premtimiVoucherBorderDetail\(booking,lang\)\|\|rczVoucherPlaceDetail\(booking,lang\)/);
});
