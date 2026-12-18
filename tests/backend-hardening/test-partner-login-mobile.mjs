import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, {url: 'https://ride24.pl/', runScripts: 'outside-only'});
const doc = dom.window.document;

test('mobile partner login disables expensive backdrop blur only inside a mobile media rule', () => {
    const style = doc.querySelector('#ride24-partner-login-mobile-performance');
    assert.ok(style, 'Mobile performance stylesheet missing');
    assert.match(style.textContent, /@media\s*\(max-width:\s*768px\)/);
    assert.match(style.textContent, /#partnerModal\s*\{[^}]*-webkit-backdrop-filter:\s*none\s*!important/s);
    assert.match(style.textContent, /#partnerModal\s*\{[^}]*backdrop-filter:\s*none\s*!important/s);
    assert.ok(doc.querySelector('#partnerModal [data-ride24-turnstile]'), 'Captcha must remain in the form');
    // Turnstile must not be scaled or clipped (mobile "Verification failed").
    for (const style of doc.querySelectorAll('style')) {
        assert.doesNotMatch(style.textContent, /turnstile[^{]*\{[^}]*(transform|overflow:\s*hidden)/i);
    }
    assert.ok(doc.querySelector('script[src^="assets/helper/turnstileWidget.js"]'));
    assert.equal(doc.querySelector('script[src^="https://challenges.cloudflare.com"]'), null, 'no implicit auto-render');
});

test('mobile browser receives proper login field hints without per-keystroke handlers', () => {
    const email = doc.getElementById('partner-email');
    const pass = doc.getElementById('partner-password');
    assert.equal(email.getAttribute('autocomplete'), 'username');
    assert.equal(email.getAttribute('autocapitalize'), 'none');
    assert.equal(email.getAttribute('inputmode'), 'email');
    assert.equal(pass.getAttribute('autocomplete'), 'current-password');
    for (const field of [email, pass]) {
        assert.equal(field.getAttribute('oninput'), null);
        assert.equal(field.getAttribute('onkeyup'), null);
    }
});

const start = html.indexOf('async function handleAuth()');
const end = html.indexOf('document.addEventListener("keydown", function(e)', start);
assert.ok(start >= 0 && end > start, 'Partner login functions missing');
const partnerLoginSource = html.slice(start, end);

function fixture({token='test-captcha-token', password='  exact password!  ', error=null, role="partner", session={user:{id:"test-user"}}} = {}) {
    const sent = [], alerts = [];
    let redirects=0, resets=0;
    const emailField = {value:'  PARTNER@EXAMPLE.COM  '};
    const passwordField = {value:password};
    const button = {disabled:false,innerText:'Zaloguj do panelu partnera'};
    const modal = {style:{display:'none'}};
    const elements = {'partner-email':emailField,'partner-password':passwordField,partnerAuthBtn:button,partnerModal:modal};
    Object.assign(elements, {'auth-email':emailField, 'auth-password':passwordField, mainAuthBtn:button});
    const window = {
        location:{set href(url){redirects++;this.target=url;}},
        showToast:message=>alerts.push(message),
        Ride24ClientTurnstile:{token:()=>token,reset(){resets++;}},
        supabaseClient: {
            auth:{signInWithPassword:async args=>{
                sent.push(args);
                return {data:{session:error ? null : session}, error};
            }},
            from(table){
                assert.equal(table,'profiles');
                return {
                    select(column){assert.equal(column,'role');return this;},
                    eq(key,id){assert.equal(key,'id');assert.equal(id,'test-user');return this;},
                    async maybeSingle(){return {data:role ? {role} : null,error:null};}
                };
            }
        },
        Ride24Turnstile:{token:()=>token,reset(){resets++;}}
    };
    const document = {getElementById(id){return elements[id];},body:{style:{overflow:''}},
        querySelector(){return {};}};
    const ctx = vm.createContext({
        window,document,localStorage:{getItem:()=> 'pl'}, alert:message=>alerts.push(message),
        mode:'login'
    });
    vm.runInContext(partnerLoginSource,ctx);
    return {ctx,sent,alerts,button,get redirects(){return redirects;},get resets(){return resets;}};
}

test('partner login sends exact password to Supabase only on submit and retains captcha', async () => {
    const f=fixture();
    assert.equal(f.sent.length,0);
    await f.ctx.partnerLogin();
    assert.equal(f.sent.length,1);
    assert.equal(f.sent[0].email,'partner@example.com');
    assert.equal(f.sent[0].password,'  exact password!  ');
    assert.equal(f.sent[0].options.captchaToken,'test-captcha-token');
    assert.equal(f.redirects,1);
    assert.equal(f.ctx.window.location.target,'partner-dashboard.html');
    assert.equal(f.resets,1);
});

test('both password forms route by profile and stop without a session or known role', async () => {
    for (const handler of ['handleAuth','partnerLogin']) {
        for (const [role,target] of [['client','klient.html'],['partner','partner-dashboard.html'],['admin','admin/index.html']]) {
            const f=fixture({role});
            await f.ctx[handler]();
            assert.equal(f.redirects,1);
            assert.equal(f.ctx.window.location.target,target);
        }
        for (const options of [{session:null},{role:null},{role:'unknown'}]) {
            const f=fixture(options);
            await f.ctx[handler]();
            assert.equal(f.redirects,0);
            assert.equal(f.button.disabled,false);
            assert.equal(f.alerts.length,1);
        }
    }
});

test('partner login rejects missing CAPTCHA and restores retry on authentication failure', async () => {
    const missing=fixture({token:''});
    await missing.ctx.partnerLogin();
    assert.equal(missing.sent.length,0);
    const failed=fixture({error:new Error('Invalid login credentials')});
    await failed.ctx.partnerLogin();
    assert.equal(failed.sent.length,1);
    assert.equal(failed.redirects,0);
    assert.equal(failed.button.disabled,false);
    assert.equal(failed.button.innerText,'Zaloguj do panelu partnera');
    assert.equal(failed.resets,1);
});

// JSDOM remains open until node:test finishes executing the registered assertions.

test('partner Google login reuses existing OAuth without email/password fields or role assignment', async () => {
    const button = doc.querySelector('#partnerModal #partnerGoogleLoginBtn');
    assert.ok(button);
    assert.equal(button.getAttribute('type'), 'button');
    assert.equal(button.getAttribute('onclick'), 'loginGoogle()');
    assert.equal(button.querySelector('span').getAttribute('data-en'), 'Log in with Google');
    assert.ok(doc.querySelector('#authModal button[onclick="loginGoogle()"]'));
    assert.ok(doc.querySelector('#partnerModal [data-ride24-turnstile]'));
    const start = html.indexOf('async function loginGoogle()');
    const end = html.indexOf('// --- FUNKCJE LOGOWANIA PARTNERA ---', start);
    const calls = [];
    const ctx = vm.createContext({
        db:{auth:{signInWithOAuth:async args=>{calls.push(args);return {error:null};}}},
        window:{location:{origin:'https://ride24.pl'}},
        localStorage:{getItem:()=> 'pl'}
    });
    vm.runInContext(html.slice(start,end),ctx);
    await ctx.loginGoogle();
    assert.equal(calls.length,1);
    assert.equal(calls[0].provider,'google');
    assert.equal(calls[0].options.redirectTo,'https://ride24.pl/auth/callback.html');
    assert.deepEqual(Object.keys(calls[0].options),['redirectTo']);
    const callback = readFileSync(new URL('../../auth/callback.html', import.meta.url),'utf8');
    assert.match(callback,/\.eq\("id", session\.user\.id\)/);
    assert.match(callback,/role === "partner"/);
    assert.match(callback,/window\.location\.href = "\/partner-dashboard\.html"/);
});

test('partner login compact layout retains all controls and short-screen scrolling', () => {
    const modal = doc.getElementById('partnerModal');
    const card = modal.firstElementChild;
    assert.equal(card.style.padding, '24px 40px');
    assert.equal(card.style.maxHeight, '90vh');
    assert.equal(card.style.overflowY, 'auto');
    assert.equal(card.querySelector('h2').style.marginBottom, '16px');
    assert.equal(card.querySelector('#partner-email').style.marginBottom, '8px');
    assert.ok(card.querySelector('#partnerAuthBtn'));
    assert.ok(card.querySelector('#partnerGoogleLoginBtn'));
    assert.ok(card.querySelector('[data-ride24-turnstile]'));
    assert.match(doc.querySelector('#ride24-partner-login-mobile-performance').textContent, /#partnerModal \.ride24-turnstile\s*\{\s*margin:\s*12px auto !important/);
    assert.equal(doc.querySelector('#authModal > div').style.padding, '40px');
});
