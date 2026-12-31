// Display-only normalization. Supplier IDs, availability and money are never
// reconstructed from marketing names. Same A–F/airport conventions as Ride24.
import {canonicalApiLocation,ride24ClassFromAcriss} from "./provider-normalization.mjs";
const clean=(v,max=250)=>typeof v==="string"?v.replace(/<[^>]*>/g," ").replace(/[\u0000-\u001f\u007f]/g," ").trim().replace(/\s+/g," ").slice(0,max):"";
const key=v=>clean(v).toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const positive=(v,min,max)=> (typeof v==="number"||typeof v==="string"&&/^\d+$/.test(v.trim()))&&Number.isInteger(Number(v))&&Number(v)>=min&&Number(v)<=max?Number(v):null;
function image(v){try{const u=new URL(String(v));return u.protocol==="https:"&&!u.username&&!u.password?u.href:null;}catch{return null;}}
const lookup=(v,map)=>map.get(key(v))??null;
export function gcTransmission(v){return lookup(v,new Map([["manual","manual"],["manual transmission","manual"],["automatic","automatic"],["automatic transmission","automatic"],["auto","automatic"]]));}
export function gcFuel(v){return lookup(v,new Map([["petrol","petrol"],["gasoline","petrol"],["benzine","petrol"],["diesel","diesel"],["hybrid","hybrid"],["petrol hybrid","hybrid"],["hybrid petrol","hybrid"],["plug in hybrid","hybrid"],["electric","electric"],["ev","electric"],["lpg","lpg"],["autogas","lpg"],["petrol lpg","lpg"],["gas petrol","lpg"],["lpg petrol","lpg"]]));}
export function gcClassSuggestion(type,passengers=null,reviewedAcriss=null){
  const n=key(type);
  if(reviewedAcriss){const code=ride24ClassFromAcriss(reviewedAcriss,passengers);if(code)return code;}
  if(passengers>=7||/\b(minivan|mini van|van|mpv|people carrier)\b/.test(n))return "F";
  if(/\b(suv|crossover|4x4|off road)\b/.test(n))return "D";
  if(/\b(cabrio|cabriolet|convertible|premium|luxury)\b/.test(n))return "E";
  if(/\b(family estate|estate|sedan|saloon|station wagon|intermediate|standard|family)\b/.test(n))return "C";
  if(/\b(compact|small compact)\b/.test(n))return "B";
  if(/\b(economy|mini|city car)\b/.test(n))return "A";
  return null; // No fallback from bare "Type A" or arbitrary system code.
}
export function gcDetailRow(payload,model){
  if(!payload||typeof payload!=="object")return null;
  let d=payload;
  if(Array.isArray(payload.data)){if(payload.data.length!==1)return null;d=payload.data[0];}
  else if(payload.data&&typeof payload.data==="object")d=payload.data;
  if(!d||typeof d!=="object")return null;
  const got=d.model_id??d.id;
  if(got!=null&&String(got)!==String(model.id))return null;
  if(d.type_id!=null&&String(d.type_id)!==String(model.type_id))return null;
  // A details response with no ID is usable only if the make/model echoes
  // match the requested model. Never borrow attributes from another car.
  if(got==null&&(!clean(d.make)||!clean(d.model)||key(d.make)!==key(model.make)||key(d.model)!==key(model.model)))return null;
  if(d.make!=null&&key(d.make)!==key(model.make)||d.model!=null&&key(d.model)!==key(model.model))return null;
  return d;
}
export function gcModelDisplay(model,type,detail,reviewed={}){
  const d=gcDetailRow(detail,model)||{};
  const category=clean(type?.name||reviewed.category_name);
  const modelName=[clean(model.make),clean(model.model)].filter(Boolean).join(" ");
  const seats=positive(d.passengers??model.passengers,1,16)??positive(reviewed.seats,1,16);
  const doors=positive(d.doors??model.doors,1,8)??positive(reviewed.doors,1,8);
  const bags=positive(d.luggages??d.bags??model.luggages??model.bags,0,20)??positive(reviewed.bags,0,20);
  const ac=key(d.air_condition??model.air_condition);
  const airConditioning=["aircondition","clima","air conditioning"].includes(ac)?true:ac==="none"||ac==="no"?false:typeof reviewed.features?.air_conditioning==="boolean"?reviewed.features.air_conditioning:null;
  const transmission=gcTransmission(d.transmission??model.transmission)??gcTransmission(reviewed.transmission);
  const fuel_type=gcFuel(d.fuel??model.fuel)??gcFuel(reviewed.fuel_type);
  const desc=clean(d.description??model.description??reviewed.description,2000)||category||modelName;
  const cls=reviewed.class_code||gcClassSuggestion(category,seats,reviewed.acriss_verified===true?reviewed.acriss:null);
  return {class_code:cls,model:modelName,example_model:modelName,
    image:image(model.image_url)||image(d.image_url)||null,seats,bags,transmission,fuel_type,
    description:desc,features:{...(category?{category_name:category}:{}),...(doors!=null?{number_of_doors:doors}:{}),...(airConditioning!=null?{air_conditioning:airConditioning}:{}),
      ...(/\b(cabrio|cabriolet|convertible)\b/.test(key(category))?{body_type:"cabrio"}:{})}};
}
// Explicit geographic dictionary for AutoRent Corfu. These are name aliases,
// not assumed IDs, locations, delivery fees, or active status in the LIVE tenant.
// Unrecognized locations stay in proposal review instead of being assigned to an airport.
// Supplier confirmed Type A = economy in its sandbox; this is a suggestion, not approval.
export const GC_CORFU_GEOGRAPHY={country:"Greece",region:"Corfu",category_aliases:[{match:"Type A",class_code:"A"}],category_minimums:[{match:"Type E Cabrio",days:3}],aliases:[
  {match:["airport","corfu airport","corfu airport cfu"],city:"Corfu",location_name:"Corfu Airport (CFU)",type:"airport",iata_code:"CFU"},
  {match:["port","corfu port"],city:"Corfu",location_name:"Corfu Port",type:"seaport"},
  {match:["new port","corfu new port"],city:"Corfu",location_name:"Corfu New Port",type:"seaport"},
  {match:["main office","corfu main office"],city:"Corfu",location_name:"Corfu Main Office",type:"office"},
  {match:["corfu town office"],city:"Corfu",location_name:"Corfu Town Office",type:"office"},
  {match:["kavos hotel delivery"],city:"Kavos",location_name:"Kavos - Hotel Delivery",type:"hotel"},
  {match:["sidari hotel delivery"],city:"Sidari",location_name:"Sidari - Hotel Delivery",type:"hotel"}
]};
export function gcLocationSuggestion(row,profile){
  if(row?.status!=="T"||row.front_active!=="T"||!profile||!clean(profile.country)||!clean(profile.region))return null;
  if(row.location_id!=null&&String(row.location_id)!==String(row.id))return null;
  const supplier=clean(row.location_name);
  const alias=profile.aliases?.find(x=>x.match?.some(v=>key(v)===key(supplier)));
  if(!alias)return null;
  return canonicalApiLocation({external_id:String(row.id),country:profile.country,region:profile.region,city:alias.city,
    location_name:alias.location_name,type:alias.type,iata_code:alias.iata_code??null,
    supplier_name:supplier,approved:false,active:true,extra_fee:false,extra_fee_amount:null,return_fee_amount:null});
}
export function gcCatalogProposal(locations,types,models,details,profile){
  const typeMap=new Map(types.map(t=>[String(t.id),t]));
  /** @type {{locations: any[], models: any[], unmapped_locations: any[], unmapped_models: any[]}} */
  const output={locations:[],models:[],unmapped_locations:[],unmapped_models:[]};
  const seen=new Set();
  for(const l of locations){
    if(l.status!=="T"||l.front_active!=="T")continue;
    const k=String(l.id);if(seen.has(k))throw Error("GOCARS_DUPLICATE_LOCATION");seen.add(k);
    const p=gcLocationSuggestion(l,profile);
    if(p)output.locations.push(p);else output.unmapped_locations.push({external_id:k,name:clean(l.location_name)});
  }
  seen.clear();
  for(const m of models){
    const t=typeMap.get(String(m.type_id)),id=String(m.type_id)+":"+String(m.id);
    if(seen.has(id))throw Error("GOCARS_DUPLICATE_MODEL");seen.add(id);
    const category=clean(t?.name);
    const alias=profile?.category_aliases?.find(x=>key(x.match)===key(category)&&/^[A-F]$/.test(x.class_code));
    const minimum=profile?.category_minimums?.find(x=>key(x.match)===key(category)&&Number.isInteger(x.days)&&x.days>=1&&x.days<=366);
    const display=gcModelDisplay(m,t,details?.[String(m.id)],alias?{class_code:alias.class_code}:{});

    if(!t||!display.class_code||!display.model)output.unmapped_models.push({external_id:id,name:display.model,category:clean(t?.name)});
    else output.models.push({external_id:id,...display,category_name:clean(t.name),approved:false,...(minimum?{minimum_rental_days_suggested:minimum.days,minimum_rental_days_verified:false}:{})});
  }
  return output;
}
