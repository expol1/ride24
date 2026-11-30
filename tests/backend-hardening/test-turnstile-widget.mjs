import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const source=readFileSync(new URL('../../assets/helper/turnstileWidget.js',import.meta.url),'utf8');
function page(){
 const dom=new JSDOM('<div id="m" style="display:none"><div data-ride24-turnstile></div></div>',{url:'https://ride24.pl/',runScripts:'outside-only'});
 const w=dom.window,calls={render:[],reset:[]};
 w.turnstile={render(el,opts){calls.render.push(opts);return 'w'+calls.render.length;},reset(id){calls.reset.push(id);},
  getResponse(){return calls.token??null;},isExpired(){return false;}};
 w.localStorage.setItem('lang','en');
 w.setTimeout=fn=>{fn();return 0;};
 w.eval(source);
 return {w,calls,el:w.document.querySelector('[data-ride24-turnstile]')};
}

test('renders one explicit widget per container, unscaled and in the page language',async()=>{
 const {w,calls,el}=page();
 await w.Ride24Turnstile.mount(el);await w.Ride24Turnstile.mount(el);
 assert.equal(calls.render.length,1);
 const o=calls.render[0];
 assert.equal(o.sitekey,'0x4AAAAAACu2gUuoR8cE8lAv');assert.equal(o.size,'flexible');assert.equal(o.language,'en');
 assert.equal(o['refresh-expired'],'auto');assert.equal(o['response-field'],false);
});

test('recovers from transient Turnstile errors, then hands over after repeated failures',async()=>{
 const {w,calls,el}=page();await w.Ride24Turnstile.mount(el);
 const o=calls.render[0];
 assert.equal(o['error-callback']('600010'),true);assert.deepEqual(calls.reset,['w1']);
 o['error-callback']('600010');o['error-callback']('600010');
 assert.equal(o['error-callback']('600010'),false);
 assert.equal(el.getAttribute('data-error'),'600010');
});

test('returns the token of this widget only and resets exactly that widget after use',async()=>{
 const {w,calls,el}=page();
 assert.equal(w.Ride24Turnstile.token(el),null);
 await w.Ride24Turnstile.mount(el);
 calls.render[0].callback('tok-1');calls.token='tok-1';
 assert.equal(w.Ride24Turnstile.token(el),'tok-1');
 w.Ride24Turnstile.reset(el);assert.deepEqual(calls.reset,['w1']);
});

test('expired or reset token cannot be reused even if the API still exposes it',async()=>{
 const {w,calls,el}=page();
 await w.Ride24Turnstile.mount(el);
 calls.token='old';calls.render[0].callback('old');
 w.turnstile.isExpired=()=>true;
 assert.equal(w.Ride24Turnstile.token(el),null);
 w.turnstile.isExpired=()=>false;
 assert.equal(w.Ride24Turnstile.token(el),null);
 calls.token='new';calls.render[0].callback('new');
 assert.equal(w.Ride24Turnstile.token(el),'new');
 w.Ride24Turnstile.reset(el);
 assert.equal(w.Ride24Turnstile.token(el),null);
});

test('failed script is removed and automatically loaded again without a click',async()=>{
 const dom=new JSDOM('<div><div data-ride24-turnstile></div></div>',{url:'https://ride24.pl/',runScripts:'outside-only'});
 const w=dom.window, el=w.document.querySelector('[data-ride24-turnstile]');
 w.IntersectionObserver=class {observe(){}};
 const timers=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms)=>timers(fn,ms===750?0:ms);
 w.eval(source);
 const first=w.Ride24Turnstile.mount(el);
 const script=w.document.querySelector('script[src*="challenges.cloudflare.com"]');
 assert.ok(script);
 script.dispatchEvent(new w.Event('error'));
 await new Promise(resolve=>setTimeout(resolve,30));
 const fresh=w.document.querySelector('script[src*="challenges.cloudflare.com"]');
 assert.ok(fresh);assert.notEqual(fresh,script);
 w.turnstile={render(){return 'fresh-widget';},getResponse(){return null;},reset(){}};
 w[new URL(fresh.src).searchParams.get('onload')]();
 assert.equal(await first,'fresh-widget');
 assert.equal(el.parentNode.querySelector('button'),null);
 w.close();
});

test('async API never calls ready, even if it is exposed before the documented callback',async()=>{
 const dom=new JSDOM('<div data-ride24-turnstile></div>',{url:'https://ride24.pl/',runScripts:'outside-only'});
 const w=dom.window,el=w.document.querySelector('[data-ride24-turnstile]');
 w.IntersectionObserver=class {observe(){}};
 let renders=0;
 w.eval(source);
 const pending=w.Ride24Turnstile.mount(el);
 const script=w.document.querySelector('script[src*="challenges.cloudflare.com"]');
 assert.ok(script);assert.equal(script.async,true);
 w.turnstile={ready(){throw new Error('Remove async/defer before using turnstile.ready()');},render(){renders++;return 'ready-widget';}};
 const shared=w.Ride24Turnstile.preload();
 script.dispatchEvent(new w.Event('load'));
 await Promise.resolve();
 assert.equal(renders,0);
 w[new URL(script.src).searchParams.get('onload')]();
 assert.equal(await shared,w.turnstile);
 assert.equal(await pending,'ready-widget');
 assert.equal(renders,1);
 w.close();
});

test('client uses the original independent widget and partner retries cannot touch it',async()=>{
 const html=readFileSync(new URL('../../index.html',import.meta.url),'utf8');
 const clientSource=readFileSync(new URL('../../assets/helper/clientTurnstileWidget.js',import.meta.url),'utf8');
 const dom=new JSDOM(html,{url:'https://ride24.pl/',runScripts:'outside-only'});
 const w=dom.window;
 const seen=[],renders=[];
 w.IntersectionObserver=class {observe(el){seen.push(el);}};
 w.turnstile={ready(){throw new Error('async ready forbidden');},render(el){renders.push(el);return 'w'+renders.length;},reset(){},getResponse(){return null;}};
 w.eval(clientSource);w.eval(source);
 w.Ride24ClientTurnstile.watch();w.Ride24Turnstile.watch();
 const client=w.document.querySelector('#authModal [data-ride24-turnstile]');
 const partner=w.document.querySelector('#partnerModal [data-ride24-turnstile]');
 assert.equal(seen.filter(el=>el===client).length,1);
 assert.equal(seen.filter(el=>el===partner).length,1);
 assert.equal(await w.Ride24Turnstile.mount(client),null);
 await w.Ride24ClientTurnstile.mount(client);
 await w.Ride24Turnstile.mount(partner);
 assert.deepEqual(renders,[client,partner]);
 assert.match(html,/Ride24ClientTurnstile\?\.token\(document\.querySelector\('#authModal/);
 assert.doesNotMatch(html,/mountLoginVerification\("authModal"\)/);
 w.close();
});

test('cold client and partner starts share a single async script and independent widgets',async()=>{
 const clientSource=readFileSync(new URL('../../assets/helper/clientTurnstileWidget.js',import.meta.url),'utf8');
 const dom=new JSDOM('<div id="authModal"><div data-ride24-turnstile data-ride24-client-turnstile></div></div><div id="partnerModal"><div data-ride24-turnstile></div></div>',{url:'https://ride24.pl/',runScripts:'outside-only'});
 const w=dom.window, rendered=[];
 w.IntersectionObserver=class {observe(){}};
 w.eval(source);w.eval(clientSource);
 const client=w.document.querySelector('#authModal [data-ride24-turnstile]');
 const partner=w.document.querySelector('#partnerModal [data-ride24-turnstile]');
 const first=w.Ride24ClientTurnstile.mount(client);
 const second=w.Ride24Turnstile.mount(partner);
 const scripts=w.document.querySelectorAll('script[src*="challenges.cloudflare.com"]');
 assert.equal(scripts.length,1);
 w.turnstile={ready(){throw new Error('async ready forbidden');},render(el){rendered.push(el);return 'w'+rendered.length;}};
 w[new URL(scripts[0].src).searchParams.get('onload')]();
 assert.equal(await first,'w1');assert.equal(await second,'w2');
 assert.deepEqual(rendered,[client,partner]);
 w.close();
});
