import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {JSDOM} from "jsdom";
import {clientProfileErrors, additionalDriverErrors, invoiceProfileErrors, isFirstLicenceDate} from "../../assets/js/client-profile-required.mjs";
const html=readFileSync(new URL("../../klient.html",import.meta.url),"utf8");
const good={name:"Anna Kowalska",age:30,phone:"+48 502 123 456",country:"PL",license_since:"2018-02-16"};
const email="anna@example.com";

test("core profile must be fully complete, including original licence date and residence country",()=>{
  assert.deepEqual(clientProfileErrors(good,email,"2026-11-19"),[]);
  for(const [field,broken] of [["name","Anna"],["age",17],["age",121],["age",null],
    ["phone","123"],["country",""],["license_since",null],["license_since","2027-12-01"]]){
    const errors=clientProfileErrors({...good,[field]:broken},email,"2026-11-19");
    assert.ok(errors.length,field+" should not unlock the panel");
    assert.ok(errors.some(e=>e.id==="profile-"+(field==="license_since"?"license-since":field)),field+" field error missing");
  }
  assert.ok(clientProfileErrors(good,"bad", "2026-11-19").some(x=>x.id==="profile-email"));
  assert.equal(isFirstLicenceDate("2024-02-29","2026-11-19"),true);
  assert.equal(isFirstLicenceDate("2024-02-30","2026-11-19"),false);
});

test("optional driver requires all four fields before any save",()=>{
  const driver={name:"Jan Nowak",age:"26",phone:"+48 502 123 456",license_since:"2020-06-01"};
  assert.deepEqual(additionalDriverErrors(driver,"2026-11-19"),[]);
  for(const [key,value] of [["name",""],["age",""],["phone","000"],["license_since",""]])
    assert.ok(additionalDriverErrors({...driver,[key]:value},"2026-11-19").some(e=>e.field===key));
});

test("optional billing requires full address; NIP is optional but checked if present",()=>{
  const invoice={company_name:"Firma XYZ",nip:"",street:"Spacerowa 10",postal_code:"70-000",city:"Szczecin"};
  assert.deepEqual(invoiceProfileErrors(invoice),[]);
  assert.ok(invoiceProfileErrors({...invoice,postal_code:"70-00"}).some(e=>e.id==="invoice-postal"));
  assert.ok(invoiceProfileErrors({...invoice,company_name:""}).some(e=>e.id==="invoice-company"));
  assert.ok(invoiceProfileErrors({...invoice,nip:"123"}).some(e=>e.id==="invoice-nip"));
  assert.deepEqual(invoiceProfileErrors({...invoice,nip:"1234567890"}),[]);
});

test("client gate is fail-closed and uses SAVED profile, not unsaved form values",()=>{
  const doc=new JSDOM('<!doctype html><body class="r24-profile-checking"><div id="profile-setup-missing"></div>'+
    ['dashboard','bookings','payments','android'].map(id=>'<div id="nav-'+id+'"></div>').join('')+
    ['name','age','email','phone','license-since','country'].map(id=>'<input id="profile-'+id+'">').join('')+
    '<button id="profile-save-required" data-saved="1"></button><div id="drivers-list"></div></body>',{url:"https://ride24.pl/klient"});
  const w=doc.window, selected=[];
  w.switchTab=tab=>selected.push(tab);
  const start=html.indexOf('window.r24ClientProfileReady = false;');
  const end=html.indexOf('        let payments = [];',start);
  assert.ok(start>=0&&end>start);
  const gate=html.slice(start,end);
  new Function("window","document","localStorage","clientProfileErrors","currentUser",gate+";r24DriverListVerified=true;")(
    w,w.document,w.localStorage,clientProfileErrors,{email});
  assert.equal(w.r24ClientProfileReady,false);
  assert.equal(w.r24ApplyClientProfileGate({...good,license_since:null}),false);
  assert.ok(w.document.body.classList.contains("r24-profile-incomplete"));
  assert.equal(w.document.getElementById("nav-payments").getAttribute("aria-disabled"),"true");
  assert.equal(selected.at(-1),"profile");
  assert.equal(w.r24ApplyClientProfileGate(good),true);
  assert.equal(w.r24ClientProfileReady,true);
  assert.equal(w.document.body.classList.contains("r24-profile-checking"),false);
  assert.equal(w.document.getElementById("nav-payments").hasAttribute("aria-disabled"),false);
  doc.window.close();
});

test("checkout data is not fetched before profile gate verification",()=>{
  const init=html.slice(html.indexOf('document.addEventListener("DOMContentLoaded", async () => {'),html.indexOf('const deleteInput = document.getElementById',html.indexOf('document.addEventListener("DOMContentLoaded", async () => {')));
  const checked=init.indexOf('const profileReady = window.r24ApplyClientProfileGate');
  assert.ok(checked>0);
  assert.ok(init.indexOf('await loadClientBookings()')>checked);
  assert.ok(init.indexOf('await loadPayments()')>checked);
  assert.match(html,/if \(!window\.r24ClientProfileReady && tabId !== "profile"\)/);
  assert.match(html,/if \(!window\.r24ClientProfileReady\) return;\s*const dashTbody/);
  assert.match(html,/if \(!window\.r24ClientProfileReady\) return;\s*console\.log\("💰 loadPayments start"\)/);
  assert.match(html,/<body class="r24-profile-checking">/);
  assert.ok(html.includes('data-r24-optional-profile="drivers"'));
  assert.ok(html.includes('data-r24-optional-profile="invoice"'));
});

test("saves verify all fields before any database replacement, and unlock only after readback",()=>{
  const profile=html.slice(html.indexOf('window.saveProfile = async function()'),html.indexOf('window.addDriverRow = function'));
  assert.ok(profile.indexOf('clientProfileErrors(profileData,currentUser.email)')>=0 ||
    profile.indexOf('clientProfileErrors(profileData, currentUser.email)')>=0);
  assert.ok(profile.indexOf('clientProfileErrors(')<profile.indexOf('.upsert(profileData'));
  assert.ok(profile.indexOf('const verified = await loadUserProfile({preserveDrivers:true})')>=0);
  assert.ok(profile.indexOf('const verified = await loadUserProfile({preserveDrivers:true})')<profile.indexOf('window.r24ApplyClientProfileGate(verified'));
  const invoice=html.slice(html.indexOf('window.saveInvoiceData = async function()'),html.indexOf('window.deleteInvoiceData = async function()'));
  assert.ok(invoice.indexOf('invoiceProfileErrors(payload)')<invoice.indexOf('.upsert(payload'));
  const driver=html.slice(html.indexOf('window.saveDrivers=async function(targetRow=null)'),html.indexOf('window.cancelBooking = async function',html.indexOf('window.saveDrivers=async function(targetRow=null)')));
  assert.ok(driver.indexOf('additionalDriverErrors(candidate)')>=0);
  assert.ok(driver.indexOf('additionalDriverErrors(candidate)')<driver.indexOf('.upsert(payload'));
  assert.doesNotMatch(driver, /\.delete\(/);
});

import { licenceDisplay, licenceIso, maskLicenceDate, bindLicenceInput, bindCountryPicker, matchCountry, searchCountries } from "../../assets/js/client-profile-fields.mjs";

test("licence date shows DD-MM-YYYY, but persists valid ISO only; existing bounds stay intact",()=>{
  assert.equal(licenceDisplay("2010-07-05"),"05-07-2010");
  assert.equal(maskLicenceDate("05072010"),"05-07-2010");
  assert.equal(maskLicenceDate("050"),"05-0");
  assert.equal(licenceIso("05-07-2010","2026-12-18"),"2010-07-05");
  assert.equal(licenceIso("29-02-2024","2026-12-18"),"2024-02-29");
  assert.equal(licenceIso("01-01-1900","2026-12-18"),"1900-01-01");
  for (const bad of ["29-02-2023","31-04-2025","19-12-2026","01-13-2010","00-01-2020","01-01-1899","05-07-201","2010-07-05",""])
    assert.equal(licenceIso(bad,"2026-12-18"),null,bad);
  assert.equal(licenceDisplay("2024-02-30"),"");
});

test("numeric licence mask supports mid-field editing and backspace across separators",()=>{
  const dom=new JSDOM('<input type="text" inputmode="numeric">');
  const w=dom.window, input=w.document.querySelector("input");
  bindLicenceInput(input);
  input.value="05072010";
  input.setSelectionRange(8,8);
  input.dispatchEvent(new w.Event("input"));
  assert.equal(input.value,"05-07-2010");
  assert.equal(input.selectionStart,10);
  input.setSelectionRange(3,3);
  input.dispatchEvent(new w.InputEvent("beforeinput",{inputType:"deleteContentBackward",cancelable:true}));
  assert.equal(input.value,"00-72-010");
  input.value="05-07-2010";
  input.setSelectionRange(2,2);
  input.dispatchEvent(new w.InputEvent("beforeinput",{inputType:"deleteContentForward",cancelable:true}));
  assert.equal(input.value,"05-72-010");
  dom.window.close();
});

test("offline country list is complete, Poland is first, search works in PL and EN",()=>{
  assert.equal(searchCountries("","pl").length,249);
  assert.equal(searchCountries("","pl")[0][0],"PL");
  assert.equal(searchCountries("","en")[0][0],"PL");
  assert.equal(matchCountry("Polska")[0],"PL");
  assert.equal(matchCountry("POLAND")[0],"PL");
  assert.equal(matchCountry("PL")[0],"PL");
  assert.ok(searchCountries("wegry","pl").some(x=>x[0]==="HU"));
  assert.ok(searchCountries("germa","pl").some(x=>x[0]==="DE"));
  assert.ok(searchCountries("niem","en").some(x=>x[0]==="DE"));
  assert.equal(searchCountries("zzzz","pl").length,0);
});

test("country picker uses actual page markup, retains old values, rejects unknown entries and localizes",()=>{
  const dom=new JSDOM(html,{url:"https://ride24.pl/klient.html"});
  const w=dom.window, input=w.document.querySelector("#profile-country"), list=w.document.querySelector("#profile-country-options");
  let lang="pl";
  const picker=bindCountryPicker(input,()=>lang);
  assert.equal(picker.getValue(),"");
  input.focus();
  assert.equal(list.hidden,false);
  assert.equal(list.firstElementChild.textContent,"Polska");
  input.value="niem";
  input.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.ok([...list.children].some(el=>el.textContent==="Niemcy"));
  list.querySelector('[id$="-DE"]').click();
  assert.equal(input.value,"Niemcy");
  assert.equal(picker.getValue(),"Germany");
  assert.equal(list.hidden,true);
  lang="en";picker.refresh();
  assert.equal(input.value,"Germany");
  picker.set("PL");
  assert.equal(input.value,"Poland");
  assert.equal(picker.getValue(),"PL");
  picker.set("legacy custom value");
  assert.equal(picker.getValue(),"legacy custom value");
  input.value="unknown country";
  input.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.equal(picker.getValue(),"");
  assert.equal(list.textContent,"No countries found");
  picker.set("");
  input.readOnly=true;
  input.click();
  assert.equal(list.hidden,true);
  dom.window.close();
});

test("country selection supports keyboard and exact typed country, without selecting Poland by default",()=>{
  const dom=new JSDOM(html,{url:"https://ride24.pl/klient.html"});
  const w=dom.window, input=w.document.querySelector("#profile-country");
  const picker=bindCountryPicker(input,()=>"pl");
  input.focus();
  input.dispatchEvent(new w.KeyboardEvent("keydown",{key:"ArrowDown",cancelable:true}));
  input.dispatchEvent(new w.KeyboardEvent("keydown",{key:"Enter",cancelable:true}));
  assert.equal(input.value,"Polska");
  assert.equal(picker.getValue(),"Poland");
  input.value="Czechy";
  input.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.equal(picker.getValue(),"Czechia");
  dom.window.close();
});

test("profile and additional driver save paths convert display dates before existing required validation",()=>{
  assert.match(html,/license_since: licenceIso\(document\.getElementById\("profile-license-since"\)\?\.value\)/);
  assert.match(html,/license_since:licenceIso\(row\.querySelector\("\.driver-license-since"\)\?\.value\)/);
  assert.match(html,/country: r24ProfileCountryPicker\(\)\?\.getValue\(\)/);
  assert.match(html,/if\(licenseInput\) licenseInput\.value=licenceDisplay\(profile\.license_since\)/);
});

test("clicking a country in an already saved profile opens normal edit mode and the list, without saving",()=>{
  const dom=new JSDOM(html,{url:"https://ride24.pl/klient.html"});
  const w=dom.window, input=w.document.querySelector("#profile-country"), list=w.document.querySelector("#profile-country-options");
  const button=w.document.querySelector("#profile-save-required");
  const start=html.indexOf("function r24ProfileCountryPicker()");
  const end=html.indexOf("window.r24SetDriverMode = function", start);
  assert.ok(start>=0&&end>start);
  w.getClientLang=()=>"pl";
  let saves=0;
  w.saveProfile=()=>saves++;
  const picker=new Function("window","document","localStorage","bindCountryPicker",html.slice(start,end)+";return r24ProfileCountryPicker();")(
    w,w.document,w.localStorage,bindCountryPicker);
  picker.set("Poland");
  w.r24SetProfileSectionMode("owner",true);
  assert.equal(input.readOnly,true);
  input.focus();
  assert.equal(input.readOnly,true,"focus alone must not unlock an existing account");
  assert.equal(list.hidden,true);
  input.click();
  assert.equal(input.readOnly,false);
  assert.equal(button.dataset.saved,"0");
  assert.equal(button.textContent,"Zapisz profil");
  assert.equal(list.hidden,false);
  assert.equal(list.firstElementChild.textContent,"Polska");
  input.value="niem";
  input.dispatchEvent(new w.Event("input",{bubbles:true}));
  list.querySelector('[id$="-DE"]').click();
  assert.equal(input.value,"Niemcy");
  assert.equal(picker.getValue(),"Germany");
  assert.equal(saves,0,"selection must not auto-save");
  w.r24ToggleProfileSection("owner");
  assert.equal(saves,1,"explicit save still uses original save action");
  w.r24SetProfileSectionMode("owner",true);
  button.disabled=true;
  input.click();
  assert.equal(input.readOnly,true,"do not unlock while saving");
  assert.equal(list.hidden,true);
  button.disabled=false;
  input.dispatchEvent(new w.KeyboardEvent("keydown",{key:"Enter",cancelable:true}));
  assert.equal(input.readOnly,false);
  assert.equal(list.hidden,false);
  assert.equal(saves,1);
  dom.window.close();
});

// Exercise actual gate and profile/driver handlers against real page markup and a fake database.
// No live customer records are created or modified.
function gateHarness({verified=true, dbMode="success", ownerRead=good}={}) {
  const dom=new JSDOM(html,{url:"https://ride24.pl/klient.html"});
  const w=dom.window, d=w.document, writes=[], toasts=[], tabs=[];
  w.getClientLang=()=>"pl";
  w.applyClientLanguage=()=>{};
  w.switchTab=tab=>tabs.push(tab);
  w.showToast=(msg,type)=>toasts.push({msg,type});
  w.r24ClientBookingsLoaded=true;
  const db={from:table=>({
    upsert(payload){writes.push({table,payload}); return {select:()=>({single:async()=>dbMode==="error"?{error:new Error("db failure")}:{data:dbMode==="partial"?{...payload,license_since:null}:payload}})};},
    delete(){return {eq:()=>({eq:()=>({select:()=>({single:async()=>({data:{id:d.querySelector(".driver-entry").dataset.id}})})})})};}
  })};
  const gate=html.slice(html.indexOf("window.r24ClientProfileReady = false;"),html.indexOf("        let payments = [];"));
  const actions=html.slice(html.indexOf("function r24ProfileCountryPicker()"),html.indexOf("window.cancelBooking = async function"));
  new Function("window","document","localStorage","clientProfileErrors","additionalDriverErrors","licenceIso","licenceDisplay","bindCountryPicker","bindLicenceInput","currentUser","db","crypto","caravelProfileReturn","loadClientBookings","loadPayments","loadUserProfile",gate+actions+";r24DriverListVerified="+verified+";")(
    w,d,w.localStorage,clientProfileErrors,additionalDriverErrors,licenceIso,licenceDisplay,bindCountryPicker,bindLicenceInput,{id:"user",email},db,w.crypto,null,async()=>{},async()=>{},async(options)=>{assert.deepEqual(options,{preserveDrivers:true});w.r24SetProfileSectionMode("owner",clientProfileErrors(ownerRead,email).length===0);return ownerRead;});
  return {dom,w,d,writes,toasts,tabs,driver:()=>d.querySelector(".driver-entry")};
}
test("a complete saved owner cannot unlock while the stored driver list is unverified",()=>{
  const {dom,w}=gateHarness({verified:false});
  w.r24SetProfileSectionMode("owner",true);
  assert.equal(w.r24ApplyClientProfileGate(good),false);
  assert.ok(w.r24ClientProfileProblems.some(e=>e.id==="drivers-list"));
  dom.window.close();
});
test("legacy incomplete extra driver blocks navigation but remains accessible and repairable",async()=>{
  const {dom,w,d,driver,writes}=gateHarness();
  w.r24SetProfileSectionMode("owner",true);
  w.addDriverRow("Jan Nowak",26,"+48 502 123 456","driver-old","");
  assert.equal(w.r24ApplyClientProfileGate(good),false);
  assert.equal(d.body.classList.contains("r24-owner-incomplete"),false,"driver editor must remain visible");
  assert.equal(await w.saveDrivers(driver()),false);
  assert.equal(writes.length,0);
  driver().querySelector(".driver-license-since").value="01-06-2020";
  assert.equal(w.r24RefreshClientProfileGate(),false,"typed but unsaved");
  assert.equal(await w.saveDrivers(driver()),true);
  assert.equal(writes.length,1);
  assert.equal(driver().dataset.saved,"1");
  assert.equal(w.r24ClientProfileReady,true);
  dom.window.close();
});
test("optional blank row does not block; starting it blocks until complete persisted data or removal",async()=>{
  const {dom,w,driver,d}=gateHarness();
  w.r24SetProfileSectionMode("owner",true);
  assert.equal(w.r24ApplyClientProfileGate(good),true);
  w.addDriverRow();
  assert.equal(w.r24RefreshClientProfileGate(),true);
  const name=driver().querySelector(".driver-name");
  name.value="Jan";
  name.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.equal(w.r24ClientProfileReady,false);
  assert.equal(await w.saveDrivers(driver()),false);
  await w.removeDriver(driver().querySelector(".btn-icon-remove"));
  assert.equal(w.r24ClientProfileReady,true);
  assert.equal(d.querySelectorAll(".driver-entry").length,0);
  dom.window.close();
});
test("no unlock on failed or incomplete driver write, even with complete form",async()=>{
  for(const dbMode of ["error","partial"]){
    const {dom,w,driver}=gateHarness({dbMode});
    w.r24SetProfileSectionMode("owner",true);
    w.addDriverRow("Jan Nowak",26,"+48 502 123 456","","2020-06-01");
    assert.equal(w.r24ApplyClientProfileGate(good),false);
    assert.equal(await w.saveDrivers(driver()),false);
    assert.equal(driver().dataset.saved,"0");
    assert.equal(w.r24ClientProfileReady,false);
    dom.window.close();
  }
});
test("editing saved owner or additional driver re-locks panel until explicit save",()=>{
  const {dom,w,d,driver}=gateHarness();
  w.r24SetProfileSectionMode("owner",true);
  w.addDriverRow("Jan Nowak",26,"+48 502 123 456","driver-old","2020-06-01");
  assert.equal(w.r24ApplyClientProfileGate(good),true);
  w.r24ToggleDriverAction(driver().querySelector(".r24-driver-action"));
  assert.equal(w.r24ClientProfileReady,false);
  w.r24SetDriverMode(driver(),true);
  assert.equal(w.r24RefreshClientProfileGate(),true);
  w.r24ToggleProfileSection("owner");
  assert.equal(w.r24ClientProfileReady,false);
  assert.equal(d.body.classList.contains("r24-owner-incomplete"),false);
  dom.window.close();
});

test("owner save rejects each missing required field and cannot clear an unfinished driver",async()=>{
  const {dom,w,d,writes,driver}=gateHarness();
  w.r24SetProfileSectionMode("owner",false);
  w.r24ApplyClientProfileGate({...good,license_since:null});
  const fields={name:"Anna Kowalska",age:"30",phone:"+48 502 123 456",country:"Poland","license-since":"16-02-2018"};
  for(const [key,value] of Object.entries(fields))d.getElementById("profile-"+key).value=value;
  for(const [key,value] of Object.entries(fields)){
    const input=d.getElementById("profile-"+key);
    input.value="";
    await w.saveProfile();
    assert.equal(writes.length,0,key+" must stop the write");
    assert.equal(w.r24ClientProfileReady,false);
    input.value=value;
  }
  w.addDriverRow("Jan Nowak");
  await w.saveProfile();
  assert.equal(writes.length,1);
  assert.equal(w.r24ClientProfileReady,false,"owner save cannot bypass unfinished driver");
  assert.ok(driver());
  await w.removeDriver(driver().querySelector(".btn-icon-remove"));
  assert.equal(w.r24ClientProfileReady,true);
  dom.window.close();
});
test("checkout checks saved owner and all drivers before final booking write",()=>{
  const confirm=html.slice(html.indexOf("window.confirmBooking = async function()"),html.indexOf("window.closeTermsModal = function()"));
  assert.match(confirm,/if \(!window\.r24RefreshClientProfileGate\(\)\)/);
  assert.match(confirm,/clientProfileErrors\(ownerRead\.data,currentUser\.email\)/);
  assert.match(confirm,/driverRead\.data\.some\(d=>additionalDriverErrors\(d\)\.length\)/);
  assert.match(confirm,/driverRead\.data\.some\(d=>d\.id===id\)/);
});
