import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
test("LOCAL desk hours in existing WEB form: half-open windows and partner isolation", async () => {
  const window={};
  for (const path of ["rentalDuration.js","pickup-lead-adjust.js"]) vm.runInNewContext(await readFile(new URL("../../assets/js/"+path,import.meta.url),"utf8"),{window,Date,Intl});
  const a=window.Ride24PickupAdjust;
  const b=(starts_at,ends_at,location_id=null,applies_to="either")=>({starts_at,ends_at,location_id,applies_to,active:true});
  const blocks=[b("12:30","17:30","p"),b("21:00","08:30","p"),b("21:00","08:00","a"),b("02:00","06:00",null,"pickup")];
  const row=(id,partner_id,provider_type="local",rules=blocks)=>({id,partner_id,partners:{provider_type,partner_time_blocks:rules,min_rental_days:4}});
  const p=row("p","P"), astris=row("a","P"), airport=row("airport","P"), other=row("o","O","local",[]);
  const s=(ps,ds,pickup_time,drop_time)=>a.hoursState(a.localRoutes(ps,ds),{pickup_date:"2099-07-01",drop_date:"2099-07-05",pickup_time,drop_time});
  assert.equal(s([p],[p],"14:00","14:00").blocked,true);
  assert.equal(s([p],[p],"14:00","14:00").suggestion.pickup_time,"12:00");
  assert.equal(s([p],[p],"12:30","17:30").blocked,true);
  assert.equal(s([p],[p],"08:30","17:30").blocked,false);
  assert.equal(s([p],[p],"21:00","20:30").blocked,true);
  assert.equal(s([astris],[astris],"08:00","14:00").blocked,false);
  assert.equal(s([p],[astris],"11:00","14:00").blocked,false);
  assert.equal(s([p],[astris],"14:00","14:00").blocked,true);
  assert.equal(s([airport],[airport],"14:00","14:00").blocked,false);
  assert.equal(s([airport],[airport],"03:00","14:00").blocked,true);
  assert.equal(s([airport],[airport],"14:00","03:00").blocked,false);
  assert.equal(s([p,other],[p,other],"14:00","14:00"),null);
  assert.equal(s([p,row("api","A","api",[])],[p],"14:00","14:00"),null);
  assert.equal(s([p],[other],"14:00","14:00"),null);
  assert.equal(a.slotRanges(["00:00","00:30","01:00","14:00"]),"00:00–01:00, 14:00");
});

test("desk correction runs after lead/minimum, preserves length and handles midnight", async () => {
  const window={};
  for (const path of ["rentalDuration.js","pickup-lead-adjust.js"]) vm.runInNewContext(await readFile(new URL("../../assets/js/"+path,import.meta.url),"utf8"),{window,Date,Intl});
  const a=window.Ride24PickupAdjust;
  const b=(starts_at,ends_at)=>({starts_at,ends_at,location_id:"p",applies_to:"either",active:true});
  const p={id:"p",partner_id:"P",partners:{provider_type:"local",min_rental_days:4,partner_time_blocks:[b("12:30","17:30"),b("21:00","08:30")]}};
  const routes=a.localRoutes([p],[p]);
  const form=(t)=>({pickup_date:"2099-07-01",pickup_time:t,drop_date:"2099-07-05",drop_time:t});
  const late=a.deskProposal(routes,form("15:30"));
  assert.equal(late.pickup_time,"17:30");
  assert.equal(late.drop_time,"17:30");
  assert.equal(late.drop_date,"2099-07-05");
  const night=a.deskProposal(routes,form("22:00"));
  assert.equal(night.pickup_date,"2099-07-02");
  assert.equal(night.pickup_time,"08:30");
  assert.equal(night.drop_date,"2099-07-06");
  assert.equal(night.drop_time,"08:30");
  assert.equal(a.deskProposal(routes,form("10:00")).pickup_time,"10:00");
  const html=await readFile(new URL("../../index.html",import.meta.url),"utf8");
  assert.doesNotMatch(html,/id="ride24-search-hours"/);
  assert.match(html,/opt\.disabled=blocked\.includes/);
  const modal=await readFile(new URL("../../assets/js/min-rental-search.js",import.meta.url),"utf8");
  assert.match(modal,/function showDesk/);
  assert.match(modal,/deskProposal\(desks,base\)/);
});

test("Azores: recurring closures and distinct airport/office night rules are checked before search", async () => {
  const window={};
  for (const path of ["rentalDuration.js","pickup-lead-adjust.js"]) vm.runInNewContext(await readFile(new URL("../../assets/js/"+path,import.meta.url),"utf8"),{window,Date,Intl});
  const a=window.Ride24PickupAdjust;
  const block=(location_id,applies_to,starts_at,ends_at)=>({location_id,applies_to,starts_at,ends_at,active:true});
  const partner={provider_type:"local",min_rental_days:2,partner_closed_days:[{month:1,day:1},{month:12,day:25}],partner_time_blocks:[
    block("airport","pickup","23:45","07:00"),block("airport","return","21:30","05:00"),
    block("office","pickup","18:05","08:25"),block("office","return","18:05","08:25")
  ]};
  const airport={id:"airport",partner_id:"azores",partners:partner};
  const office={id:"office",partner_id:"azores",partners:partner};
  const form=(pickup_date,drop_date,pickup_time="10:00",drop_time="10:00")=>({pickup_date,drop_date,pickup_time,drop_time});
  const routes=a.localRoutes([airport],[airport]);
  const christmas=form("2099-12-25","2099-12-28");
  assert.equal(a.hoursState(routes,christmas).dateBlocked,true);
  assert.equal(a.deskProposal(routes,christmas).pickup_date,"2099-12-26");
  assert.equal(a.deskProposal(routes,christmas).drop_date,"2099-12-29");
  const xmasReturn=form("2099-12-22","2099-12-25");
  assert.equal(a.deskProposal(routes,xmasReturn).pickup_date,"2099-12-22");
  assert.equal(a.deskProposal(routes,xmasReturn).drop_date,"2099-12-26");
  const newYear=form("2100-01-01","2100-01-04");
  assert.equal(a.deskProposal(routes,newYear).pickup_date,"2100-01-02");
  assert.equal(a.hoursState(routes,form("2099-12-24","2099-12-27")).blocked,false);
  assert.equal(a.hoursState(routes,form("2099-12-20","2099-12-23","23:00","10:00")).blocked,false);
  const lateReturn=form("2099-12-20","2099-12-23","10:00","23:00");
  assert.equal(a.hoursState(routes,lateReturn).blocked,true);
  assert.equal(a.deskProposal(routes,lateReturn).drop_time,"05:00");
  assert.equal(a.deskProposal(routes,lateReturn).drop_date,"2099-12-24");
  assert.equal(a.hoursState(a.localRoutes([office],[office]),form("2099-12-20","2099-12-23","23:00","23:00")).blocked,true);
  for(const time of ["00:00","06:00","08:00","18:30","23:00","23:30"]) {
    assert.equal(a.hoursState(a.localRoutes([office],[office]),form("2099-12-20","2099-12-23",time,"10:00")).blocked,true);
    assert.equal(a.hoursState(a.localRoutes([office],[office]),form("2099-12-20","2099-12-23","10:00",time)).blocked,true);
  }
  assert.equal(a.hoursState(a.localRoutes([office],[office]),form("2099-12-20","2099-12-23","08:30","18:00")).blocked,false);
  const other={id:"other",partner_id:"other",partners:{provider_type:"local",min_rental_days:1,partner_time_blocks:[],partner_closed_days:[]}};
  assert.equal(a.hoursState(a.localRoutes([airport,other],[airport,other]),christmas),null);
  const html=await readFile(new URL("../../results.html",import.meta.url),"utf8");
  assert.doesNotMatch(html,/partner-closure-notice|closureProposal/);
  const modal=await readFile(new URL("../../assets/js/min-rental-search.js",import.meta.url),"utf8");
  assert.match(modal,/if\(deskState\?\.blocked\)/);
  assert.match(modal,/Wypożyczalnia zamknięta/);
});
