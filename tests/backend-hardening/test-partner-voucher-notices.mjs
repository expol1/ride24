import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { appendVoucherPricing } from '../../supabase/functions/_shared/voucher-booking-items.mjs';
import { calculateBookingItems } from '../../supabase/functions/_shared/booking-items.mjs';
import { GORIDE_OMAN_PARTNER_ID, partnerVoucherNotice, appendPartnerVoucherNotice } from '../../supabase/functions/_shared/partner-voucher-notices.mjs';
const {PDFDocument,rgb}=await import(process.env.PDF_LIB_MODULE || 'pdf-lib');
const fontkit=(await import(process.env.FONTKIT_MODULE || '@pdf-lib/fontkit')).default;
const REGULAR=process.env.VOUCHER_FONT_REGULAR || '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const BOLD=process.env.VOUCHER_FONT_BOLD || '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

const AVIA='91e04805-31da-4242-9e6f-b6075019d784';
const CARAVEL='78721481-7619-44df-a9b7-5faa344b69bb';
const OTHER='0692e940-e710-4945-83d3-aa1c212f6304';
const EN_TITLE='IMPORTANT – INSURANCE CONDITIONS';
const EN_BODY='Zero-excess insurance covers one accident during the entire rental period. In the event of an accident, the renter must obtain and provide a Royal Oman Police (ROP) report. Failure to provide the police report will result in a charge of OMR 200.';
const PL_TITLE='WAŻNE – WARUNKI UBEZPIECZENIA';
const PL_BODY='Ubezpieczenie z zerowym udziałem własnym obejmuje jeden wypadek w całym okresie wynajmu. W przypadku wypadku najemca jest zobowiązany do uzyskania i dostarczenia raportu Royal Oman Police (ROP). W przypadku braku raportu policyjnego najemca zostanie obciążony kwotą 200 OMR.';

const pricing=calculateBookingItems({rental:{base_total:300,final_total:345},pickup:{id:'p',name:'Muscat International Airport (MCT)',amount:0},dropoff:{id:'d',name:'Salalah International Airport (SLL)',amount:40},days:5,marginPercent:15,loyaltyPercent:0,currency:'USD',exchangeRate:3.7});

async function render(partnerId,{withPricing=false}={}){
  const pdfDoc=await PDFDocument.create();pdfDoc.registerFontkit(fontkit);
  const font=await pdfDoc.embedFont(await readFile(REGULAR),{subset:true});
  const bold=await pdfDoc.embedFont(await readFile(BOLD),{subset:true});
  const drawn=[];
  const watch=(p,index)=>{const text=p.drawText.bind(p),rect=p.drawRectangle.bind(p);
    p.drawText=(t,o)=>{drawn.push({page:index(),text:t,...o});assert.ok(o.y>=30&&o.y<=760,`${t} outside vertical bounds`);
      assert.ok(o.x>=40&&o.x+o.font.widthOfTextAtSize(t,o.size)<=560.1,`${t} outside width`);text(t,o);};
    p.drawRectangle=(o)=>{drawn.push({page:index(),rect:true,...o});rect(o);};return p;};
  const first=watch(pdfDoc.addPage([600,800]),()=>0);
  const realAdd=pdfDoc.addPage.bind(pdfDoc);
  pdfDoc.addPage=(size)=>{const p=realAdd(size);const i=pdfDoc.getPageCount()-1;return watch(p,()=>i);};
  const booking={partner_id:partnerId,reservation_code:'R24-OMN-TEST1',pricing_items_snapshot:withPricing?pricing:null};
  appendVoucherPricing({pdfDoc,font,bold,rgb,booking});
  const before=pdfDoc.getPageCount();drawn.length=0;
  const added=appendPartnerVoucherNotice({pdfDoc,firstPage:first,font,bold,rgb,booking});
  return {pdfDoc,font,before,added,drawn};
}
const pageText=(drawn,page)=>drawn.filter(d=>d.page===page&&d.text).map(d=>d.text);

test('notice is keyed only by the GoRide Oman partner id',()=>{
  assert.equal(GORIDE_OMAN_PARTNER_ID,'a2a18fc8-7d80-434c-893e-fb16c3e111f6');
  const n=partnerVoucherNotice(GORIDE_OMAN_PARTNER_ID);
  assert.deepEqual({en:n.en,pl:n.pl},{en:{title:EN_TITLE,body:EN_BODY},pl:{title:PL_TITLE,body:PL_BODY}});
  for(const id of [AVIA,CARAVEL,OTHER,null,undefined,'','Oman','OM','__proto__','constructor','toString',GORIDE_OMAN_PARTNER_ID.toUpperCase()])
    assert.equal(partnerVoucherNotice(id),null,String(id));
  assert.ok(Object.isFrozen(n)&&Object.isFrozen(n.en)&&Object.isFrozen(n.pl));
});

for(const withPricing of [false,true]){
  for(const lang of ['EN','PL']){
    test(`GoRide Oman voucher – ${lang} notice, verbatim and within bounds (${withPricing?'with':'without'} price pages)`,async()=>{
      const {pdfDoc,before,added,drawn}=await render(GORIDE_OMAN_PARTNER_ID,{withPricing});
      assert.ok(added);assert.equal(pdfDoc.getPageCount(),before+1);
      const last=before;const lines=pageText(drawn,last);
      const [title,body]=lang==='EN'?[EN_TITLE,EN_BODY]:[PL_TITLE,PL_BODY];
      assert.ok(lines.includes(title));
      const start=lines.indexOf(title)+1;let joined='';
      for(let i=start;i<lines.length&&joined.length<body.length;i++)joined+=(joined?' ':'')+lines[i];
      assert.equal(joined,body,'notice text must be complete and unchanged');
      assert.ok(lines.includes(`Ride24 | R24-OMN-TEST1 | ${last+1}`),'footer shows the real page number');
      const callout=pageText(drawn,0);
      assert.ok(callout.includes(`${EN_TITLE} / ${PL_TITLE}`));
      assert.ok(callout.includes(`See page ${last+1} of this voucher / Zobacz stronę ${last+1} tego vouchera`));
      for(const d of drawn.filter(d=>d.page===0)){
        // Stays in the free slot: below the verify URL (y=115), above the footer (y=50), left of the QR (x>=460).
        const top=d.rect?d.y+d.height:d.y+d.size,bottom=d.y,right=d.rect?d.x+d.width:d.x+d.font.widthOfTextAtSize(d.text,d.size);
        assert.ok(bottom>=60&&top<=108&&right<=455,`page-1 callout overlaps existing content: ${JSON.stringify({top,bottom,right})}`);
      }
      const lastBodyLine=drawn.filter(d=>d.page===last&&d.text&&!d.text.startsWith('Ride24 |')).at(-1);
      assert.ok(lastBodyLine.y>80,'notice page does not run into the footer');
      if(process.env.PDF_TEST_OUTPUT)await writeFile(`${process.env.PDF_TEST_OUTPUT}/goride-${lang.toLowerCase()}-${withPricing?'pricing':'basic'}.pdf`,await pdfDoc.save());
    });
  }
}

for(const [name,id] of [['AVIA',AVIA],['Caravel',CARAVEL],['other local partner',OTHER],['no partner',null]]){
  for(const lang of ['EN','PL']){
    test(`${name} voucher – ${lang}: no GoRide notice, no extra page`,async()=>{
      for(const withPricing of [false,true]){
        const {pdfDoc,before,added,drawn}=await render(id,{withPricing});
        assert.equal(added,null);assert.equal(pdfDoc.getPageCount(),before);assert.equal(drawn.length,0);
      }
    });
  }
}

test('voucher fonts contain every glyph used by the notice (Polish characters, en dash)',async()=>{
  const text=EN_TITLE+EN_BODY+PL_TITLE+PL_BODY+'Zobacz stronę';
  for(const path of [REGULAR,BOLD]){
    const f=fontkit.create(await readFile(path));
    const missing=[...new Set(text)].filter(c=>!f.hasGlyphForCodePoint(c.codePointAt(0)));
    assert.deepEqual(missing,[],path);
  }
});

test('generate-voucher wires the notice after pricing pages and before saving',async()=>{
  const src=await readFile(new URL('../../supabase/functions/generate-voucher/index.ts',import.meta.url),'utf8');
  assert.match(src,/import \{ appendPartnerVoucherNotice \} from "\.\.\/_shared\/partner-voucher-notices\.mjs";/);
  const pricingAt=src.indexOf('appendVoucherPricing({pdfDoc');
  const noticeAt=src.indexOf('appendPartnerVoucherNotice({pdfDoc,firstPage:page,font,bold,rgb,booking,logoImage});');
  const saveAt=src.indexOf('await pdfDoc.save(');
  assert.ok(pricingAt>0&&noticeAt>pricingAt&&saveAt>noticeAt);
  assert.doesNotMatch(src,/country[^\n]*Oman|Oman[^\n]*country/i,'never keyed by country');
});

test('Premtimi voucher renders both languages after the price summary',async()=>{
  const {pdfDoc,before,drawn}=await render('510e5ce5-60e7-4c51-82d5-0308bcf9b446',{withPricing:true});
  const text=pageText(drawn,before).join(' ');
  assert.match(text,/Tyres and interior damage are excluded/);
  assert.match(text,/Ochrona nie obejmuje opon i wnętrza pojazdu/);
  assert.match(text,/18–67/);
  // Agreed place fees (1 Dec 2026): stated, already included, never charged separately.
  assert.match(text,/Prishtina Airport pick-up costs EUR 10 and airport return EUR 10 \(EUR 20 for both\)/);
  assert.match(text,/from 5 days the airport is free/);
  assert.match(text,/already included in the rental price/);
  assert.match(text,/na dworcu autobusowym są bezpłatne/);
  assert.match(text,/obie czynności 20 EUR/);
  assert.match(text,/od 5 dni lotnisko jest bezpłatne/);
  assert.ok((await pdfDoc.save()).length>0);
});
