// Additional payment pages preserve the existing voucher's front page and QR layout.
import { PROVIDER_BOOKED_SERVICE_NAMES_EN } from './provider-services.mjs';
export function wrapVoucherText(text, font, size, width) {
  const chars=Array.from(String(text).replace(/[\u0000-\u001f\u007f]/g,' ').trim());
  const lines=[];let line='';
  for(const char of chars){if(line && font.widthOfTextAtSize(line+char,size)>width){const split=line.lastIndexOf(' ');if(split>line.length/2){lines.push(line.slice(0,split));line=line.slice(split+1)+char;}else{lines.push(line);line=char;}}else line+=char;}
  if(line.trim())lines.push(line.trim());return lines.length?lines:[''];
}
export function validateVoucherPricing(value) {
  if(value==null)return null;
  if(value.version!==2 || !/^[A-Z]{3}$/.test(value.currency) || !Array.isArray(value.items) || value.items.length<1 || value.items.length>23)throw new Error('VOUCHER_INVALID_PRICING');
  const money=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
  if(!['partner_cents','gross_cents','total_cents','loyalty_discount_cents','online_pln_cents'].every(k=>money(value[k])))throw new Error('VOUCHER_INVALID_PRICING');
  for(const item of value.items){if(!money(item.customer_cents)||!money(item.partner_cents)||typeof item.name_en!=='string'||typeof item.name_pl!=='string'||item.name_en.length>120||item.name_pl.length>120)throw new Error('VOUCHER_INVALID_PRICING');}
  if(value.items.reduce((s,x)=>s+x.customer_cents,0)!==value.gross_cents || value.items.reduce((s,x)=>s+x.partner_cents,0)!==value.partner_cents || value.gross_cents-value.loyalty_discount_cents!==value.total_cents)throw new Error('VOUCHER_INVALID_PRICING');
  return value;
}
// Page 2 exists ONLY for extras and services the customer actually booked.
// Never listed: the base rental, insurance/services included in the price
// (e.g. FAST full insurance, AVIA "Ride24 full insurance"), supplier
// mandatory taxes/fees (uncoded Renteon IsMandatory items: Airport/Road TAX)
// and driver-age surcharges. Prices are the stored booking amounts
// (customer_cents) in the rental currency; nothing is recalculated here.
const SERVICE_KINDS = new Set(['extra', 'pickup', 'return', 'time_fee', 'conditional_fee', 'fee']);
const INCLUDED_IDS = new Set(['kayfleet:insurance']);
const NOT_SERVICES_FEE_TYPES = new Set(['young_driver', 'senior_driver']);
export function voucherBookedServices(value) {
  const pricing = validateVoucherPricing(value);
  if (!pricing) return [];
  return pricing.items.filter((item) => SERVICE_KINDS.has(item.kind)
    && item.included_in_price !== true
    && !INCLUDED_IDS.has(item.id)
    // Renteon/AVIA mandatory items: taxes/driver-age fees are skipped, booked
    // services (out-of-hours, additional driver, delivery, one-way) are shown.
    && !(item.kind === 'time_fee' && item.provider_service_id != null
      && !PROVIDER_BOOKED_SERVICE_NAMES_EN.has(item.name_en))
    && !(item.kind === 'fee' && (NOT_SERVICES_FEE_TYPES.has(item.fee_type)
      || ['Young driver', 'Senior driver'].includes(item.name_en))));
}
export function appendVoucherExtras({pdfDoc,font,bold,rgb,booking,logoImage}) {
  const services=voucherBookedServices(booking.pricing_items_snapshot);
  if(!services.length)return [];
  const currency=booking.pricing_items_snapshot.currency;
  const blue=rgb(.06,.22,.42),gray=rgb(.35,.4,.45);
  let page,y;
  const pages=[];
  function next(){page=pdfDoc.addPage([600,800]);pages.push(page);y=660;
    const pageNumber=pdfDoc.getPageCount();
    page.drawRectangle({x:40,y:695,width:520,height:65,color:rgb(.96,.97,.98)});
    if(logoImage)page.drawImage(logoImage,{x:55,y:711,width:80,height:32});
    const title='BOOKED EXTRAS & SERVICES / ZAMÓWIONE DODATKI I USŁUGI';
    let titleSize=12;while(titleSize>8&&bold.widthOfTextAtSize(title,titleSize)>400)titleSize-=0.5;
    page.drawText(title,{x:150,y:732,size:titleSize,font:bold,color:blue});
    page.drawText(String(booking.reservation_code),{x:150,y:712,size:11,font,color:gray});
    page.drawText(`Ride24 | ${booking.reservation_code} | ${pageNumber}`,{x:50,y:35,size:9,font,color:gray});
  }
  function line(pl,en,amount,location){
    const lines=wrapVoucherText(en+' / '+pl,font,10,350);
    const locationLines=location?wrapVoucherText(location,font,9,350):[];
    const height=lines.length*14+locationLines.length*12+22;
    if(!page || y-height<80)next();
    page.drawText(amount,{x:550-font.widthOfTextAtSize(amount,11),y,size:11,font,color:blue});
    for(const l of lines){page.drawText(l,{x:50,y,size:10,font,color:blue});y-=14;}
    for(const l of locationLines){page.drawText(l,{x:50,y,size:9,font,color:gray});y-=12;}
    y-=8;page.drawLine({start:{x:50,y},end:{x:550,y},thickness:.5,color:rgb(.87,.9,.93)});y-=14;
  }
  const money=n=>(n/100).toFixed(2)+' '+currency;
  for(const item of services){
    const qty=Number.isSafeInteger(item.quantity)&&item.quantity>1;
    const count=qty?` x ${item.quantity}`:'';
    const daily=item.billing==='day'&&Number.isSafeInteger(item.days)&&item.days>0;
    const pl=count+(daily?` x ${item.days} ${item.days===1?'dzień':'dni'}`:'');
    const en=count+(daily?` x ${item.days} ${item.days===1?'day':'days'}`:'');
    line(item.name_pl+pl,item.name_en+en,money(item.customer_cents),item.location_name||'');
  }
  return pages;
}
// Backwards-compatible name used by generate-voucher.
export const appendVoucherPricing = appendVoucherExtras;
