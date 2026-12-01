import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {JSDOM} from "jsdom";
import {rentalDuration, meetsMinimumRental} from "../../supabase/functions/_shared/rental-duration.ts";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const modalScript = read("assets/js/min-rental-search.js");
const durationScript = read("assets/js/rentalDuration.js");
const index = read("index.html");
const partner = read("partner-dashboard.html");
const results = read("results.html");
const booking = read("supabase/functions/create-booking-request/index.ts");
const apiSearch = read("supabase/functions/search-api/index.ts");

function setup(partners, carPartnerIds, opts = {}) {
  const html = '<button id="searchBtn">Search</button><input id="pickup-date" value="2026-10-25"><input id="pickup-time" value="10:00"><input id="drop-time" value="10:00"><input id="drop-date" value="2026-10-26"><input id="smart-search-drop" value="Airport">';
  const dom = new JSDOM(html, {url:"https://ride24.pl/", runScripts:"outside-only"});
  const {window:w} = dom;
  w.localStorage.setItem("lang", "pl");
  if(opts.now)w.Date.now=()=>Date.parse(opts.now);
  const location = opts.location || {location_name:"Airport",country:"Poland",city:"Wroclaw"};
  const search = {pickup_location:location,drop_location:location,pickup_date:"2026-10-25",drop_date:"2026-10-26",pickup_time:"10:00",drop_time:"10:00"};
  let searchCalls = 0, calendarCalls = [];
  w.collectSearchData = () => ({...search});
  w.ride24DateRangePicker = {setDate:(dates,trigger,format) => calendarCalls.push({dates,trigger,format})};
  w.supabaseClient = {
    from(table) {
      const equal = {};
      let included = {};
      const query = {
        select() {return query;},
        eq(name,value) {equal[name]=value;return query;},
        in(name,values) {included[name]=values;return query;},
        async limit() {
          if (opts.networkError) return {data:null,error:{message:"Offline"}};
          if (table === "car_classes") return {
            data:carPartnerIds.filter(id => included.partner_id?.includes(id)).map(id=>({partner_id:id})),
            error:null
          };
          return {data:partners.filter(p => (
            p.active !== false &&
            (!equal.location_name || equal.location_name === p.location_name) &&
            (!equal.country || equal.country === p.country) &&
            (!equal.city || equal.city === p.city)
          )).map(p=>({
            partner_id:p.id,
            partners:{id:p.id,min_rental_days:p.min,seasonal_min_rental_days:p.seasonal ?? null,
              seasonal_min_rental_months:p.months ?? [],provider_type:p.api?"api":"local",
              api_enabled:p.api===true,active:true,account_status:"active"}
          })),error:null};
        }
      };
      return query;
    }
  };
  w.document.querySelector("#searchBtn").addEventListener("click",()=>{searchCalls++;});
  w.eval(durationScript);
  w.eval(read("assets/js/seasonal-minimum-info.js"));
  w.eval(modalScript);
  return {w, search,dom, get searchCalls(){return searchCalls;}, get calendarCalls(){return calendarCalls;}};
}

const row = (id, min, api=false) => ({id,min,api,location_name:"Airport",country:"Poland",city:"Wroclaw"});
const tick = () => new Promise(resolve=>setTimeout(resolve,15));

test("the existing search button and its click listener remain structurally untouched",()=>{
  assert.match(index, /document\.getElementById\("searchBtn"\)\?\.addEventListener\("click", async function\(\)/);
  assert.match(index, /assets\/js\/min-rental-search\.js/);
  assert.match(partner, /id="partner-min-rental-days"/);
  assert.match(results, /\.lte\('partners\.min_rental_days', Math\.max\(1, duration\.fullDays\)\)/);
  assert.match(apiSearch, /meetsMinimumRental\(duration,/);
  assert.match(booking, /code: "MIN_RENTAL_DAYS"/);
});

test("a single company requiring 3 days opens only a small separate modal",async()=>{
  const s=setup([row("one",3)],["one"]);
  s.w.document.querySelector("#searchBtn").click();
  await tick();
  const overlay=s.w.document.querySelector("#r24-minimum-overlay");
  assert.equal(s.searchCalls,0);
  assert.ok(overlay?.classList.contains("r24-minimum-visible"));
  assert.match(overlay.textContent,/3 dni/);
  assert.equal(s.w.document.querySelector("#drop-date").value,"2026-10-26");
  overlay.querySelector("#r24-minimum-accept").click();
  assert.equal(s.w.document.querySelector("#drop-date").value,"2026-10-28");
  assert.equal(s.calendarCalls[0].dates[1],"2026-10-28");
  assert.equal(s.searchCalls,1);
  assert.equal(overlay.classList.contains("r24-minimum-visible"),false);
  s.dom.window.close();
});

test("when another company allows 1 day, no modal delays normal search",async()=>{
  const s=setup([row("one",3),row("two",1)],["one","two"]);
  s.w.document.querySelector("#searchBtn").click();
  await tick();
  assert.equal(s.searchCalls,1);
  assert.equal(s.w.document.querySelector("#r24-minimum-overlay"),null);
  assert.equal(s.w.document.querySelector("#drop-date").value,"2026-10-26");
  s.dom.window.close();
});

test("dialog cancellation never changes dates or performs a search",async()=>{
  const s=setup([row("one",5)],["one"]);
  s.w.document.querySelector("#searchBtn").click();
  await tick();
  s.w.document.querySelector("#r24-minimum-cancel").click();
  assert.equal(s.searchCalls,0);
  assert.equal(s.w.document.querySelector("#drop-date").value,"2026-10-26");
  s.dom.window.close();
});

test("network errors never corrupt or block the original search flow",async()=>{
  const s=setup([row("one",3)],["one"],{networkError:true});
  s.w.console.error=()=>{};
  s.w.document.querySelector("#searchBtn").click();
  await tick();
  assert.equal(s.searchCalls,1);
  assert.equal(s.w.document.querySelector("#r24-minimum-overlay"),null);
  s.dom.window.close();
});

test("every local partner language has the new settings labels",()=>{
  const catalogWindow={};
  new Function("window",read("assets/i18n/partner-panel.js"))(catalogWindow);
  const dictionary=catalogWindow.Ride24PartnerLocales;
  const keys=["Minimum rental duration","Minimum (days)","calendar days",
    "Applies to all your locations. A value of 1 means no extra restriction. Customers will see a notice when their selected rental period is too short.",
    "Minimum rental duration must be between 1 and 366 days."];
  for(const key of keys){
    assert.ok(dictionary.source[key],key);
    for(const lang of ["es","el","it","de","ru","fr"]) assert.ok(dictionary.languages[lang][key],lang+" "+key);
  }
});


test("time-aware WEB rental days: exact 48h 2, 49h 3, same-day 1",()=>{
  const w=new JSDOM("",{url:"https://ride24.pl/",runScripts:"outside-only"}).window;
  w.eval(durationScript);
  const d=w.Ride24RentalDuration;
  assert.equal(d.calculate("2026-11-05","2026-11-07","10:00","10:00").billedDays,2);
  assert.equal(d.calculate("2026-11-05","2026-11-07","10:00","09:00").billedDays,2);
  assert.equal(d.calculate("2026-11-05","2026-11-07","10:00","11:00").billedDays,3);
  assert.equal(d.calculate("2026-11-05","2026-11-05","10:00","18:00").billedDays,1);
  assert.throws(()=>d.calculate("2026-11-05","2026-11-05","10:00","09:00"),/INVALID_RENTAL_DURATION/);
  assert.throws(()=>d.calculate("2026-11-05","2026-11-05","10:00","10:00"),/INVALID_RENTAL_DURATION/);
  assert.equal(d.calculate("2026-12-31","2027-01-01","10:00","11:00").billedDays,2);
  assert.equal(d.calculate("2026-03-28","2026-03-29","10:00","10:00").billedDays,1);
  w.close();
});

test("minimum 3 full days is independent of 3 billable days and does not alter return time",async()=>{
  const s=setup([row("one",3)],["one"]);
  s.search.pickup_date="2026-11-05";
  s.search.drop_date="2026-11-07";
  s.search.pickup_time="10:00";
  s.search.drop_time="11:00";
  s.w.document.querySelector("#searchBtn").click();
  await tick();
  assert.equal(s.searchCalls,0);
  assert.match(s.w.document.querySelector("#r24-minimum-overlay").textContent,/3 dni/);
  s.w.document.querySelector("#r24-minimum-accept").click();
  assert.equal(s.w.document.querySelector("#drop-date").value,"2026-11-08");
  assert.equal(s.searchCalls,1);
  const d=s.w.Ride24RentalDuration.calculate("2026-11-05","2026-11-08","10:00","11:00");
  assert.equal(d.billedDays,4);
  assert.equal(s.w.Ride24RentalDuration.meetsMinimum(d,3),true);
  s.dom.window.close();
});

test("minimum adjustment preserves earlier user-selected return time by extending the date",async()=>{
  const s=setup([row("one",3)],["one"]);
  s.search.pickup_date="2026-11-05";
  s.search.drop_date="2026-11-07";
  s.search.pickup_time="10:00";
  s.search.drop_time="09:00";
  s.w.document.querySelector("#searchBtn").click();
  await tick();
  s.w.document.querySelector("#r24-minimum-accept").click();
  assert.equal(s.w.document.querySelector("#drop-date").value,"2026-11-09");
  assert.equal(s.searchCalls,1);
  s.dom.window.close();
});


test("Edge shared duration matches WEB for exact and partial rental days",()=>{
  const w=new JSDOM("",{url:"https://ride24.pl/",runScripts:"outside-only"}).window;
  w.eval(durationScript);
  const cases=[
    ["2026-11-05","2026-11-07","10:00","10:00"],
    ["2026-11-05","2026-11-07","10:00","11:00"],
    ["2026-11-05","2026-11-07","10:00","09:00"],
    ["2026-11-05","2026-11-05","10:00","18:00"],
    ["2026-12-31","2027-01-01","23:30","23:00"],
    ["2026-03-28","2026-03-29","09:00","09:00"]
  ];
  for (const [a,b,pt,rt] of cases) {
    const ui=w.Ride24RentalDuration.calculate(a,b,pt,rt);
    const server=rentalDuration(a,b,pt,rt);
    assert.equal(ui.billedDays,server.billedDays);
    assert.equal(ui.fullDays,server.fullDays);
    assert.equal(ui.elapsedMs,server.elapsedMs);
    for(const min of [1,2,3]) assert.equal(w.Ride24RentalDuration.meetsMinimum(ui,min),meetsMinimumRental(server,min));
  }
  w.close();
});

test("one rental partner requires 3 days in January and 5 days in June, using pickup month",async()=>{
 const partner={...row("one",3),seasonal:5,months:[6,7,8,9]};
 const s=setup([partner],["one"]);
 s.search.pickup_date="2027-01-10";
 s.search.drop_date="2027-01-13";
 s.w.document.querySelector("#searchBtn").click();
 await tick();
 assert.equal(s.searchCalls,1);
 assert.equal(s.w.document.querySelector("#r24-minimum-overlay"),null);
 s.search.pickup_date="2027-06-10";
 s.search.drop_date="2027-06-13";
 s.w.document.querySelector("#searchBtn").click();
 await tick();
 assert.equal(s.searchCalls,1);
 const modal=s.w.document.querySelector("#r24-minimum-overlay");
 assert.ok(modal?.classList.contains("r24-minimum-visible"));
 assert.match(modal.textContent,/5 dni/);
 modal.querySelector("#r24-minimum-accept").click();
 assert.equal(s.w.document.querySelector("#drop-date").value,"2027-06-15");
 assert.equal(s.searchCalls,2);
 s.dom.window.close();
});
test("another partner offering 3 days prevents unnecessary 5-day modal in June",async()=>{
 const one={...row("one",3),seasonal:5,months:[6]};
 const two=row("two",3);
 const s=setup([one,two],["one","two"]);
 s.search.pickup_date="2027-06-10";s.search.drop_date="2027-06-13";
 s.w.document.querySelector("#searchBtn").click();
 await tick();
 assert.equal(s.searchCalls,1);
 assert.equal(s.w.document.querySelector("#r24-minimum-overlay"),null);
 s.dom.window.close();
});
test("June minimum stays at 3 days when partner sets a lower seasonal number",async()=>{
 const one={...row("one",3),seasonal:2,months:[6]};
 const s=setup([one],["one"]);
 s.search.pickup_date="2027-06-10";s.search.drop_date="2027-06-12";
 s.w.document.querySelector("#searchBtn").click();await tick();
 assert.match(s.w.document.querySelector("#r24-minimum-overlay").textContent,/3 dni/);
 s.dom.window.close();
});

test("FAST minimum restriction is returned without requesting quotes, only on a supported route", () => {
  const block = apiSearch.slice(apiSearch.indexOf("// Avoid generating external API quotes below"), apiSearch.indexOf("// Arvent sells only"));
  assert.match(block, /!meetsMinimumRental\(duration, location\.partners\.min_rental_days\)/);
  assert.match(block, /uniquePartners\.delete\(partnerId\)/);
  assert.match(block, /api_provider === "kayfleet"/);
  assert.match(block, /resolveDropoffLocation\(/);
  assert.match(block, /dropoff\?\.external_id && location\.external_id/);
  assert.match(block, /reasons: \["min_rental_days"\]/);
  assert.match(block, /min_rental_days: Number\(location\.partners\.min_rental_days\)/);
});
test("FAST results notice preserves the search and offers an explicit date adjustment", () => {
  const dom = new JSDOM('<div id="cars"><p>Other supplier offer</p></div>', {url:"https://ride24.pl/results.html",runScripts:"outside-only"});
  const w = dom.window;
  w.eval(durationScript);
  const filters = {pickup_date:"2027-02-16",drop_date:"2027-02-17",pickup_time:"10:00",drop_time:"09:00",pickup_location:{id:"LCA"},drop_location:{id:"PFO"}};
  const duration = w.Ride24RentalDuration.calculate(filters.pickup_date,filters.drop_date,filters.pickup_time,filters.drop_time);
  const code = results.slice(results.indexOf("// A short rental is a restriction"),results.indexOf("// --- 🚀 KROK 4: ANALITYKA ---"));
  let reloads = 0;
  const render = new Function("document","window","localStorage","apiUnavailable","duration","filters","initialLang","container",code);
  const container = w.document.getElementById("cars");
  const browser = {Ride24RentalDuration:w.Ride24RentalDuration,location:{reload(){reloads++;}}};
  const notices = [{provider:"kayfleet",reasons:["min_rental_days"],min_rental_days:3}];
  render(w.document,browser,w.localStorage,notices,duration,filters,"pl",container);
  const notice = w.document.getElementById("kayfleet-minimum-notice");
  assert.match(notice.textContent,/3 pełnych dób/);
  assert.match(notice.textContent,/2027-02-20/);
  assert.match(container.textContent,/Other supplier offer/);
  assert.equal(w.localStorage.getItem("searchParams"),null);
  notice.querySelector("button").click();
  assert.deepEqual(JSON.parse(w.localStorage.getItem("searchParams")),{...filters,drop_date:"2027-02-20"});
  assert.equal(reloads,1);
  render(w.document,browser,w.localStorage,notices,{fullDays:3},filters,"en",container);
  assert.equal(w.document.getElementById("kayfleet-minimum-notice"),null);
  render(w.document,browser,w.localStorage,notices,duration,filters,"en",container);
  assert.match(w.document.getElementById("kayfleet-minimum-notice").textContent,/3 full rental days/);
  dom.window.close();
});

test("FAST lead-time warning does not hide other partner offers",()=>{
 const dom=new JSDOM('<div id="cars"><p>Other supplier offer</p></div>');
 const container=dom.window.document.getElementById("cars");
 const code=results.slice(results.indexOf('document.getElementById("kayfleet-lead-notice")?.remove();'),results.indexOf("// A short rental is a restriction"));
 const render=new Function("document","apiUnavailable","initialLang","container",code);
 render(dom.window.document,[{provider:"kayfleet",reasons:["min_lead_time"]}],"pl",container);
 assert.match(dom.window.document.getElementById("kayfleet-lead-notice").textContent,/48-godzinnym/);
 assert.match(container.textContent,/Other supplier offer/);
 render(dom.window.document,[{provider:"arvent_kolaycar",reasons:["min_lead_time"]}],"en",container);
 assert.equal(dom.window.document.getElementById("kayfleet-lead-notice"),null);
 dom.window.close();
});

const fastId="776e8e67-0d41-4349-801c-f48fecfdc1d5";
const cyprusLocation={location_name:"Airport",country:"Cyprus",city:"Larnaca"};
const fastRow={...row(fastId,3,true),...cyprusLocation};
function advanceSetup(partners,ids){
 const s=setup(partners,ids,{now:"2026-11-30T21:18:00Z",location:cyprusLocation});
 Object.assign(s.search,{pickup_date:"2026-12-01",drop_date:"2026-12-04",pickup_time:"10:00",drop_time:"10:00"});
 return s;
}
test("exclusive FAST route proposes earliest Cyprus half-hour slot before search, without partner name",async()=>{
 const s=advanceSetup([fastRow],[]);
 s.w.document.querySelector("#searchBtn").click();await tick();
 const overlay=s.w.document.querySelector("#r24-minimum-overlay");
 assert.equal(s.searchCalls,0);
 assert.match(overlay.textContent,/48 godzin/);
 assert.match(overlay.textContent,/2026-12-02 23:30/);
 assert.match(overlay.textContent,/2026-12-05 23:30/);
 assert.doesNotMatch(overlay.textContent,/fast rent|kayfleet/i);
 overlay.querySelector("#r24-minimum-accept").click();
 assert.equal(s.searchCalls,1);
 assert.equal(s.w.document.querySelector("#pickup-date").value,"2026-12-02");
 assert.equal(s.w.document.querySelector("#pickup-time").value,"23:30");
 assert.equal(s.w.document.querySelector("#drop-date").value,"2026-12-05");
 assert.equal(s.w.document.querySelector("#drop-time").value,"23:30");
 assert.deepEqual(Array.from(s.calendarCalls[0].dates),["2026-12-02","2026-12-05"]);
 s.dom.window.close();
});
test("another eligible supplier prevents forcing the FAST lead time",async()=>{
 const s=advanceSetup([fastRow,{...row("local",1),...cyprusLocation}],["local"]);
 s.w.document.querySelector("#searchBtn").click();await tick();
 assert.equal(s.searchCalls,1);assert.equal(s.w.document.querySelector("#r24-minimum-overlay"),null);
 s.dom.window.close();
});
test("lead-time dialog cancellation preserves original dates",async()=>{
 const s=advanceSetup([fastRow],[]);
 s.w.document.querySelector("#searchBtn").click();await tick();
 s.w.document.querySelector("#r24-minimum-cancel").click();
 assert.equal(s.searchCalls,0);
 assert.equal(s.w.document.querySelector("#pickup-date").value,"2026-10-25");
 s.dom.window.close();
});
test("advance notice also extends a too-short rental to full minimum",async()=>{
 const s=advanceSetup([fastRow],[]);
 s.search.drop_date="2026-12-02";
 s.w.document.querySelector("#searchBtn").click();await tick();
 assert.match(s.w.document.querySelector("#r24-minimum-dates").textContent,/2026-12-05 23:30/);
 s.dom.window.close();
});
