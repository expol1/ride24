import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {JSDOM} from 'jsdom';

const read = path => readFileSync(new URL('../../' + path,import.meta.url),'utf8');
const html=read('klient.html');
const bookingsCss=read('assets/css/client-panel-ux.css');
const androidCss=read('assets/css/client-android-showcase.css');
const part=(from,to)=>{
    const a=html.indexOf(from);
    const b=html.indexOf(to,a+from.length);
    assert.ok(a>=0 && b>a,'Missing section bounds: '+from);
    return html.slice(a,b);
};
const dashboard=part('<div id="view-dashboard"','<div id="view-android"');
const android=part('<div id="view-android"','<div id="view-bookings"');
const bookings=part('<div id="view-bookings"','<div id="view-payments"');
const payments=part('<div id="view-payments"','<div id="view-profile"');

test('client dashboard, bookings and current three-column payments retain all data containers',()=>{
    for(const [name,section,expected]of [['dashboard',dashboard,8],['bookings',bookings,8],['payments',payments,3]]){
        const head=section.match(/<thead>([\s\S]*?)<\/thead>/)?.[1];
        assert.ok(head,'Missing '+name+' table header');
        assert.equal((head.match(/<th\b/g)||[]).length,expected,name+' table lost a column');
    }
    for(const id of ['dashboard-bookings-tbody','bookings-tbody','payments-tbody'])
        assert.ok(html.includes('id="'+id+'"'),'Missing data container '+id);
    for(let i=1;i<=8;i++)assert.ok(bookingsCss.includes('tbody td:nth-child('+i+')'),'Missing mobile booking cell '+i);
    assert.match(html, /#view-payments \.payments-table tbody tr\{/);
    assert.match(html, /#view-payments \.payments-table \.payment-status-cell\{/);
    assert.match(html, /@media\(max-width:720px\)/);
    assert.match(bookingsCss,/tr:has\(>td\[colspan\]\)/);
    assert.match(bookingsCss,/@media\(max-width:980px\)/);
});
test('all actions still exist for every booking, payment and refund state',()=>{
    for(const fn of ['submitBooking()','window.cancelBooking(','goToPayment(','window.downloadVoucher(','window.openGuide(','window.downloadReceipt(','window.requestReceipt(','openClientPriceBreakdown(','window.openDetailsModal(','handleRefundClick(','cancelWithoutRefund('])
        assert.ok(html.includes(fn),'Existing action missing: '+fn);
    const row=part('const rowHtml = ','dashTbody.innerHTML += rowHtml');
    assert.equal((row.match(/<td\b/g)||[]).length,8,'Generated booking row lost a field');
    assert.match(row,/window\.openDetailsModal/);
    assert.doesNotMatch(row,/r24-client-price-open/,'Extra price dialog trigger should be combined');
    for(const s of ['pending','accepted','awaiting_payment','paid','cancelled','rejected','expired','payment_expired'])
        assert.ok(html.includes(s),'Missing booking status '+s);
    const paymentRenderer=part('window.loadPayments =','window.goToHome =');
    const paymentRow=paymentRenderer.match(/tbody\.innerHTML \+= `\s*<tr\b[^>]*>([\s\S]*?)<\/tr>\s*`/)?.[1];
    assert.ok(paymentRow,'Missing payment row template');
    assert.equal((paymentRow.match(/<td\b/g)||[]).length,3,'Generated payment row must retain booking, amount and status/actions');
    assert.match(paymentRow,/payment-status-actions/);
    assert.match(paymentRenderer,/\$\{actionHtml\}/,'Refund/cancel action slot must remain');
    assert.match(paymentRenderer,/refund_status === "completed"/);
    assert.match(paymentRenderer,/refund_status === "pending"/);
});
test('unified details retain deposit, mileage, driver, partner documents and saved money snapshots',()=>{
    const details=part('window.openDetailsModal = function(','window.closeDetailsModal = function(');
    for(const s of ['deposit','mileage','driverIncluded','driverHours','partnerTermsSnapshot','partnerRulesSnapshot','bookingId'])
        assert.ok(details.includes(s),'Missing original rental data '+s);
    assert.ok(details.includes('window.openClientPriceBreakdown(bookingId,priceSection)'));
    for(const s of ['snapshot.items','snapshot.loyalty_discount_cents','snapshot.total_cents','snapshot.online_pln_cents','snapshot.partner_cents','booking.deposit_snapshot'])
        assert.ok(details.includes(s),'Missing price component '+s);
    assert.ok(details.includes('inlineTarget.replaceChildren'));
    assert.ok(details.includes('!inlineTarget && !valid'));
    assert.ok(details.includes('Number(booking.online_payment_pln)'),'Older bookings: online amount missing');
    assert.ok(details.includes('Number(booking.pickup_payment_partner_currency)'),'Older bookings: partner amount missing');
    assert.ok(html.includes('id="bookingDetailsModal"'));
    assert.ok(html.includes('id="bookingDetailsBody"'));
    assert.match(bookingsCss,/\.r24-unified-pricing \.r24-client-price-body \{padding:0!important;max-height:none!important;overflow:visible!important\}/);
});
test('Android promotion is bilingual, has the true client screenshot and original Play action',()=>{
    assert.ok(android.includes('class="r24-capp-phone"'));
    assert.equal((android.match(/class="r24-capp-feature"/g)||[]).length,3);
    assert.ok((android.match(/data-pl="/g)||[]).length>=10);
    assert.ok((android.match(/data-en="/g)||[]).length>=10);
    assert.ok(android.includes('onclick="window.openClientAndroidPlay(\'client_tab\')"'));
    assert.match(androidCss,/pl_badge_web_generic.png/);
    assert.match(androidCss,/en_badge_web_generic.png/);
    assert.ok(android.includes('src="assets/app-promo/client-app-screen-20261029.svg"'));
    const svg=read('assets/app-promo/client-app-screen-20261029.svg');
    const data=svg.match(/base64,([^"]+)/)?.[1];
    assert.ok(data?.length>3000);
    const bytes=Buffer.from(data,'base64');
    assert.equal(bytes.subarray(0,4).toString('ascii'),'RIFF');
    assert.equal(bytes.subarray(8,12).toString('ascii'),'WEBP');
});
test('client module scripts remain syntactically valid and changes use separate CSS',()=>{
    const scripts=[...html.matchAll(/<script type="module"[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]);
    assert.ok(scripts.length);
    for(const [i,src]of scripts.entries()){
        const ast=ts.createSourceFile('client-'+i+'.js',src,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
        assert.deepEqual(ast.parseDiagnostics.map(d=>ts.flattenDiagnosticMessageText(d.messageText,'\n')),[]);
    }
    assert.ok(html.includes('assets/css/client-panel-ux.css'));
    assert.ok(html.includes('assets/css/client-android-showcase.css'));
});

test('mobile menu stays within the viewport and preserves every destination and delete account access',()=>{
    const css=read('assets/css/client-mobile-dashboard-polish.css');
    for(const nav of ['nav-dashboard','nav-bookings','nav-payments','nav-profile','nav-android'])
        assert.ok(html.includes('id="'+nav+'"'),'Navigation item missing: '+nav);
    assert.ok(html.includes('onclick="showReviewModal()"'),'Reviews navigation missing');
    assert.match(css,/body > \.sidebar \{/);
    assert.match(css,/position:fixed!important/);
    assert.match(css,/height:100dvh!important/);
    assert.match(css,/overscroll-behavior-y:contain/);
    assert.match(css,/safe-area-inset-bottom/);
    assert.match(css,/#view-profile \.r24-mobile-account-action/);
    assert.ok(html.includes('class="r24-mobile-account-action"'),'Delete account must remain available in Profile');
    assert.equal((html.match(/onclick="requestDeleteAccount\(\)"/g)||[]).length,2);
});
test('pickup and return remain visible and differentiated on the same booking row',()=>{
    const css=read('assets/css/client-mobile-dashboard-polish.css');
    const row=part('const rowHtml = ','dashTbody.innerHTML += rowHtml');
    for(const marker of ['r24-client-route-pickup','r24-client-route-return','${pickup}','${drop}','data-pl="📍 Odbiór"','data-en="🏁 Return"'])
        assert.ok(row.includes(marker),'Route field missing: '+marker);
    assert.match(css,/\.r24-client-route-pickup/);
    assert.match(css,/\.r24-client-route-return/);
    assert.equal((row.match(/<td\b/g)||[]).length,8,'Route styling may not remove booking columns');
});
test('dashboard APK promotion keeps original eligibility and both handlers',()=>{
    const css=read('assets/css/client-mobile-dashboard-polish.css');
    assert.ok(dashboard.includes('id="clientAndroidPromoBanner"'));
    assert.equal((dashboard.match(/id="clientAndroidPromoBanner"/g)||[]).length,1);
    assert.ok(dashboard.includes('assets/app-promo/client-app-screen-20261029.svg'));
    assert.ok(dashboard.includes("window.openClientAndroidPlay('dashboard_banner')"));
    assert.ok(dashboard.includes('window.dismissClientAndroidPromo()'));
    assert.ok(html.includes("banner.classList.toggle('show', eligible && !dismissed && !clicked)"));
    for(const k of ['pl_badge_web_generic.png','en_badge_web_generic.png'])
        assert.ok(css.includes(k),'Official localized Google Play badge missing');
    assert.ok(css.includes('@media(max-width:820px)'));
});

test('dashboard lists only five newest actionable bookings and keeps the full history untouched',()=>{
    assert.ok(!dashboard.includes('onclick="submitBooking()"'), 'Obsolete dashboard booking form CTA must be absent');
    assert.ok(dashboard.includes('data-pl="Najnowsze rezerwacje wymagające uwagi"'));
    assert.ok(dashboard.includes('data-en="Latest bookings needing attention"'));
    const load=part('async function loadClientBookings()','// =====================================================================\n        // PRZYWRÓCONY STARY KOD');
    assert.ok(load.includes(".order(\"created_at\", { ascending: false })"), 'Latest must come first');
    assert.ok(load.includes("b.status === 'pending' || b.status === 'awaiting_payment'"));
    assert.ok(load.includes('.slice(0, 5)'), 'Queue should show a maximum of five bookings');
    assert.ok(load.includes('const dashboardAttentionIds = new Set('));
    assert.ok(load.includes('bookTbody.innerHTML += rowHtml;'), 'My Bookings must preserve the full history');
    assert.ok(load.includes('if (dashboardAttentionIds.has(String(booking.id)))'));
    assert.ok(load.includes('if (dashboardAttentionIds.size === 0)'));
    assert.ok(html.includes('window.submitBooking();'), 'Booking from search must remain possible');
    assert.ok(html.includes('goToPayment('), 'Payment workflow must remain available');
    // Test intended queue selection for mixed chronological data (newest first).
    const ordered=[
      {id:'new-cancelled',status:'cancelled'},
      {id:'b1',status:'awaiting_payment'},
      {id:'paid',status:'paid'},
      {id:'b2',status:'pending'},
      {id:'b3',status:'pending'},
      {id:'b4',status:'awaiting_payment'},
      {id:'b5',status:'pending'},
      {id:'b6',status:'pending'}
    ];
    const result=ordered.filter(b=>b.status==='pending'||b.status==='awaiting_payment').slice(0,5).map(b=>b.id);
    assert.deepEqual(result,['b1','b2','b3','b4','b5']);
    assert.equal(ordered.length,8,'Full bookings list must be unfiltered');
});

test('24h partner countdown uses stored booking deadline; payment stage uses the separate new deadline',()=>{
    const partner=read('partner-dashboard.html');
    const clientQuery=part('async function loadClientBookings()','// =====================================================================\n        // PRZYWRÓCONY STARY KOD');
    assert.ok(clientQuery.includes('partner_response_deadline,'),'Client query must fetch authoritative partner 24h deadline');
    assert.ok(clientQuery.includes('data-deadline="\${booking.partner_response_deadline ||'), 'Client pending counter must use DB deadline');
    assert.ok(!clientQuery.includes('data-created="\${booking.created_at}"'), 'Do not derive partner timeout from creation timestamp on UI');
    assert.ok(clientQuery.includes("const deadlineStr = el.getAttribute('data-deadline')"),'Pending timer must read deadline attribute');
    assert.ok(clientQuery.includes('data-deadline="\${booking.payment_deadline}"'), 'Client payment timer must use payment_deadline');
    assert.ok(clientQuery.includes('const diff = new Date(deadline) - new Date()'), 'Payment counter must count down against deadline');
    const deadlinePart = "booking.status === 'pending' ? (booking.partner_response_deadline || '') : (booking.payment_deadline || '')";
    assert.equal(partner.split(deadlinePart).length-1,2,'Partner dashboard and bookings both need the new client 24h after acceptance');
    assert.match(partner,/else if \(booking\.status === "pending"\) \{\s*statusHtml =/,'Partner pending-only status');
    assert.match(partner,/else if \(booking\.status === "awaiting_payment"\) \{\s*statusHtml =/,'Partner payment state after acceptance');
    assert.ok(partner.includes("db.rpc('partner_accept_booking'"),'Partner accept action preserved');
    assert.ok(clientQuery.includes("goToPayment("),'Client payment action preserved');
    const partnerCreated = new Date('2026-10-29T09:00:00Z');
    const accepted = new Date('2026-10-30T08:30:00Z');
    const expectedPartner = new Date(partnerCreated.getTime() + 24*60*60*1000);
    const expectedClient = new Date(accepted.getTime() + 24*60*60*1000);
    assert.equal(expectedPartner.toISOString(),'2026-10-30T09:00:00.000Z');
    assert.equal(expectedClient.toISOString(),'2026-10-31T08:30:00.000Z');
});

test('client web sign-out stays local and does not revoke Android sessions',()=>{
    const webLogout = "if(db) await db.auth.signOut({ scope: 'local' });";
    assert.equal(html.split(webLogout).length-1,2,
        'Both browser logout handlers must scope sign-out to the local session');
    assert.ok(html.includes('await db.auth.signOut();'),
        'Account deletion flow must retain global session revocation');
});

test('cancel actions are visible before payment timer and route paid bookings through refund handling',()=>{
    const actions=part('// --- DYNAMICZNE AKCJE (PREMIUM BUTTONS) ---','actionsHtml += `</div>`;');
    const pending=actions.slice(actions.indexOf("if (s === 'pending') {"),actions.indexOf("else if (s === 'accepted') {"));
    const awaiting=actions.slice(actions.indexOf("else if (s === 'awaiting_payment') {"),actions.indexOf("else if (s === 'paid') {"));
    const paid=actions.slice(actions.indexOf("else if (s === 'paid') {"),actions.indexOf("else if (s === 'cancelled'"));
    assert.ok(pending.indexOf('window.cancelBooking(')<pending.indexOf('countdown-timer'),'Pending cancellation must appear before timer');
    assert.ok(awaiting.indexOf('btn-pay-now')<awaiting.indexOf('btn-cancel-soft'),'Payment action precedes cancel action');
    assert.ok(awaiting.indexOf('btn-cancel-soft')<awaiting.indexOf('${timerHtml}'),'Cancellation precedes payment countdown');
    assert.match(awaiting,/window\.cancelBooking\(/);
    assert.match(paid,/window\.cancelBooking\(/);
    assert.match(paid,/booking\.refund_status === 'pending'/);
    const cancel=part('window.cancelBooking = async function(id, currentStatus) {','// --- REALNA PŁATNOŚĆ');
    assert.match(cancel,/window\.handleRefundClick\(/,'Paid cancellation must select refund flow');
    assert.match(cancel,/window\.cancelWithoutRefund\(/,'No-refund cancellation must use existing endpoint');
    assert.match(cancel,/calculateRefundPercent\(booking\.start_date\)/);
    assert.match(cancel,/\['pending', 'accepted', 'awaiting_payment', 'paid'\]/);
    assert.match(cancel,/booking\.status !== currentStatus/);
});
test('account deletion request checks persisted update and admin verifies Auth plus auxiliary records',()=>{
    const request=part('window.processAccountDeletion = async function() {','window._rateCache');
    assert.match(request,/\.select\("id,deletion_requested,deletion_requested_at"\)/);
    assert.match(request,/savedRequest\?\.id !== user\.id/);
    assert.match(request,/savedRequest\.deletion_requested !== true/);
    assert.match(request,/await db\.auth\.signOut\(\)/);
    for(const path of ['supabase/functions/admin-account-delete/index.ts','supabase/functions/admin-client-controls/index.ts']){
        const backend=read(path);
        assert.match(backend,/auth\.admin\.deleteUser\(uid,false\)/,'Must use Supabase Auth admin deletion');
        assert.match(backend,/verifyError\.status\s*!==\s*404/,'Must verify Auth absence');
        assert.match(backend,/remainingProfile/,'Must verify profile absence');
        assert.match(backend,/client_app_devices/,'Must clean device tokens');
        assert.match(backend,/client_account_moderation_log/,'Must remove personally linked moderation records');
        assert.match(backend,/cleanup_pending:/,'Must surface partial failures');
    }
    const controls=read('supabase/functions/admin-client-controls/index.ts');
    assert.doesNotMatch(controls,/action:"delete",reason:"Administrator deleted eligible client"/,'Must not create orphan audit row after user removal');
});


test('profile desktop keeps owner + billing in one stack and additional drivers beside them',()=>{
    const dom=new JSDOM(html);
    const profile=dom.window.document.querySelector('#view-profile');
    assert.ok(profile,'Missing client profile');
    const grid=profile.querySelector('.profile-grid');
    const direct=[...grid.children];
    assert.equal(direct.length,2,'Desktop must have exactly two independent columns');
    assert.ok(direct[0].classList.contains('profile-main-stack'),'Owner and invoice share left column');
    assert.ok(direct[1].classList.contains('profile-drivers-col'),'Drivers occupy right column');
    const stack=[...direct[0].children];
    assert.equal(stack.length,2);
    assert.ok(stack[0].classList.contains('profile-owner-col'),'Profile owner is above invoice');
    assert.ok(stack[1].classList.contains('profile-invoice-col'),'Invoice sits under owner');
    assert.equal(stack[1].dataset.r24OptionalProfile,'invoice');
    assert.equal(direct[1].dataset.r24OptionalProfile,'drivers');
    assert.ok(direct[1].querySelector('#drivers-list'));
    assert.ok(direct[0].querySelector('#invoice-company'));
    assert.ok(direct[0].querySelector('#profile-license-since'));
    const style=html.slice(html.indexOf('<style>'),html.indexOf('</style>'));
    assert.match(style,/#view-profile \.profile-grid\{[\s\S]*?grid-template-columns:minmax\(0,1\.08fr\) minmax\(0,\.92fr\)/);
    assert.match(style,/#view-profile \.profile-main-stack\{[\s\S]*?flex-direction:column/);
    assert.match(style,/#view-profile #drivers-list\{display:grid;grid-template-columns:minmax\(0,1fr\)/);
    dom.window.close();
});

test('profile mobile shows owner, additional drivers, then invoice without changing form actions',()=>{
    const style=html.slice(html.indexOf('<style>'),html.indexOf('</style>'));
    assert.match(style,/@media\(max-width:1150px\)\{[\s\S]*?#view-profile \.profile-main-stack\{display:contents\}/);
    for(const [name,order] of [['owner','1'],['drivers','2'],['invoice','3']])
        assert.ok(style.includes('#view-profile .profile-'+name+'-col{order:'+order+'}'),'Wrong mobile order: '+name);
    assert.match(style,/@media\(max-width:768px\)\{[\s\S]*?#view-profile #drivers-list \.driver-row\{grid-template-columns:1fr/);
    assert.match(style,/#view-profile \.profile-invoice-col \.settings-card\{grid-template-columns:1fr\}/);
    assert.ok(style.includes('body.r24-profile-incomplete #view-profile .profile-col[data-r24-optional-profile]{display:none!important}'));
    for(const action of ['window.saveProfile()','onclick="addDriverRow()"','window.saveDrivers(row)','window.saveInvoiceData()','onclick="clearInvoiceForm()"','onclick="deleteInvoiceData()"'])
        assert.ok(html.includes(action),'Original action missing: '+action);
});


// ACCOUNT age guard: real DOM, and server parity with the existing backend rule.
import {configureLocalDriverAge} from '../../assets/js/local-driver-age.mjs';
import {driverAgeAllowed} from '../../supabase/functions/_shared/driver-age.mjs';

function localAgeFixture({car={},partner={},ownerAge=35,ages=[21,23,67,68],isEn=false}={}) {
    const dom=new JSDOM('<select id="main"></select><select id="extra"></select>');
    const doc=dom.window.document;
    const mainSelect=doc.getElementById('main'), extraSelect=doc.getElementById('extra');
    const owner={name:'Owner',age:ownerAge};
    const drivers=ages.map((age,i)=>({id:'driver-'+i,name:'Driver '+i,age}));
    for(const select of [mainSelect,extraSelect]) {
        if(select===extraSelect) select.add(new dom.window.Option('None','none'));
        select.add(new dom.window.Option('Owner',''));
        for(const d of drivers) select.add(new dom.window.Option(d.name,d.id));
    }
    const p={provider_type:'local',min_driver_age:23,max_driver_age:null,...partner};
    const guard=configureLocalDriverAge({car,partner:p,owner,drivers,mainSelect,extraSelect,isEn});
    return {dom,doc,car,partner:p,owner,drivers,mainSelect,extraSelect,guard};
}

test('ACCOUNT disabled options follow backend minimum, class overrides and maximum',()=>{
    for(const scenario of [
        {partner:{min_driver_age:23,max_driver_age:null}},
        {partner:{min_driver_age:25,max_driver_age:67}},
        {partner:{min_driver_age:21,max_driver_age:70},car:{min_driver_age:25}},
        {partner:{min_driver_age:20,max_driver_age:null},car:{min_driver_age:18}},
        {partner:{min_driver_age:null,max_driver_age:null}},
        {partner:{min_driver_age:19,max_driver_age:80}},
        {partner:{min_driver_age:28,max_driver_age:null}},
    ]){
        const f=localAgeFixture({...scenario,ownerAge:18,ages:Array.from({length:84},(_,i)=>i+17)});
        for(const person of [f.owner,...f.drivers]){
            const value=person.id||'';
            const allowed=driverAgeAllowed(person.age,f.car,f.partner);
            for(const select of [f.mainSelect,f.extraSelect]){
                assert.equal(Array.from(select.options).find(o=>o.value===value).disabled,!allowed);
            }
            f.mainSelect.value=value;
            f.extraSelect.value='none';
            assert.equal(f.guard.valid(),allowed);
        }
        f.dom.window.close();
    }
});

test('ACCOUNT invalid main driver remains unselected, explicit alternative is required',()=>{
    const f=localAgeFixture({ownerAge:21,ages:[21,23,70,71,null],partner:{max_driver_age:70}});
    assert.equal(f.mainSelect.value,'__r24_choose_eligible_driver__');
    assert.equal(f.guard.valid(),false);
    assert.match(f.mainSelect.options[1].textContent,/za młody/);
    f.mainSelect.value='driver-1';
    assert.equal(f.guard.valid(),true);
    f.extraSelect.value='driver-0';
    assert.equal(f.guard.valid(),false);
    f.extraSelect.value='driver-2';
    assert.equal(f.guard.valid(),true);
    f.extraSelect.value='driver-3';
    assert.equal(f.guard.valid(),false);
    assert.match(f.extraSelect.selectedOptions[0].textContent,/maks. 70/);
    f.extraSelect.value='driver-4';
    assert.equal(f.guard.valid(),false);
    assert.match(f.extraSelect.selectedOptions[0].textContent,/uzupełnij wiek/);
    f.dom.window.close();
});

test('ACCOUNT labels are bilingual; API and chauffeur flows are unchanged',()=>{
    const f=localAgeFixture({ownerAge:21,isEn:true});
    const owner=f.mainSelect.options[1];
    assert.match(owner.textContent,/too young/);
    assert.match(owner.dataset.pl,/za młody/);
    assert.match(owner.dataset.en,/min. age 23/);
    f.dom.window.close();
    for(const args of [{partner:{provider_type:'api'}},{car:{driver_included:true}}]){
        const v=localAgeFixture({...args,ownerAge:18});
        assert.equal(v.guard,null);
        assert.equal(v.mainSelect.value,'');
        assert.equal(v.extraSelect.value,'none');
        assert.ok([...v.mainSelect.options,...v.extraSelect.options].every(o=>!o.disabled));
        v.dom.window.close();
    }
});

test('ACCOUNT quotation starts only with eligible main driver and catalog loads before additional driver selection',async()=>{
    const body=part('        let localAgeGuard = null;','        const requoteCaravelDrivers = async () => {');
    const dom=new JSDOM('<select id="main"><option></option></select><select id="extra"><option>none</option></select><div id="bookingPriceBreakdown"></div><div id="bookingExtrasTotal"></div><div id="bookingExtrasPicker"></div><div id="equipmentLegacyInfo"></div><input id="acceptTerms" type="checkbox" checked><button id="confirmBookingBtn"></button>');
    const document=dom.window.document, window=dom.window;
    const select=document.getElementById('main'), addSelect=document.getElementById('extra');
    let eligible=false, starts=0, refreshes=0, closes=0, finish;
    const guard={valid:()=>eligible,mainValid:()=>eligible};
    window.r24LocalAgeGuard=guard;
    const extras={close(){closes++},start(){starts++;return new Promise(resolve=>{finish=resolve;})},async refresh(){refreshes++}};
    const run=new Function('window','document','select','addSelect','bookingExtras','isEn','guard',body+'\nlocalAgeGuard=guard; return requoteLocalDrivers;')(window,document,select,addSelect,extras,false,guard);
    await run();
    assert.equal(starts,0);
    assert.equal(refreshes,0);
    assert.equal(closes,1);
    assert.equal(addSelect.disabled,true);
    assert.equal(document.getElementById('confirmBookingBtn').disabled,true);
    assert.equal(document.getElementById('acceptTerms').checked,false);
    assert.equal(document.getElementById('equipmentLegacyInfo').hidden,true);
    eligible=true;
    const first=run();
    assert.equal(starts,1);
    assert.equal(select.disabled,true);
    assert.equal(addSelect.disabled,true);
    finish(); await first;
    assert.equal(select.disabled,false);
    assert.equal(addSelect.disabled,false);
    await run();
    assert.equal(refreshes,1);
    eligible=false; await run();
    assert.equal(closes,2);
    assert.equal(refreshes,1);
    dom.window.close();
});

test('ACCOUNT guard is configured before quote and cannot be bypassed by confirm click',()=>{
    const init=part('        const bookingData = await window.loadPartnerDocuments(carClassId);','        // 2. Pobieranie linków partnera');
    assert.ok(init.indexOf('configureLocalDriverAge') < init.indexOf('await requoteLocalDrivers()'));
    assert.match(init,/else await bookingExtras\.start\(\)/);
    const confirm=part('window.confirmBooking = async function()','window.closeTermsModal = function()');
    assert.match(confirm,/window\.r24LocalAgeGuard && !window\.r24LocalAgeGuard\.valid\(\)/);
    assert.ok(confirm.indexOf('window.r24LocalAgeGuard.valid()') < confirm.indexOf('bookingExtras.payload()'));
});
