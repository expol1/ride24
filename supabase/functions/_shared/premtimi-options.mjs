import {apiPriceTotals,assertApiQuoteContext,assertApiPricingCompatible} from './api-quote-contract.mjs';
import {BookingOptionsError,priceFingerprint} from './booking-options.mjs';
import {arventOptionsSnapshot} from './arvent-extras-pricing.mjs';
import {allowedPremtimiRoute,shopTime} from './premtimi-catalog.mjs';
import {supplierTotal} from './premtimi-sandbox.mjs';
import {splitPremtimiPrice,premtimiBorderRates} from './premtimi-price-display.mjs';

const labels={roof_box:['Bagażnik dachowy','Roof box'],child_seat:['Fotelik dziecięcy','Child seat'],
  additional_driver:['Dodatkowy kierowca','Additional driver']};
export const borders=['none','regional','serbia','regional_serbia','schengen'];
const invalid=()=>new BookingOptionsError('QUOTE_CHANGED','Oferta uległa zmianie. Sprawdź aktualną cenę.',
  'The offer has changed. Please review the current price.',409);

export async function premtimiOptions({admin,user,car,body,ages,api,exchangeRate,environment='sandbox',airportOneWay=false}) {
  await assertApiPricingCompatible(admin,car.partner_id);
  const {data:q,error}=await admin.from('api_quotes').select('*').eq('id',body.api_quote_id)
    .eq('partner_id',car.partner_id).eq('car_class_id',car.id).maybeSingle();
  if(error||!q||q.booking_id||q.used_at||q.raw_response?.ride24_options||q.currency!=='EUR'||
    !(Date.parse(q.expires_at)>Date.now())||q.start_date!==body.start_date||q.end_date!==body.end_date||
    Number(q.partner_discount_percent)!==0) throw invalid();
  if ((q.raw_response?.provider_quote_data?.environment ?? 'sandbox') !== environment) throw invalid();
  assertApiQuoteContext(q.raw_response,body);
  const border=body.premtimi_border??'none';
  if(!borders.includes(border)) throw invalid();
  if(q.pickup_location_external_id!==q.dropoff_location_external_id &&
    !allowedPremtimiRoute((await api.locations()).data,q.pickup_location_external_id,q.dropoff_location_external_id,{airportOneWay})) throw invalid();
  const query={pickup_at:shopTime(q.start_date,body.pickup_time),return_at:shopTime(q.end_date,body.return_time),
    pickup_location:Number(q.pickup_location_external_id),return_location:Number(q.dropoff_location_external_id),border};
  const [response,catalogue,loyalty,rate]=await Promise.all([api.offers(query),api.extras(),
    admin.rpc('calculate_loyalty_discount',{p_user_id:user.id}),exchangeRate('EUR',true)]);
  if(loyalty.error) throw invalid();
  const offer=response.data.offers.find(x=>x.model===q.external_group_id && x.available);
  if(!offer||!borders.includes(response.data.border)) throw invalid();
  const catalog=catalogue.data.extras.filter(x=>Object.hasOwn(labels,x.code)).flatMap(x=>{
    const period=x.code==='roof_box'?offer.extras?.find(e=>e.code===x.code)?.price_for_rental:0;
    if(!Number.isFinite(period)||period<0||!Number.isInteger(x.max_quantity)||x.max_quantity<1||
        (x.code!=='roof_box' && x.price!==0)) return [];
    return [{id:x.code,code:x.code,name_pl:labels[x.code][0],name_en:labels[x.code][1],billing:'rental',
      unit_customer_cents:Math.round(period*100),max_quantity:Math.min(x.max_quantity,x.code==='child_seat'?4:1)}];
  });
  const selections=body.extras??[];
  if(!Array.isArray(selections)||selections.length>3) throw invalid();
  const extras=selections.map(x=>({code:x?.id,quantity:x?.quantity}));
  if(Boolean(body.additional_driver_id)!==extras.some(x=>x.code==='additional_driver'&&x.quantity===1)) throw invalid();
  const items=extras.map(x=>{
    const entry=catalog.find(e=>e.id===x.code);
    if(!entry||!Number.isInteger(x.quantity)||x.quantity<1||x.quantity>entry.max_quantity) throw invalid();
    return {...x,name:entry.name_en,billing:'rental',days:1,total_cents:entry.unit_customer_cents*x.quantity};
  });
  const payable=supplierTotal(offer,extras);
  const days=offer.days;
  const totals=apiPriceTotals({public_price:offer.total/days,price_is_total:true,public_price_total:offer.total},
    days,0,Number(q.platform_margin_percent));
  const rentalCents=Math.round(offer.total*100);
  let snapshot=arventOptionsSnapshot({rentalCents,ride24FeeCents:Math.round(totals.commissionTotal*100),
    days,extraQuote:{items,total_cents:Math.round(payable*100)-rentalCents},
    loyaltyPercent:Number(Array.isArray(loyalty.data)?loyalty.data[0]:loyalty.data),nbpRate:rate});
  for(const item of snapshot.items.filter(i=>i.kind==='extra')) [item.name_pl,item.name_en]=labels[item.code];
  snapshot=splitPremtimiPrice(snapshot,offer);
  snapshot.premtimi_border=response.data.border;
  const binding={user_id:user.id,driver_id:body.driver_id||null,additional_driver_id:body.additional_driver_id||null,
    ages,selections,border:response.data.border};
  const fingerprint=await priceFingerprint(snapshot,binding);
  const {id,created_at,used_at,booking_id,...original}=q;
  const {data:saved,error:saveError}=await admin.from('api_quotes').insert({...original,partner_net_total:payable,
    commission_total:snapshot.commission_cents/100,final_total:snapshot.gross_cents/100,
    public_price_per_day:offer.total/days,raw_response:{...q.raw_response,ride24_options:{binding,snapshot,fingerprint},
      premtimi:{environment,query:{...query,border:response.data.border},offer,extras}}}).select('id').single();
  if(saveError||!saved?.id) throw invalid();
  return {enabled:true,premtimi:{border:response.data.border,border_options:premtimiBorderRates(catalogue.data)},api_quote_id:saved.id,fingerprint,catalog,
    pricing:{...snapshot,pickup_payment_cents:snapshot.partner_cents}};
}
