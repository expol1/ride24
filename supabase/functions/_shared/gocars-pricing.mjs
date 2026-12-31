// Adapt GoCars' authoritative period quote to Ride24's existing provider item
// contract. No separate surcharge calculation, commission or payment workflow.
import { providerPricingSnapshot, providerServiceCatalog, serviceCents } from "./provider-services.mjs";
const fail=()=>{throw new Error("GOCARS_PRICE_BREAKDOWN_UNVERIFIED");};
const money=v=>{
  if(v==null||v===""||typeof v==="boolean")fail();
  const n=Number(v);
  return serviceCents(n)/100;
};
const item=(id,code,name,amount,quantity=1,mandatory=true)=>({
  ServiceId:id,Code:code,Name:name,IsMandatory:mandatory,IsSelected:true,
  IsRent:code==="CAR-RENT",Prepaid:false,Quantity:quantity,
  ServicePrice:{Currency:"EUR",AmountTotal:amount,Amount:amount/quantity,
    ...(amount===0?{FreeOfCharge:true}:{})}
});
export function gcPricingModel(quote,reviewed) {
  if(!Array.isArray(quote.extras)||!Array.isArray(reviewed.required_insurance_ids))fail();
  const total=money(quote.total_price);
  const fees=[
    item(-1,"CAR-RENT","Car rental",money(quote.car_rental_fee)),
    item(-2,"FEE-DRIVERAGE","Driver age fee",money(quote.age_fee)),
    item(-3,"GOCARS_LOCATION","Odbiór i zwrot / Pickup and return",money(quote.location_fee)),
    item(-4,"FEE-OOH","Out-of-hours",money(quote.out_of_hours_fee)),
  ].filter(x=>x.IsRent||x.ServicePrice.AmountTotal>0);
  const required=new Set(reviewed.required_insurance_ids.map(Number));
  let insurance=0,extras=0;
  const seen=new Set();
  for(const x of quote.extras) {
    const id=Number(x.extra_id),qty=Number(x.quantity),value=money(x.extra_total_price);
    if(!Number.isSafeInteger(id)||id<1||seen.has(id)||!Number.isSafeInteger(qty)||qty<1)fail();
    seen.add(id);
    const mandatory=required.has(id);
    const option=reviewed.extras?.find(e=>Number(e.id)===id&&e.approved===true);
    const driver=Number(reviewed.additional_driver_id)===id;
    if(!mandatory&&!option&&!driver)fail();
    if(driver&&value!==0)fail();
    const code=mandatory?"GOCARS_INSURANCE":driver?"ADD-DRIVER":option.code;
    const label=mandatory?"Premium All-Inclusive / Premium All-Inclusive":String(x.extra_name||"").trim();
    if(!label)fail();
    fees.push(item(id,code,label,value,qty,mandatory));
    if(mandatory)insurance+=serviceCents(value);else extras+=serviceCents(value);
  }
  if([...required].some(id=>!seen.has(id))||insurance!==serviceCents(money(quote.insurance))
    ||extras!==serviceCents(money(quote.extra_price))
    ||fees.reduce((n,x)=>n+serviceCents(x.ServicePrice.AmountTotal),0)!==serviceCents(total))fail();
  return {Currency:"EUR",Total:total,Services:fees};
}
export function gcPricingSnapshot(quote,reviewed,pricing) {
  return providerPricingSnapshot(gcPricingModel(quote,reviewed),pricing);
}
// Catalog prices must come from /extras/{id}/quote, not the daily metadata.
export function gcCatalogFromQuotes(rows,reviewed,quotes,marginPercent) {
  const Services=[];
  for(const r of rows) {
    const k=Number(r.id), approved=reviewed.extras?.find(x=>Number(x.id)===k&&x.approved===true);
    if(!approved||approved.code==="additional_driver"||reviewed.required_insurance_ids.map(Number).includes(k))continue;
    const quote=quotes.find(x=>Number(x.extra_id)===k&&Number(x.quantity)===1);
    if(!quote||quote.is_insurance===true)continue;
    const amount=money(quote.extra_total_price);
    // A genuinely free extra must be specifically confirmed by the tenant.
    if(amount===0&&approved.free_verified!==true)continue;
    const limit=Math.min(Number(r.max_number_of_extra),Number(approved.max_quantity),20);
    if(!Number.isInteger(limit)||limit<1)continue;
    Services.push({...item(k,approved.code,String(r.name||""),amount,1,false),
      IsSelected:false,IsQuantityEditable:limit>1,MaximumQuantity:limit});
  }
  return providerServiceCatalog({Currency:"EUR",Services},marginPercent);
}
