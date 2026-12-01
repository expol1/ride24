// Voucher page 2 = only extras/services actually booked, for every partner type.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { appendVoucherExtras, voucherBookedServices } from '../../supabase/functions/_shared/voucher-booking-items.mjs';
import { calculateBookingItems } from '../../supabase/functions/_shared/booking-items.mjs';
import { kayfleetSnapshot } from '../../supabase/functions/_shared/kayfleet-pricing.mjs';
import { arventOptionsSnapshot } from '../../supabase/functions/_shared/arvent-extras-pricing.mjs';
import { caravelVoucherPricing } from '../../supabase/functions/_shared/caravel-voucher-pricing.mjs';
const {PDFDocument,rgb}=await import(process.env.PDF_LIB_MODULE || 'pdf-lib');
const fontkit=(await import(process.env.FONTKIT_MODULE || '@pdf-lib/fontkit')).default;

async function render(snapshot){
  const pdfDoc=await PDFDocument.create();pdfDoc.registerFontkit(fontkit);
  const font=await pdfDoc.embedFont(await readFile('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),{subset:true});
  const bold=await pdfDoc.embedFont(await readFile('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'),{subset:true});
  pdfDoc.addPage([600,800]);
  const texts=[];const real=pdfDoc.addPage.bind(pdfDoc);
  pdfDoc.addPage=(size)=>{const p=real(size);const d=p.drawText.bind(p);p.drawText=(t,o)=>{texts.push(t);
    assert.ok(o.y>=30&&o.y<=760);assert.ok(o.x+o.font.widthOfTextAtSize(t,o.size)<=560.1,t);d(t,o);};return p;};
  appendVoucherExtras({pdfDoc,font,bold,rgb,booking:{reservation_code:'R24-TEST01',pricing_items_snapshot:snapshot}});
  return {pages:pdfDoc.getPageCount(),texts};
}
const TITLE='BOOKED EXTRAS & SERVICES / ZAMÓWIONE DODATKI I USŁUGI';
const forbidden=/Car rental|Wynajem samochodu|PAYMENT DETAILS|Do zapłaty|Paid online|Total|Łącznie|Full insurance|Ride24 full insurance|Airport TAX|Road TAX|Young driver/;

const local={rental:{base_total:200,final_total:250},pickup:{id:'p',name:'Tirana Airport (TIA)',amount:0},dropoff:{id:'d',name:'Tirana Airport (TIA)',amount:0},days:5,marginPercent:20,loyaltyPercent:0,currency:'EUR',exchangeRate:4.3};

test('local partner without extras: one page only', async()=>{
  const snap=calculateBookingItems(local);
  assert.deepEqual(voucherBookedServices(snap),[]);
  assert.equal((await render(snap)).pages,1);
  assert.equal((await render(null)).pages,1);
});

test('local partner: extras (incl. free), quantity, per-day, delivery, other-location return, out-of-hours', async()=>{
  const catalog=[{id:'s',code:'child_seat',amount:3,billing:'day',active:true,max_quantity:2},
    {id:'f',code:'custom',name_en:'Phone holder',name_pl:'Uchwyt na telefon',amount:0,billing:'rental',active:true,max_quantity:1},
    {id:'a',code:'additional_driver',amount:10,billing:'rental',active:true,max_quantity:1}];
  const snap=calculateBookingItems({...local,catalog,selections:[{id:'s',quantity:2},{id:'f',quantity:1},{id:'a',quantity:1}],
    pickup:{id:'p',name:'Hotel Rogner, Tirana',amount:15},dropoff:{id:'d',name:'Durrës Port',amount:30},
    pickupTime:'23:30',returnTime:'10:00',
    timeRules:[{id:'t',active:true,applies_to:'pickup',starts_at:'22:00',ends_at:'06:00',amount:20}]});
  const {pages,texts}=await render(snap);
  assert.equal(pages,2);assert.ok(texts.includes(TITLE));
  const body=texts.join('\n');
  assert.match(body,/Child seat x 2 x 5 days \/ Fotelik dziecięcy x 2 x 5 dni/);
  assert.match(body,/Phone holder \/ Uchwyt na telefon/);
  assert.match(body,/Additional driver \/ Dodatkowy kierowca/);
  assert.match(body,/Pickup \/ Odbiór/);assert.match(body,/Hotel Rogner/);
  assert.match(body,/Return \/ Zwrot/);assert.match(body,/Durrës Port/);
  assert.match(body,/Out-of-hours pickup/);
  assert.ok(texts.includes('0.00 EUR'),'free extra listed with 0.00');
  assert.ok(texts.includes('36.00 EUR'),'2 seats x 5 days x 3 EUR + 20% = 36.00');
  assert.doesNotMatch(body,forbidden);
});

test('AVIA (Renteon): real R24-912461 items -> ordered extras only; R24-B4FD0B -> one page', async()=>{
  const it=(o)=>({days:1,billing:'rental',quantity:1,included_in_price:false,partner_cents:o.customer_cents,...o});
  const items=[it({kind:'rental',id:'r',name_en:'Car rental',name_pl:'Wynajem',customer_cents:10000}),
    it({kind:'extra',id:'489',provider_service_id:'489',name_en:'Baby seat (0–9 kg)',name_pl:'Fotelik niemowlęcy (0–9 kg)',customer_cents:4125}),
    it({kind:'extra',id:'490',provider_service_id:'490',name_en:'Child seat (9–18 kg)',name_pl:'Fotelik dziecięcy (9–18 kg)',quantity:2,customer_cents:8250}),
    it({kind:'extra',id:'485',provider_service_id:'485',name_en:'Cross-border travel',name_pl:'Wyjazd za granicę',customer_cents:8800}),
    it({kind:'time_fee',id:'2812',provider_service_id:'2812',name_en:'Airport TAX',name_pl:'Airport TAX',customer_cents:0}),
    it({kind:'time_fee',id:'2813',provider_service_id:'2813',name_en:'Road TAX',name_pl:'Road TAX',customer_cents:0}),
    it({kind:'extra',id:'22142',provider_service_id:'22142',name_en:'Ride24 full insurance - Mini',name_pl:'Ride24 full insurance - Mini',customer_cents:0,included_in_price:true})];
  const sum=items.reduce((n,x)=>n+x.customer_cents,0);
  const snap={version:2,currency:'EUR',items,partner_cents:sum,gross_cents:sum,total_cents:sum,loyalty_discount_cents:0,online_pln_cents:100};
  const {pages,texts}=await render(snap);
  assert.equal(pages,2);
  const body=texts.join('\n');
  assert.match(body,/Child seat \(9–18 kg\) x 2/);assert.match(body,/Baby seat/);assert.match(body,/Cross-border travel/);
  assert.doesNotMatch(body,forbidden);
  const noExtras={...snap,items:[items[0],items[4],items[5],items[6]],partner_cents:10000,gross_cents:10000,total_cents:10000};
  assert.equal((await render(noExtras)).pages,1);
});

const kq=(o={})=>({requested_full_insurance:true,rental_total:100,insurance_fee:40,delivery_fee:0,equipment_fee:0,additional_driver_fee:0,deposit_amount:0,insurance_excess:0,
  currency:'EUR',quote_reference:'q',quote_expires_at:new Date(Date.now()+600000).toISOString(),days:3,
  extras:{car_seat_qty:0,booster_seat_qty:0,additional_drivers:0},...o,
  grand_total:o.grand_total??(100+40+(o.delivery_fee||0)+(o.equipment_fee||0)+(o.additional_driver_fee||0))});
test('FAST/KayFleet: included full insurance is never an extra; booked services listed', async()=>{
  const ctx={marginPercent:15,loyaltyPercent:0,exchangeRate:4.3};
  assert.equal((await render(kayfleetSnapshot(kq(),ctx))).pages,1,'R24-1F6A28 case: insurance only');
  const {pages,texts}=await render(kayfleetSnapshot(kq({delivery_fee:20,equipment_fee:10,additional_driver_fee:15,
    extras:{car_seat_qty:1,booster_seat_qty:0,additional_drivers:1}}),ctx));
  assert.equal(pages,2);const body=texts.join('\n');
  assert.match(body,/Delivery and collection/);assert.match(body,/Child seats and boosters/);assert.match(body,/Additional driver/);
  assert.doesNotMatch(body,forbidden);
});

test('Arvent: without extras one page; with paid and free extras listed', async()=>{
  const base={rentalCents:12000,ride24FeeCents:1500,days:3,loyaltyPercent:0,nbpRate:4.3};
  assert.equal((await render(arventOptionsSnapshot({...base,extraQuote:{items:[],total_cents:0}}))).pages,1);
  const extraQuote={items:[{code:'2',kind:'additional_driver',name:'Ek Sürücü',quantity:1,days:3,billing:'day',total_cents:1200},
    {code:'6',kind:'other',name:'Baby seat',quantity:1,days:1,billing:'rental',total_cents:0}],total_cents:1200};
  const {pages,texts}=await render(arventOptionsSnapshot({...base,extraQuote}));
  assert.equal(pages,2);const body=texts.join('\n');
  assert.match(body,/Additional driver x 3 days \/ Dodatkowy kierowca x 3 dni/);assert.match(body,/Baby seat/);
  assert.ok(texts.includes('12.00 EUR')&&texts.includes('0.00 EUR'));
  assert.doesNotMatch(body,forbidden);
});

test('Caravel: one-way/out-of-hours/delivery and extras listed; driver-age surcharge and premium rental not', async()=>{
  const CARAVEL='78721481-7619-44df-a9b7-5faa344b69bb';
  const mk=(fees,extras)=>{const f=fees.reduce((n,x)=>n+x.amount_minor,0),e=extras.reduce((n,x)=>n+x.amount_minor,0);const total=20000+f+e;
    return caravelVoucherPricing({id:'b',partner_id:CARAVEL,api_quote_id:'q',partner_currency:'EUR',caravel_supplier_quote_id:'s',online_payment_pln:50,pickup_payment_partner_currency:total/100},
      {id:'q',partner_id:CARAVEL,booking_id:'b',currency:'EUR',external_quote_reference:'s',commission_total:20,final_total:total/100+20,partner_net_total:total/100,
       raw_response:{provider_quote_data:{provider:'caravel',payment_model:'pay_on_arrival',price_breakdown:{version:1,currency:'EUR',rental_minor:20000,
       mandatory_fees_minor:f,extras_minor:e,total_minor:total,fees,extras}}}});};
  assert.equal((await render(mk([{type:'young_driver',label:'Young driver',amount_minor:3000}],[]))).pages,1);
  const {pages,texts}=await render(mk([{type:'young_driver',label:'Young driver',amount_minor:3000},{type:'one_way',label:'One way',amount_minor:5000},
    {type:'out_of_hours',label:'OOH',amount_minor:2500}],[{name_pl:'Fotelik',name_en:'Child seat',quantity:2,amount_minor:1800}]));
  assert.equal(pages,2);const body=texts.join('\n');
  assert.match(body,/One-way return/);assert.match(body,/Out-of-hours service/);assert.match(body,/Child seat x 2/);
  assert.doesNotMatch(body,forbidden);assert.doesNotMatch(body,/Premium protection/);
});

test('generate-voucher: page-1 note replaced, page 1 otherwise unchanged', async()=>{
  const src=await readFile(new URL('../../supabase/functions/generate-voucher/index.ts',import.meta.url),'utf8');
  assert.doesNotMatch(src,/Price breakdown on following pages|Rozpiska ceny na kolejnych stronach/);
  assert.match(src,/Booked extras & services on page 2 \/ Zamówione dodatki i usługi na stronie 2/);
  for(const s of ['RENTAL VOUCHER / VOUCHER','Res / Nr:','Supplier ref / Nr wypożyczalni:','CLIENT DETAILS / DANE KLIENTA',
    'PAYMENT SUMMARY / PODSUMOWANIE PŁATNOŚCI','RENTAL PARTNER / WYPOŻYCZALNIA','Verify this reservation online','page.drawImage(qrImage'])
    assert.ok(src.includes(s),s);
  assert.match(src,/supplier_display_reference/);
});

// --- AVIA: real Renteon service model -> providerPricingSnapshot -> voucher ---
import { providerPricingSnapshot } from '../../supabase/functions/_shared/provider-services.mjs';
import { kayfleetVoucherPricing } from '../../supabase/functions/_shared/voucher-supplier-reference.mjs';
const svc=(id,Code,name,amount,{mand=false,qty=1,included=false,add}={})=>({ServiceId:id,Code,Name:name,AdditionalName:add??name,IsRent:Code==='CAR-RENT',
  IsMandatory:mand,IsSelected:true,Quantity:qty,Prepaid:false,
  ServicePrice:{Currency:'EUR',Amount:amount,AmountTotal:amount,IncludedInPriceUnlimited:included}});
const aviaModel=(services)=>({Currency:'EUR',Services:services,Total:services.reduce((n,s)=>n+s.ServicePrice.AmountTotal,0)});
const aviaSnap=(services)=>providerPricingSnapshot(aviaModel(services),{marginPercent:10,loyaltyPercent:0,exchangeRate:4.3,days:4});
const taxes=[svc(2812,'UNSPECIFIED','Airport TAX',0,{mand:true}),svc(2813,'UNSPECIFIED','Road TAX',0,{mand:true}),
  svc(22142,'UNSPECIFIED','Ride24 full insurance - Mini',0,{included:true})];

test('AVIA: taxes, driver-age fee and included insurance only -> one page', async()=>{
  const snap=aviaSnap([svc(1,'CAR-RENT','Car rental',200,{mand:true}),...taxes,svc(9,'FEE-DRIVERAGE','Driver age fee (YDF)',30,{mand:true})]);
  assert.deepEqual(voucherBookedServices(snap),[]);
  assert.equal((await render(snap)).pages,1);
});

test('AVIA: out-of-hours pickup/return and mandatory-flagged additional driver shown, taxes skipped', async()=>{
  const snap=aviaSnap([svc(1,'CAR-RENT','Car rental',200,{mand:true}),...taxes,
    svc(7,'FEE-OOH','Out of hours',25,{mand:true,add:'Out of hours pickup'}),
    svc(8,'FEE-OOH','Out of hours',25,{mand:true,add:'Out of hours drop-off'}),
    svc(5,'ADD-DRIVER','Additional driver',35,{mand:true}),
    svc(6,'EQ-BOOSTER','Baby booster',12,{qty:2}),
    svc(9,'FEE-DRIVERAGE','Driver age fee (YDF)',30,{mand:true})]);
  const {pages,texts}=await render(snap);
  assert.equal(pages,2);const body=texts.join('\n');
  assert.match(body,/Out-of-hours pickup \/ Odbiór poza godzinami pracy/);
  assert.match(body,/Out-of-hours return \/ Zwrot poza godzinami pracy/);
  assert.match(body,/Additional driver \/ Dodatkowy kierowca/);
  assert.match(body,/Booster seat x 2/);
  assert.ok(texts.includes('27.50 EUR')&&texts.includes('38.50 EUR'),'stored customer prices');
  assert.doesNotMatch(body,forbidden);assert.doesNotMatch(body,/Driver age/);
});

// --- FAST: equipment names and quantities from the stored supplier response ---
const kctx={marginPercent:15,loyaltyPercent:0,exchangeRate:4.3};
const REF='9a64528c-c313-4ad1-b72f-8551bea56dc5';
const resp=(extras,reference=REF)=>({provider_payload:{reference,booking_number:'FR-9A6452',extras}});
test('FAST: seat + booster names/quantities, one combined amount', async()=>{
  const snap=kayfleetSnapshot(kq({equipment_fee:30,extras:{car_seat_qty:1,booster_seat_qty:2,additional_drivers:0}}),kctx);
  const before=snap.items.find(x=>x.id==='kayfleet:equipment').customer_cents;
  const out=kayfleetVoucherPricing(snap,resp({car_seat_qty:1,booster_seat_qty:2,additional_drivers:0}),REF);
  assert.deepEqual(out.items.map(x=>x.customer_cents),snap.items.map(x=>x.customer_cents),'prices untouched');
  assert.equal(out.gross_cents,snap.gross_cents);
  const {pages,texts}=await render(out);
  assert.equal(pages,2);const body=texts.join('\n');
  assert.match(body.replace(/\n/g,' '),/Child seat x 1, Booster seat x 2 \/ Fotelik dziecięcy x 1, Podstawka dla dziecka x 2/);
  assert.ok(texts.includes((before/100).toFixed(2)+' EUR'));
  assert.equal(texts.filter(t=>/EUR$/.test(t)).length,1,'one combined line, no split');
});
test('FAST: only seats -> "Child seat x 2"; missing/foreign/invalid counts -> generic line kept', async()=>{
  const snap=kayfleetSnapshot(kq({equipment_fee:20,extras:{car_seat_qty:2,booster_seat_qty:0,additional_drivers:0}}),kctx);
  assert.equal(kayfleetVoucherPricing(snap,resp({car_seat_qty:2,booster_seat_qty:0}),REF).items.find(x=>x.id==='kayfleet:equipment').name_en,'Child seat x 2');
  for(const r of [null,{},resp(undefined),resp({car_seat_qty:2,booster_seat_qty:0},'other'),resp({car_seat_qty:'2',booster_seat_qty:0}),resp({car_seat_qty:3,booster_seat_qty:0}),resp({car_seat_qty:0,booster_seat_qty:0})])
    assert.equal(kayfleetVoucherPricing(snap,r,REF),snap);
  const none=kayfleetSnapshot(kq(),kctx);
  assert.equal(kayfleetVoucherPricing(none,resp({car_seat_qty:0,booster_seat_qty:0}),REF),none);
});
test('FAST catalogue names match the voucher wording', async()=>{
  const {KAYFLEET_EXTRA_CATALOG}=await import('../../supabase/functions/_shared/kayfleet-pricing.mjs');
  const byField=Object.fromEntries(KAYFLEET_EXTRA_CATALOG.map(c=>[c.field,c]));
  assert.equal(byField.car_seat_qty.name_pl,'Fotelik dziecięcy');assert.equal(byField.car_seat_qty.name_en,'Child seat');
  assert.equal(byField.booster_seat_qty.name_pl,'Podstawka dla dziecka');assert.equal(byField.booster_seat_qty.name_en,'Booster seat');
});
test('generate-voucher applies FAST equipment names only for the bound supplier response', async()=>{
  const src=await readFile(new URL('../../supabase/functions/generate-voucher/index.ts',import.meta.url),'utf8');
  assert.match(src,/if\(w&&w\.provider_reference===booked\.api_booking_reference\)\s+booked\.pricing_items_snapshot=validateVoucherPricing\(kayfleetVoucherPricing\(/);
});
