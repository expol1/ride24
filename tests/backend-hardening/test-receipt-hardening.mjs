import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { invoiceProfileErrors } from "../../assets/js/client-profile-required.mjs";

const source = readFileSync(new URL("../../supabase/functions/generate-receipt/index.ts",import.meta.url),"utf8").replace(/^import .*$/gm,"");
const js = stripTypeScriptTypes(source);
const html = readFileSync(new URL("../../klient.html",import.meta.url),"utf8");
const profile = {company_name:"Żółć Test",nip:"",street:"Testowa 1",postal_code:"70-123",city:"Szczecin"};
const issuer = "u";
const validPdf = new Blob(["%PDF-1.7\nTEST"]);
const fakePDF = { create: async () => ({registerFontkit(){},embedFont:async()=>({widthOfTextAtSize:(s,z)=>s.length*z*0.52}),embedPng:async()=>({}),addPage:()=>({getWidth:()=>595.28,getHeight:()=>841.89,drawRectangle(){},drawImage(){},drawLine(){},drawText(){}}),save:async()=>new Uint8Array(await validPdf.arrayBuffer())}) };

function harness(config={}, pdf= fakePDF, assets={}) {
  let handler, row = config.existing || null, serial=0;
  let booking={id:"b",client_id:config.otherOwner?"other":issuer,status:config.status||"paid",receipt_generated:!!config.flag,online_payment_pln:config.amountMismatch?30:45.12};
  let files = new Map(), writes=[], drawn=[];
  if (row && !config.missingFile) files.set(row.pdf_url,validPdf);
  const api = {
    auth:{getUser:async()=>config.noAuth?{error:"bad"}:{data:{user:{id:issuer}}}},
    from(table){
      let op="select", payload, eq={};
      const query={
        select(){return this},eq(k,v){eq[k]=v;return this},
        insert(x){op="insert";payload=x;return this},
        update(x){op="update";payload=x;return this},
        async maybeSingle(){
          if(table==="receipts")return config.lookupFail?{error:"lookup"}:{data:row};
          if(table==="user_invoice_profiles")return {data:config.profile===undefined?profile:config.profile};
          throw Error("Unexpected maybeSingle "+table);
        },
        async single(){
          if(table==="bookings" && op==="select")return {data:{...booking}};
          if(table==="payments")return config.noPayment?{error:"missing"}:{data:{amount:config.amount===undefined?45.12:config.amount,currency:config.currency||"PLN",status:"paid",created_at:"2026-12-22",stripe_session_id:"test"}};
          if(table==="receipts" && op==="insert"){
            writes.push("insert");
            if(config.race){
              row={booking_id:"b",user_id:issuer,receipt_number:"R24-RCH-000999",pdf_url:"receipts/R24-RCH-000999.pdf"};
              files.set(row.pdf_url,validPdf);
              return {error:{code:"23505"}};
            }
            if(config.insertFail)return {error:{code:"23503"}};
            if(config.networkFail)return {error:{message:"Connection lost"}};
            row={...payload};
            if(config.ambiguousCommit)return {error:{message:"Connection lost"}};
            return {data:row};
          }
          if(table==="bookings" && op==="update"){
            writes.push("update");
            if(config.updateFail)return {error:"write error"};
            if(config.updateNoRow)return {data:null};
            assert.equal(eq.id,"b");assert.equal(eq.client_id,issuer);assert.equal(eq.status,"paid");
            booking={...booking,...payload};return {data:{...booking}};
          }
          throw Error("Unexpected query "+table+" "+op);
        }
      };return query;
    },
    rpc:async()=>{writes.push("number");return config.numberFail?{error:"rpc"}:{data:"R24-RCH-"+String(++serial).padStart(6,"0")}},
    storage:{from(bucket){return {
      async download(path){
        if(bucket==="assets"){
          if(config.assetFail)return {error:"missing"};
          return {data:assets[path]||new Blob(["test"])};
        }
        return files.has(path)?{data:files.get(path)}:{error:"missing"};
      },
      async upload(path,bytes,options){
        writes.push("upload");assert.equal(options.upsert,false);
        if(config.uploadFail)return {error:"storage"};
        files.set(path,new Blob([bytes]));return {data:{path}};
      },
      async remove(paths){writes.push("remove");paths.forEach(p=>files.delete(p));return {data:paths}}
    }}}
  };
  new Function("serve","createClient","PDFDocument","fontkit","rgb","Deno",js)(
    fn=>handler=fn,()=>api,pdf,assets.fontkit||{},assets.rgb||((...c)=>c),{env:{get:()=>""}});
  return {config,writes,files,get row(){return row},get flag(){return booking.receipt_generated},
    async call(body={},method="POST"){
      const res=await handler(new Request("https://test.invalid",{method,headers:{Authorization:"Bearer mock","Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify({booking_id:"b",...body})}:{})}));
      return {status:res.status,data:await res.json()};
    }};
}
test("successful receipt is verified and retry returns the original number",async()=>{
  const h=harness();let first=await h.call();assert.equal(first.status,200);assert.equal(first.data.ok,true);
  assert.deepEqual(h.writes,["number","upload","insert","update"]);assert.ok(h.flag);
  assert.deepEqual(await h.call(),first);assert.equal(h.files.size,1);assert.equal(h.writes.filter(x=>x==="number").length,1);
});
for(const [name,config,expected] of [
  ["unauthenticated",{noAuth:true},401],["another customer",{otherOwner:true},403],["unpaid",{status:"pending"},409],
  ["missing paid payment",{noPayment:true},500],["null amount",{amount:null},400],["zero amount",{amount:0},400],
  ["non-PLN",{currency:"EUR"},400],["amount mismatch",{amountMismatch:true},409],["invalid invoice",{profile:{...profile,postal_code:"xxx"}},400],
  ["missing address",{profile:{...profile,street:""}},400],["missing asset",{assetFail:true},500],["number error",{numberFail:true},500],
  ["inconsistent existing flag",{flag:true},409],["read error",{lookupFail:true},500]
]){
  test(name,async()=>{const h=harness(config);const r=await h.call();assert.equal(r.status,expected);assert.notEqual(r.data.ok,true);assert.ok(!h.writes.includes("upload"));assert.ok(!h.writes.includes("insert"));});
}
test("malformed override never falls back to saved profile",async()=>{
  for(const override of [null,[],{...profile,postal_code:"x"},{...profile,nip:"1"},{...profile,company_name:"x".repeat(141)}]){
    const h=harness();assert.equal((await h.call({invoice_profile:override})).status,400);assert.equal(h.writes.length,0);
  }
});
test("frontend and backend share validation boundaries",async()=>{
  for(const [p,ok] of [[profile,true],[{...profile,nip:"1234567890"},true],[{...profile,nip:"12-34567890"},false],[{...profile,city:"a"},false],[{...profile,street:""},false],[{...profile,company_name:"a".repeat(141)},false],[{...profile,postal_code:"12345"},false]]){
    assert.equal(invoiceProfileErrors(p).length===0,ok);
    assert.equal((await harness().call({invoice_profile:p})).status,ok?200:400);
  }
});
test("upload failure does not insert record or mark booking",async()=>{
  const h=harness({uploadFail:true});assert.equal((await h.call()).status,500);assert.deepEqual(h.writes,["number","upload"]);assert.equal(h.flag,false);
});
test("definitive insert rejection removes only uploaded orphan",async()=>{
  const h=harness({insertFail:true});assert.equal((await h.call()).status,500);assert.equal(h.files.size,0);assert.equal(h.flag,false);
});
test("network ambiguity never deletes possibly committed PDF",async()=>{
  const h=harness({networkFail:true});assert.equal((await h.call()).status,500);assert.equal(h.files.size,1);assert.equal(h.flag,false);assert.ok(!h.writes.includes("remove"));
  const c=harness({ambiguousCommit:true});assert.equal((await c.call()).status,200);assert.equal(c.files.size,1);assert.equal(c.flag,true);
});
test("failed finalization reports failure and subsequent call recovers without new number",async()=>{
  const config={updateFail:true};const h=harness(config);assert.equal((await h.call()).status,500);assert.ok(h.row);assert.equal(h.flag,false);config.updateFail=false;
  assert.equal((await h.call()).status,200);assert.ok(h.flag);assert.equal(h.writes.filter(x=>x==="number").length,1);
});
test("silent update with no returned row is failure",async()=>{
  const h=harness({updateNoRow:true});assert.equal((await h.call()).status,500);assert.equal(h.flag,false);
});
test("concurrent insert conflict preserves winning PDF and number",async()=>{
  const h=harness({race:true});const r=await h.call();assert.equal(r.status,200);assert.equal(r.data.receipt_number,"R24-RCH-000999");assert.equal(h.files.size,1);assert.ok(h.files.has("receipts/R24-RCH-000999.pdf"));
});
test("existing receipt missing its file never reports success",async()=>{
  const h=harness({existing:{booking_id:"b",user_id:issuer,receipt_number:"R24-RCH-000999",pdf_url:"receipts/R24-RCH-000999.pdf"},missingFile:true});
  assert.equal((await h.call()).status,500);assert.equal(h.writes.length,0);
});
test("wrong HTTP method rejected",async()=>assert.equal((await harness().call({},"GET")).status,405));
test("client passes the exact reviewed snapshot, never saves it when single-use",()=>{
  assert.match(html,/invoice_profile: confirmation\.profile/);
  const save=html.slice(html.indexOf("window.saveInvoiceData = async function()"),html.indexOf("window.deleteInvoiceData = async function()"));
  assert.ok(save.indexOf("invoiceProfileErrors(payload)")<save.indexOf("if (!shouldRemember)"));
  assert.ok(save.indexOf("if (!shouldRemember)")<save.indexOf(".upsert(payload"));
  assert.match(save,/singleUseInvoice = \{userId: currentUser.id, profile: invoiceSnapshot\(payload\)\};[\s\S]*?return;/);
  assert.match(save,/JSON.stringify\(invoiceSnapshot\(saved\)\) !== JSON.stringify\(invoiceSnapshot\(payload\)\)/);
  assert.match(html,/data\?\.ok !== true \|\| !data\.receipt_number/);
});
export {harness,profile};

test("single-use form and confirmation use current reviewed data, not saved data",async()=>{
  const {JSDOM}=await import("jsdom");
  const dom=new JSDOM(html,{url:"https://ride24.pl/klient.html"});
  const w=dom.window,d=w.document;const toasts=[],calls=[],changes=[];
  let saved={...profile,company_name:"Saved Company"},failSave=false,failGenerate=false;
  w.r24ClientProfileReady=true;w.r24SetProfileSectionMode=()=>{};w.showToast=(msg,type)=>toasts.push({msg,type});w.switchTab=()=>{};w.confirm=()=>true;
  const db={from(table){
    let payload;
    return {select(){return this},eq(){return this},order(){return this},limit(){return this},
      async maybeSingle(){return {data:table==="bookings"?{id:"b",status:"paid",receipt_generated:false}:table==="receipts"?null:saved}},
      upsert(p){changes.push(p);payload=p;return this},
      async single(){if(failSave)return {data:null,error:"failed"};saved={...payload};return {data:saved}},
      delete(){saved=null;return this}};
  },functions:{async invoke(name,req){calls.push(req.body);return failGenerate?{data:{ok:false}}:{data:{ok:true,receipt_number:"TEST"}};}}};
  const form=html.slice(html.indexOf("let singleUseInvoice = null;"),html.indexOf("        function r24ProfileCountryPicker()"));
  const modal=html.slice(html.indexOf("        function hasCompleteInvoiceProfile(profile)"),html.indexOf("        window.downloadVoucher = async function"));
  new Function("window","document","localStorage","db","currentUser","invoiceProfileErrors","loadClientBookings",form+modal)(w,d,w.localStorage,db,{id:"u"},invoiceProfileErrors,async()=>{});
  await w.loadInvoiceData();
  assert.equal(d.getElementById("invoice-company").value,"Saved Company");
  d.getElementById("invoice-company").value="One-time Company";
  d.getElementById("invoice-remember").checked=false;
  await w.saveInvoiceData();assert.equal(changes.length,0);
  assert.equal(saved.company_name,"Saved Company");
  await w.loadInvoiceData();assert.equal(d.getElementById("invoice-company").value,"One-time Company");
  await w.requestReceipt("b");
  assert.equal(d.getElementById("receiptSummaryCompany").textContent,"One-time Company");
  failGenerate=true;await w.confirmGenerateReceipt();
  assert.equal(toasts.at(-1).type,"error");
  failGenerate=false;await w.confirmGenerateReceipt();
  assert.equal(calls.at(-1).invoice_profile.company_name,"One-time Company");
  assert.equal(toasts.at(-1).type,"success");
  await w.loadInvoiceData();assert.equal(d.getElementById("invoice-company").value,"Saved Company");
  d.getElementById("invoice-company").value="New saved Company";d.getElementById("invoice-remember").checked=true;
  await w.saveInvoiceData();assert.equal(changes.length,1);assert.equal(saved.company_name,"New saved Company");
  failSave=true;await w.saveInvoiceData();assert.equal(toasts.at(-1).type,"error");
  dom.window.close();
});
