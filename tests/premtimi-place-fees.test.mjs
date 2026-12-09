// Tariff effective 8 Dec 2026. Supplier totals remain authoritative.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {allowedPremtimiRoute, auditPlaceFees, expectedPlaceFees, modelGroups, domesticLocations} from '../supabase/functions/_shared/premtimi-catalog.mjs';
import {supplierTotal} from '../supabase/functions/_shared/premtimi-sandbox.mjs';

const airport = {id: 1, name: 'Prishtina International Airport', country: 'XK', airport: true, place_fee_same_place_free_from_days: 2};
const city = {id: 2, name: 'Pristina', country: 'XK', airport: false};
const bus = {id: 3, name: 'Prishtina Bus Station', country: 'XK', airport: false};
const tirana = {id: 9, name: 'Tirana', country: 'AL', airport: false};
const other = {id: 4, name: 'Prizren', country: 'XK', airport: false};
const rows = [airport, city, bus, tirana, other];

test('expected place fees follow the agreed table', () => {
  for (const days of [1, 2, 3, 4]) {
    assert.equal(expectedPlaceFees(airport, airport, days), days === 1 ? 20 : 0);
    assert.equal(expectedPlaceFees(airport, city, days), 10);
    assert.equal(expectedPlaceFees(bus, airport, days), 10);
    assert.equal(expectedPlaceFees(city, bus, days), 0);
  }
  for (const days of [5, 6, 30]) {
    assert.equal(expectedPlaceFees(airport, airport, days), 0);
    assert.equal(expectedPlaceFees(airport, city, days), 0);
  }
  assert.equal(expectedPlaceFees(airport, {...airport,id:99}, 2), 20);
  assert.throws(() => expectedPlaceFees(airport, airport, 0), /INVALID_DAYS/);
});

test('Ride24 shows the supplier total unchanged and never adds place fees', () => {
  const model = {code: 'golf', name: 'VW Golf or similar', category: 'compact', transmission: 'manual', photos: []};
  const quote = {border: 'none', offers: [{model: 'golf', available: true, currency: 'EUR', days: 2, total: 113.98,
    breakdown: {rental: 80, kasko: 13.98, place_fees: 20},
    extras: [{code: 'roof_box', price_for_rental: 14}, {code: 'return_to_a_different_location', price_for_rental: 10}]}]};
  const [group] = modelGroups([model], quote);
  assert.equal(group.public_price_total, 113.98);
  assert.equal(group.provider_quote_data.total, 113.98);
  assert.equal(group.provider_quote_data.place_fees, 20);
  assert.deepEqual(group.provider_quote_data.extras.map(e => e.code), ['roof_box'], 'one-way extra removed');
  assert.equal(supplierTotal(quote.offers[0], []), 113.98);
  assert.throws(() => supplierTotal(quote.offers[0], [{code: 'return_to_a_different_location', quantity: 1}]), /INVALID_EXTRA/);
});

test('airport one-way stays closed until sandbox confirmation; city and bus station stay open', () => {
  assert.equal(allowedPremtimiRoute(rows, 1, 1), true, 'same-point airport');
  assert.equal(allowedPremtimiRoute(rows, 2, 3), true);
  assert.equal(allowedPremtimiRoute(rows, 3, 2), true);
  assert.equal(allowedPremtimiRoute(rows, 1, 2), false);
  assert.equal(allowedPremtimiRoute(rows, 3, 1), false);
});

test('after confirmation the flag opens only airport <-> city/bus station, never international or other towns', () => {
  const open = {airportOneWay: true};
  for (const [a, b] of [[1, 2], [2, 1], [1, 3], [3, 1]]) assert.equal(allowedPremtimiRoute(rows, a, b, open), true, a + '>' + b);
  assert.equal(allowedPremtimiRoute(rows, 1, 9, open), false, 'international return');
  assert.equal(allowedPremtimiRoute(rows, 1, 4, open), false, 'unagreed domestic town');
  assert.equal(allowedPremtimiRoute(rows, 2, 4, open), false);
});

// Runs only with a saved place-fee-audit response after the partner confirms
// the rules are live in sandbox: PREMTIMI_PLACE_FEE_AUDIT=<path to JSON>.
const audit = process.env.PREMTIMI_PLACE_FEE_AUDIT;
test('sandbox place-fee audit matches the agreed table', {skip: !audit && 'awaiting partner sandbox confirmation'}, async () => {
  const result = JSON.parse(await readFile(audit, 'utf8'));
  const keys = new Set(result.checks.map(c => JSON.stringify([c.pickup,c.dropoff,c.days])));
  const cityName = result.checks.some(c => c.pickup === 'Pristina') ? 'Pristina' : 'Prishtina City';
  assert.equal(result.checks.length,45);
  for (const days of [1,2,3,4,5]) for (const pickup of [airport.name,cityName,bus.name])
    for (const dropoff of [airport.name,cityName,bus.name]) assert.ok(keys.has(JSON.stringify([pickup,dropoff,days])));
  for (const c of result.checks) {
    assert.equal(c.pass,true);
    assert.ok(c.offers.length);
    for (const offer of c.offers) {
      assert.equal(offer.place_fees,c.expected);
      assert.equal(offer.oneWayExtraOffered,false);
      assert.equal(offer.pass,true);
    }
  }
  assert.equal(result.passed, true);
});

test('tariff evidence checks all available models and reconciles the complete supplier total', () => {
  const offer={model:'a',available:true,days:4,currency:'EUR',total:93.98,extras:[],
    breakdown:{rental:80,kasko:13.98,place_fees:0,border_fee:0}};
  const audit=offers=>auditPlaceFees(offers,airport,airport,4).pass;
  assert.equal(audit([offer]),true);
  assert.equal(audit([]),false);
  assert.equal(audit([{...offer,total:113.98,breakdown:{...offer.breakdown,place_fees:20}}]),false);
  for (const bad of [{days:5},{total:133.98},{extras:undefined},{currency:'USD'},
    {extras:[{code:'return_to_a_different_location'}]}]) assert.equal(audit([offer,{...offer,...bad}]),false);
});


test('Premtimi display mapping preserves supplier IDs, matches Ride24 groups and hides contradictory Polo', () => {
  const models=[['seat-ibiza-manual','standard','manual','A'],['vw-polo-manual','compact','manual','A'],['vw-polo-automatic','compact','manual','A'],['audi-a3-automatic','compact','automatic','B'],['skoda-octavia-automatic','compact','automatic','C'],['vw-passat-b8-automatic','compact','automatic','C'],['vw-jetta-automatic','compact','automatic','C'],['vw-tiguan-automatic','suv','automatic','D'],['audi-a4-b8-automatic','compact','automatic','E'],['vw-touran-automatic','van','automatic','F']];
  const groups=modelGroups(models.map(([code,category,transmission])=>({code,name:code,category,transmission,photos:[]})),null,'live');
  assert.deepEqual(groups.map(g=>g.external_id),models.map(m=>m[0]));
  assert.deepEqual(groups.map(g=>g.class_code),models.map(m=>m[3]));
  assert.equal(groups.find(g=>g.external_id==='vw-polo-automatic').active,false);
  assert.equal(modelGroups([{code:'vw-polo-automatic',name:'Polo',category:'compact',transmission:'automatic',photos:[]}])[0].active,true);
  const locations=domesticLocations(rows);
  assert.deepEqual(locations.map(x=>x.external_id),['1','2','3']);
  assert.deepEqual(locations.map(x=>x.display_name),['Prishtina International Airport (PRN)','Pristina City','Pristina Bus Station']);
  assert.ok(locations.every(x=>x.country==='Kosovo'&&x.city==='Pristina'&&x.region==='Pristina'&&!x.extra_fee&&x.extra_fee_amount===0&&x.return_fee_amount===0));
});
