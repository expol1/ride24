import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const sitemap=read('sitemap.xml');
const urls=[...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1]).filter(url=>url.startsWith('https://ride24.pl/seo/'));
const redirects=read('_redirects');
test('all sitemap SEO pages have matching clean self-canonical and hreflang URLs',()=>{
 assert.ok(urls.length>=100, 'SEO sitemap is missing published pages');
 assert.equal(new Set(urls).size,urls.length);
 for (const url of urls) {
   const path=url.replace('https://ride24.pl/','')+'.html';
   assert.ok(existsSync(new URL(path,root)),path+' not published in repository');
   const html=read(path);
   const canonical=html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
   assert.equal(canonical,url,path+' canonical must match sitemap exactly');
   const alternates=[...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)];
   assert.ok(alternates.some(match=>match[1]==='pl'),path+' no Polish alternate');
   assert.ok(alternates.some(match=>match[1]==='en'),path+' no English alternate');
   for(const match of alternates){
      assert.ok(match[2].startsWith('https://ride24.pl/seo/'),path+' alternate domain');
      assert.ok(!match[2].endsWith('.html'),path+' alternate must use clean URL');
   }
 }
});
test('legacy canonical redirects are explicit, SEO-only and match sitemap destinations',()=>{
 const rules=redirects.split('\n').filter(line=>line.trim()&&!line.startsWith('#'));
 assert.equal(rules.length,20);
 const from=new Set();
 for (const rule of rules){
   const chunks=rule.trim().split(/\s+/);
   assert.equal(chunks.length,3);
   const [src,target,status]=chunks;
   assert.equal(status,'301');
   assert.match(src,/^\/seo\/[a-z0-9-]+\.html$/);
   assert.equal(target,src.slice(0,-5));
   assert.ok(urls.includes('https://ride24.pl'+target));
   assert.ok(!from.has(src),'duplicate redirect '+src);
   from.add(src);
 }
});
test('Googlebot can render public styles and scripts; private pages remain blocked',()=>{
 const robots=read('robots.txt');
 assert.doesNotMatch(robots,/Disallow:\s*\/assets\//);
 assert.match(robots,/Disallow:\s*\/admin\//);
 assert.match(robots,/Disallow:\s*\/partner-dashboard\.html/);
 assert.match(robots,/Sitemap:\s*https:\/\/ride24\.pl\/sitemap\.xml/);
});

test('homepage metadata and bilingual destination navigation are crawlable and consistent',()=>{
 const html=read('index.html');
 const title=html.match(/<title>([^<]+)<\/title>/)?.[1];
 assert.match(title,/Wynajem samochodów bez (?:kaucji|depozytu) i karty kredytowej/);
 assert.ok(title.length<=65);
 assert.equal(html.match(/<meta property="og:title" content="([^"]+)"/)?.[1],title);
 assert.equal(html.match(/<meta name="twitter:title" content="([^"]+)"/)?.[1],title);
 assert.match(html,/<link rel="canonical" href="https:\/\/ride24\.pl\/"\s*>/);
 const descriptions=[
   html.match(/<meta name="description" content="([^"]+)"/)?.[1],
   html.match(/<meta property="og:description" content="([^"]+)"/)?.[1],
   html.match(/<meta name="twitter:description" content="([^"]+)"/)?.[1],
 ];
 assert.match(descriptions[0],/bez (?:kaucji|depozytu) i karty kredytowej/);
 assert.ok(descriptions.every(description=>description===descriptions[0]));
 for(const [lang,route,file,prefix] of [['pl','/kierunki','kierunki.html','wynajem-samochodu-'],['en','/destinations','destinations.html','car-rental-']]){
   assert.ok(html.includes('<a class="footer-directory-link" lang="'+lang+'" href="'+route+'">'));
   const directory=read(file);
   assert.ok(directory.includes('<html lang="'+lang+'">'));
   assert.ok(directory.includes('<link rel="canonical" href="https://ride24.pl'+route+'">'));
   assert.ok(directory.includes('hreflang="pl" href="https://ride24.pl/kierunki"'));
   assert.ok(directory.includes('hreflang="en" href="https://ride24.pl/destinations"'));
   const links=[...directory.matchAll(/<a href="(\/seo\/[a-z0-9-]+)">([^<]+)<\/a>/g)];
   assert.ok(links.length>=239,'static directory lost published baseline links');
   assert.equal(new Set(links.map(link=>link[1])).size,links.length);
   for(const [,href,label] of links){
     assert.ok(label.trim());
     assert.ok(href.startsWith('/seo/'+prefix));
     if(urls.includes('https://ride24.pl'+href)){
       const destination=read(href.slice(1)+'.html');
       assert.match(destination,new RegExp('<html lang="'+lang+'">'));
       assert.equal(destination.match(/<link rel="canonical" href="([^"]+)"/)?.[1],'https://ride24.pl'+href);
     }
   }
   assert.ok(directory.includes('/assets/js/seo-destination-directory.js'));
 }
 const refresh=read('assets/js/seo-destination-directory.js');
 assert.ok(refresh.includes('fetch("/sitemap.xml"'));
 assert.ok(refresh.includes('document.createElement("a")'));
 assert.ok(html.includes('html[lang="pl"] .footer-directory-link[lang="en"]'));
 assert.ok(html.includes('html[lang="en"] .footer-directory-link[lang="pl"]'));
});
