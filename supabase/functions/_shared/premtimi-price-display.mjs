// Display-only split of supplier-authoritative totals. Never adds a fee to the quote.
const FEE_ROWS=[
  ['place_fees','premtimi:airport_fee','Opłata lotniskowa (w cenie)','Airport fee (included)'],
  ['border_fee','premtimi:border_fee','Wyjazd zagraniczny (w cenie)','Cross-border fee (included)'],
];
const BORDER_LABELS=Object.freeze({
  regional:'AL, MK, ME',serbia:'RS',regional_serbia:'AL, MK, ME, RS',
  schengen:'Schengen + AL, MK, ME, RS',
});
function borderFeeLabels(border) {
  const suffix=Object.hasOwn(BORDER_LABELS,border)?BORDER_LABELS[border]:null;
  return suffix?{name_pl:'Wyjazd zagraniczny ('+suffix+')',name_en:'Cross-border fee ('+suffix+')'}:null;
}
const validMoney=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&Number.isSafeInteger(Math.round(n*100));
export function splitPremtimiPrice(snapshot,offer) {
  if(snapshot?.version!==2||snapshot.currency!=='EUR'||!Array.isArray(snapshot.items)||!offer?.breakdown||!validMoney(offer.total))return snapshot;
  const b=offer.breakdown;
  const parts=[b.rental,b.kasko,b.place_fees,b.border_fee];
  if(!parts.every(validMoney)||parts.reduce((s,n)=>s+Math.round(n*100),0)!==Math.round(offer.total*100))return snapshot;
  const labels=borderFeeLabels(snapshot.premtimi_border);
  if(snapshot.items.some(x=>FEE_ROWS.some(r=>r[1]===x.id))) {
    const row=snapshot.items.find(x=>x.id==='premtimi:border_fee');
    if(!row||!labels||row.partner_cents!==Math.round(b.border_fee*100)||row.customer_cents!==row.partner_cents||
      (row.name_pl===labels.name_pl&&row.name_en===labels.name_en))return snapshot;
    return {...snapshot,items:snapshot.items.map(x=>x===row?{...x,...labels}:x)};
  }
  const rentals=snapshot.items.filter(x=>x.kind==='rental');
  if(rentals.length!==1||rentals[0].partner_cents!==Math.round(offer.total*100))return snapshot;
  const fees=FEE_ROWS.filter(([key])=>Math.round(b[key]*100)>0).map(([key,id,name_pl,name_en])=>({
    kind:'fee',id,name_pl,name_en,...(key==='border_fee'&&labels?labels:{}),quantity:1,days:1,billing:'rental',
    partner_cents:Math.round(b[key]*100),customer_cents:Math.round(b[key]*100),
  }));
  const cents=fees.reduce((s,x)=>s+x.partner_cents,0),r=rentals[0];
  if(!fees.length||r.customer_cents<cents||snapshot.items.length+fees.length>23)return snapshot;
  const items=snapshot.items.flatMap(x=>x===r?[{...x,partner_cents:x.partner_cents-cents,customer_cents:x.customer_cents-cents},...fees]:[x]);
  if(items.reduce((s,x)=>s+x.partner_cents,0)!==snapshot.partner_cents||items.reduce((s,x)=>s+x.customer_cents,0)!==snapshot.gross_cents)return snapshot;
  return {...snapshot,items};
}
export function premtimiBorderRates(catalogue) {
  const valid=new Set(['none','regional','serbia','regional_serbia','schengen']);
  if(catalogue?.currency!=='EUR'||!Array.isArray(catalogue.border_options))return [];
  const rows=catalogue.border_options.filter(x=>valid.has(x?.code)&&x.per==='rental'&&validMoney(x.price));
  if(new Set(rows.map(x=>x.code)).size!==rows.length)return [];
  return rows.map(x=>({code:x.code,price_cents:Math.round(x.price*100)}));
}
