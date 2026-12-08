// Shared web presentation for server-authoritative v2 quotes. Never computes totals.
export function createBookingExtras({ db, url, key, context, isEn, isApiBooking = () => false }) {
    let quote = null, selections = [], revision = 0, ready = false, busy = false, quoteContext = '';
    let border = 'none', birthDate = '', birthDriver = null;
    // Rent a Car Zone only: free second driver typed by the customer (sent to the server, never stored in the browser).
    let rczSecond = {first_name: '', last_name: '', date_of_birth: '', licence_number: ''}, rczHidRow = false;
    const el = id => document.getElementById(id);
    const label = (pl, en) => isEn() ? en : pl;
    const money = (cents, currency) => new Intl.NumberFormat(isEn() ? 'en-GB' : 'pl-PL', { style: 'currency', currency }).format(cents / 100);
    const node = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
    function lock() {
        ready = false;
        if (el('acceptTerms')) el('acceptTerms').checked = false;
        if (el('confirmBookingBtn')) el('confirmBookingBtn').disabled = true;
    }
    function row(parent, name, value, strong = false) {
        const r = node('div'); r.className = 'booking-price-row';
        r.append(node(strong ? 'strong' : 'span', name), node(strong ? 'strong' : 'span', value)); parent.append(r);
    }
    // Arvent: read-only server preview bound to the search api_quote_id.
    // Only server values are shown; nothing is computed here.
    function renderArvent(box, picker, total, a) {
        if (total) total.hidden = false;
        el('equipmentLegacyInfo').hidden = true;
        // Only the partner-approved optional driver product and
        // supplier-required items are relevant to this offer. All amounts are
        // displayed exactly as returned by the server's verified quote.
        picker.hidden = false;
        const offer = a.offer_extras && typeof a.offer_extras === 'object' ? a.offer_extras : {status:'unavailable',items:[]};
        // Only what this exact offer really allows: a bookable item (priced and
        // certified by the server) or a supplier-required one already in the
        // price. Unpriced or uncertified supplier items are never shown.
        const available = Array.isArray(offer.items)
            ? offer.items.filter(x => x && (x.bookable === true || x.required === true)) : [];
        const byCode = new Map(available.filter(x => x && typeof x.code === 'string').map(x => [x.code,x]));
        const selectable = available.filter(x => x && x.bookable === true);
        // Supplier names can be Turkish. Customer-facing Arvent UI must
        // follow Ride24 PL/EN; unknown codes are shown neutrally by code
        // rather than leaking an untranslated supplier label.
        const extraName = code => {
            if(code !== '2' && byCode.get(code)?.kind==='additional_driver') return label('Dodatkowy kierowca','Additional driver');
            const names = {
                '1': ['Nawigacja GPS','GPS navigation'],
                '6': ['Fotelik niemowlęcy','Infant seat'],
                '18': ['Wi-Fi','Wi-Fi']
            };
            if (!Object.hasOwn(names, code)) return null;
            return names[code][isEn() ? 1 : 0];
        };
        const additional = el('additionalDriverSelect');
        // Arvent's additional driver is a paid option, NOT a saved
        // secondary-driver identity. Staff check the licence at pickup.
        if (typeof window !== 'undefined') window.r24ArventExtraDriverAllowed = false;
        if (additional) { additional.disabled = true; additional.value = 'none'; }
        const allowExtraDriver = selectable.some(x => x.kind === 'additional_driver');
        const driverStatus = (a.extras || []).some(x => byCode.get(x.code)?.kind === 'additional_driver')
            ? label('Wybrany', 'Selected') : label('Do wyboru w dodatkach', 'Choose in rental extras');
        const driverNote = el('arventAdditionalDriverNote');
        if (driverNote) {
            // Shown only when the driver can really be chosen for this offer.
            driverNote.hidden = !allowExtraDriver;
            if (allowExtraDriver) driverNote.style.removeProperty('display');
            el('arventAdditionalDriverStatus').textContent = allowExtraDriver ? driverStatus : '';
        }
        if (!available.length) {
            // Same standard line as every other partner without online extras.
            picker.append(node('p', label('Partner nie udostępnił dodatków do rezerwacji online.',
                'This partner has no extras available to book online.')));
        }
        const callout = document.querySelector('#termsModal .r24-extras-callout');
        if (callout) callout.hidden = false;
        const modal = el('equipmentInfoModal');
        if (modal) {
            modal.dataset.r24Arvent = 'true';
            const button = modal.querySelector('.equipment-info-actions button');
            if (button) {
                button.dataset.pl = 'Zatwierdź i kontynuuj';
                button.dataset.en = 'Confirm and continue';
                button.textContent = label(button.dataset.pl, button.dataset.en);
            }
        }
        const renderItem=(parent,code,name,priced)=>{
            const item=node('div');item.className='booking-extra-row';
            const detail=node('span');
            const title=extraName(code) || label('Usługa obowiązkowa', 'Required service');
            detail.append(node('strong',title));
            if(code !== '2' && priced?.kind==='additional_driver'){
                detail.append(node('small',money(Math.round(priced.price_eur*100),'EUR') + label(' / doba',' / day')));
                detail.append(node('small',priced?.bookable===true
                    ?label('Prawo jazdy dodatkowy kierowca okaże przy odbiorze.','The additional driver presents their licence at pickup.')
                    :label('Wybór online wymaga potwierdzonej wyceny API.','Online selection requires a verified offer-specific API quote.')));
            } else if(priced && typeof priced.price_eur==='number'){
                detail.append(node('small',label('Cena z API: ','Supplier rate: ')
                    +money(Math.round(priced.price_eur*100),'EUR')
                    +(priced.bookable===true
                      ?(priced.billing==='day'?label(' / doba',' / day'):label(' / wynajem',' / rental'))
                      :label(' — zasady naliczania wymagają potwierdzenia.',' — billing terms still require confirmation.'))));
            } else {
                detail.append(node('small',label('Brak potwierdzonej wyceny dla tej oferty.','No verified quote for this offer.')));
            }
            item.append(detail);
            if(priced?.bookable===true && !priced.required){
                const max=Number.isInteger(priced.max_quantity)?Math.min(10,Math.max(1,priced.max_quantity)):1;
                if(max===1){
                    // Reuse the same premium accessible toggle as local
                    // and Caravel. The Arvent server remains price authority.
                    const control=node('span');control.className='r24-extra-switch';
                    const toggle=node('input');toggle.type='checkbox';
                    toggle.className='r24-extra-switch-input';
                    toggle.setAttribute('role','switch');
                    toggle.setAttribute('aria-label',title+': '+label('Tak lub Nie','Yes or No'));
                    toggle.checked=selections.some(x=>x.id===code && x.quantity===1);
                    const track=node('span');track.className='r24-extra-switch-track';
                    track.setAttribute('aria-hidden','true');track.append(node('span'));
                    const value=node('span',toggle.checked?label('Tak','Yes'):label('Nie','No'));
                    value.className='r24-extra-switch-value';
                    toggle.onchange=()=>{
                        value.textContent=toggle.checked?label('Tak','Yes'):label('Nie','No');
                        selections=selections.filter(x=>x.id!==code);
                        if(toggle.checked)selections.push({id:code,quantity:1});
                        refresh();
                    };
                    control.append(toggle,track,value);item.append(control);
                } else {
                    const select=node('select');select.setAttribute('aria-label',title);
                    for(let i=0;i<=max;i++){
                        const opt=node('option',String(i));opt.value=String(i);select.append(opt);
                    }
                    select.value=String(selections.find(x=>x.id===code)?.quantity||0);
                    select.onchange=()=>{
                        selections=selections.filter(x=>x.id!==code);
                        if(Number(select.value)>0)selections.push({id:code,quantity:Number(select.value)});
                        refresh();
                    };
                    item.append(select);
                }
            }
            parent.append(item);
        };
        // Same clear separation as an AVIA supplier-calculated offer: what is
        // returned for this rental is distinct from the unpriced global list.
        if(available.length){
            for(const option of available){
                if(!option||typeof option.code!=='string')continue;
                renderItem(picker,option.code,option.name,option);
            }
        }
        box.hidden = false;
        const cents = v => Math.round(Number(v) * 100);
        // rental_public_total is the original customer-facing Ride24 SEARCH
        // price, NOT the lower supplier net. The online/acquisition fee is
        // already within that searched price; never add it as a new line.
        const extras = a.extras || [];
        // Older no-extras quotes expose the public rental price as total.
        const publicRentalCents = cents(a.rental_public_total ?? (!extras.length ? a.total : NaN));
        if (!Number.isFinite(publicRentalCents)) throw Error('ARVENT_PUBLIC_PRICE_REQUIRED');
        for (const panel of [box, total].filter(Boolean)) {
            panel.append(node('h4', label('Podsumowanie ceny', 'Price summary')));
            row(panel, label('Wynajem samochodu', 'Car rental'), money(publicRentalCents, a.currency));
            for (const fee of (a.mandatory_fees || []))
                row(panel, label('Opłata obowiązkowa', 'Mandatory fee'), money(cents(fee.amount), a.currency));
            for (const extra of extras) {
                const quantity = extra.quantity > 1 ? ' × ' + extra.quantity : '';
                const days = extra.billing === 'day' ? ' × ' + extra.days + label(' dni', ' days') : '';
                row(panel, (extraName(extra.code) || label('Usługa w rezerwacji', 'Booked service')) + quantity + days, money(extra.total_cents, a.currency));
            }
            if (a.loyalty_discount_percent)
                row(panel, label('Rabat lojalnościowy', 'Loyalty discount'), a.loyalty_discount_percent + '%');
            row(panel, label('Łącznie', 'Total'), money(cents(a.total), a.currency), true);
            row(panel, label('Płatność online', 'Online payment'), money(cents(a.online_pln), 'PLN'));
            row(panel, label('Do zapłaty partnerowi', 'Payable to partner'), money(cents(a.pay_on_pickup), a.currency));
            panel.append(node('small', label('Płatność online w PLN według kursu podanego w wycenie.',
                'Online payment in PLN at the exchange rate used for this quote.')));
        }
    }
    function render() {
        const box = el('bookingPriceBreakdown'); box.replaceChildren();
        const picker = el('bookingExtrasPicker'); picker.replaceChildren();
        const total = el('bookingExtrasTotal'); total?.replaceChildren();
        el('kayfleetDriverPriceHint')?.remove();
        const enabled = quote?.enabled === true;
        if (quote?.arvent) { renderArvent(box, picker, total, quote.arvent); return; }
        const modal = el('equipmentInfoModal');
        if (modal?.dataset.r24Arvent) {
            delete modal.dataset.r24Arvent;
            const button = modal.querySelector('.equipment-info-actions button');
            if (button) { button.dataset.pl = 'OK, rozumiem'; button.dataset.en = 'OK, I understand'; button.textContent = label(button.dataset.pl, button.dataset.en); }
            const callout = document.querySelector('#termsModal .r24-extras-callout');
            if (callout) callout.hidden = false;
        }
        box.hidden = !enabled;
        picker.hidden = !enabled;
        if (total) total.hidden = !enabled;
        el('equipmentLegacyInfo').hidden = enabled;
        if (!enabled) {
            if (isApiBooking()) {
                picker.hidden = false;
                el("equipmentLegacyInfo").hidden = true;
                picker.append(node("p", label("Dodatki tego dostawcy nie są jeszcze dostępne do potwierdzenia i rezerwacji online. Nie zostały dodane do rezerwacji ani ceny.", "This supplier’s extras cannot yet be confirmed and booked online. No extras have been added to your reservation or price.")));
            }
            // Do not silently convert a previously selected v2 extra into a free v1 booking.
            if (selections.length) {
                ready = false;
                el('confirmBookingBtn').disabled = true;
                box.hidden = false;
                box.append(node('p', label('Płatne dodatki zostały tymczasowo wyłączone. Wróć do wyników i rozpocznij rezerwację ponownie.', 'Paid extras were disabled. Return to results and start a new booking.')));
            }
            return;
        }
        const p = quote.pricing;
        box.append(node('h4', label('Podsumowanie ceny', 'Price summary')));
        // KayFleet's mandatory insurance is already in the search price.
        // Group display rows only; retain the immutable server snapshot and fingerprint.
        const isKayfleet = p.items.some(item => item.id === 'kayfleet:rental') &&
            p.items.some(item => item.id === 'kayfleet:insurance');
        const baseIds = ['kayfleet:rental','kayfleet:insurance'];
        const displayItems = isKayfleet ? p.items.filter(item => !baseIds.includes(item.id)) : p.items;
        if (isKayfleet) {
            const base = p.items.filter(item => baseIds.includes(item.id))
                .reduce((sum,item) => sum + item.customer_cents,0);
            row(box,label('Wynajem samochodu','Car rental'),money(base,p.currency));
            box.append(node('small',label('Pełne ubezpieczenie w cenie.','Full insurance included.')));
            const driver = quote.catalog.find(item => item.id === 'kayfleet:additional_drivers');
            const driverRow = el('additionalDriverRow');
            if (driver && driverRow) {
                const hint = node('small',label('Dodatkowy kierowca: ','Additional driver: ') +
                    money(driver.unit_customer_cents,p.currency) + label(' za cały wynajem',' for the entire rental'));
                hint.id = 'kayfleetDriverPriceHint';
                driverRow.append(hint);
            }
        }
        for (const item of displayItems) {
            if(isKayfleet && item.id==='kayfleet:delivery'){
                const split=quote.location_breakdown;
                if(split && Number.isSafeInteger(split.pickup_cents) && split.pickup_cents>=0 &&
                    Number.isSafeInteger(split.dropoff_cents) && split.dropoff_cents>=0 &&
                    split.pickup_cents+split.dropoff_cents===item.customer_cents){
                    if(split.pickup_cents>0)row(box,label('Dopłata za miejsce odbioru','Pickup location fee'),money(split.pickup_cents,p.currency));
                    if(split.dropoff_cents>0)row(box,label('Dopłata za miejsce zwrotu','Return location fee'),money(split.dropoff_cents,p.currency));
                }else{
                    row(box,label('Dopłata za odbiór i zwrot','Pickup and return fee'),money(item.customer_cents,p.currency));
                }
                continue;
            }
            let name = isEn() ? item.name_en : item.name_pl;
            if (item.location_name) name += ' — ' + item.location_name;
            if (item.kind === 'extra' || (item.kind === 'time_fee' && item.quantity > 1)) name += ` × ${item.quantity}` + (item.billing === 'day' ? ` × ${item.days} ${label('dni', 'days')}` : '');
            row(box, name, money(item.customer_cents, p.currency));
        }
        if (p.loyalty_discount_cents) row(box, label('Rabat lojalnościowy', 'Loyalty discount'), '−' + money(p.loyalty_discount_cents, p.currency));
        row(box, label('Łącznie', 'Total'), money(p.total_cents, p.currency), true);
        if (quote.premtimi) box.append(node('small', label('Ubezpieczenie Kasko w cenie wynajmu.', 'Kasko insurance is included in the rental price.')));
        if (quote.rentacarzone) {
            // Rent a Car Zone: the supplier's own statements only; nothing is shown when the API did not confirm it.
            const rcz = quote.rentacarzone;
            if (rcz.price_changed) box.append(node('strong', label('Cena wynajmu zmieniła się od wyszukiwania. Sprawdź nową kwotę przed potwierdzeniem.', 'The rental price has changed since your search. Check the new amount before you confirm.')));
            if (rcz.insurance?.pl && rcz.insurance?.en) box.append(node('small', label(rcz.insurance.pl, rcz.insurance.en)));
            if (rcz.deposit === 0) box.append(node('small', label('Bez kaucji i bez blokady na karcie.', 'No deposit and no card hold.')));
            // Agreed rental conditions stated before booking (partner terms, Part I).
            box.append(node('small', label('Bezpłatne anulowanie do 24 godzin przed odbiorem.', 'Free cancellation up to 24 hours before pick-up.')));
            box.append(node('small', label('Zakaz wjazdu na południową część Cypru – samochód musi pozostać na Cyprze Północnym.', 'The car may not be taken to South Cyprus – it must remain in North Cyprus.')));
        }
        row(box, (isKayfleet || quote.premtimi || quote.rentacarzone) ? label('Płatność online przy rezerwacji','Online payment when booking') : label('Online po potwierdzeniu', 'Online after confirmation'), money(p.online_pln_cents, 'PLN'));
        row(box, label('Do zapłaty partnerowi', 'Payable to the partner'), money(p.pickup_payment_cents, p.currency));
        box.append(node('small', label('Płatność online w PLN według kursu podanego w wycenie. Dodatki potwierdza partner wraz z rezerwacją.', 'Online payment in PLN at the quoted exchange rate. The partner confirms extras with the booking.')));
        if (quote.rentacarzone?.birth_date_required) {
            const driver = context().driver_id || null;
            if (birthDriver !== driver) { birthDate = ''; birthDriver = driver; }
            const birth = node('label',label('Data urodzenia głównego kierowcy (min. 25 lat)','Main driver’s date of birth (minimum age 25)'));
            const field = node('input'); field.type = 'date'; field.required = true; field.value = birthDate;
            field.oninput = () => { birthDate = field.value; };
            birth.append(field); picker.append(birth);
        }
        if (quote.rentacarzone?.additional_driver?.allowed && quote.rentacarzone.additional_driver.price_cents === 0) {
            // The saved-person selector is not used for this partner (the partner checks age from the date of birth).
            const row = el('additionalDriverRow'), select = el('additionalDriverSelect');
            if (row && !row.hidden && (!select || !select.value || select.value === 'none')) { row.hidden = true; rczHidRow = true; }
            const box2 = node('fieldset'); box2.className = 'rcz-additional-driver';
            box2.append(node('legend', label('Dodatkowy kierowca – bezpłatnie (opcjonalnie, min. 25 lat)', 'Additional driver – free (optional, minimum age 25)')));
            for (const [key, pl, en, type] of [['first_name','Imię','First name','text'],['last_name','Nazwisko','Last name','text'],
                ['date_of_birth','Data urodzenia','Date of birth','date'],['licence_number','Nr prawa jazdy (opcjonalnie)','Driving licence no. (optional)','text']]) {
                const wrap = node('label', label(pl, en)); const input = node('input'); input.type = type; input.value = rczSecond[key];
                input.autocomplete = 'off'; if (type === 'text') input.maxLength = key === 'licence_number' ? 40 : 100;
                input.oninput = () => { rczSecond[key] = input.value; };
                wrap.append(input); box2.append(wrap);
            }
            box2.append(node('small', label('Oba prawa jazdy okazuje się przy odbiorze. Brak dopłaty za dodatkowego kierowcę.', 'Both driving licences are shown at pick-up. No charge for the additional driver.')));
            picker.append(box2);
        }
        if (quote.premtimi) {
            const driver = context().driver_id || null;
            if (birthDriver !== driver) { birthDate = ''; birthDriver = driver; }
            const birth = node('label',label('Data urodzenia głównego kierowcy','Main driver’s date of birth'));
            const field = node('input'); field.type = 'date'; field.required = true; field.value = birthDate;
            field.oninput = () => { birthDate = field.value; };
            birth.append(field); picker.append(birth);
            const borderLabel = node('label',label('Wyjazd za granicę','Cross-border travel'));
            const select = node('select');
            for (const [code, pl, en] of [
                ['none','Bez wyjazdu zagranicznego','Kosovo only'],
                ['regional','Albania, Macedonia Północna i Czarnogóra','Albania, North Macedonia and Montenegro'],
                ['serbia','Serbia','Serbia'], ['regional_serbia','Kraje regionalne i Serbia','Regional countries and Serbia'],
                ['schengen','Strefa Schengen','Schengen area']]) {
                const rate=quote.premtimi.border_options?.find(x=>x.code===code&&Number.isSafeInteger(x.price_cents)&&x.price_cents>=0);
                const suffix=rate?' — '+money(rate.price_cents,'EUR')+' / '+label('wynajem','rental'):'';
                const option=node('option',label(pl,en)+suffix); option.value=code; select.append(option);
            }
            select.value=quote.premtimi.border;
            select.onchange=()=>{border=select.value; refresh();};
            borderLabel.append(select); picker.append(borderLabel);
            picker.append(node('small',label('Schengen: minimalna stawka samochodu 50 EUR za dzień. Pełna cena aktualizuje się po wyborze.', 'Schengen: minimum car rate EUR 50 per day. The full price is updated after selection.')));
        }
        const visibleCatalog = isKayfleet ? quote.catalog.filter(extra => extra.id !== 'kayfleet:additional_drivers') : quote.catalog;
        if (!visibleCatalog.length) picker.append(node('p', label('Partner nie udostępnił dodatków do rezerwacji online.', 'This partner has no extras available to book online.')));
        for (const extra of visibleCatalog) {
            const r = node('label'); r.className = 'booking-extra-row';
            const copy = node('span'); copy.append(node('strong', isEn() ? extra.name_en : extra.name_pl));
            copy.append(node('small', money(extra.unit_customer_cents, p.currency) + ' / ' + (extra.billing === 'day' ? label('dzień', 'day') : label('szt. za cały wybrany okres', 'unit for the entire selected period'))));
            if (!isKayfleet && extra.provider_billing === 'duration')
                copy.append(node('small', label('Opłata zależna od długości najmu; pokazana kwota jest już sumą za wybrany okres.', 'Duration-based charge; the amount shown is already the total for the selected period.')));
            if (Number.isInteger(extra.max_billed_days) && extra.max_billed_days > 0)
                copy.append(node('small', label('Limit naliczania: ', 'Billing cap: ') + extra.max_billed_days + label(' dni; uwzględniony w cenie.', ' days; included in the quoted price.')));
            r.append(copy);
            if (extra.code === 'additional_driver') {
                r.append(node('small', label('Wybierz osobę w polu „Dodatkowy kierowca”.', 'Select a person in “Additional driver”.')));
            } else {
                // Single-use extras are genuine accessible on/off switches, not dropdowns.
                // API contract stays unchanged: checked = 1, unchecked = no selected item.
                const singleChoice = extra.max_quantity === 1
                    || /^(EQ-GPS|FEE-CB|FEE-FERRY|EQ-DIESEL|FEE-DIESEL|VEH-DIESEL)$/i.test(extra.code || '');
                if (singleChoice) {
                    const control = node('span'); control.className = 'r24-extra-switch';
                    const toggle = node('input');
                    toggle.type = 'checkbox';
                    toggle.className = 'r24-extra-switch-input';
                    toggle.setAttribute('role', 'switch');
                    toggle.setAttribute('aria-label', (isEn() ? extra.name_en : extra.name_pl) + ': ' + label('Tak lub Nie', 'Yes or No'));
                    toggle.checked = selections.some(x => x.id === extra.id && x.quantity > 0);
                    const track = node('span'); track.className = 'r24-extra-switch-track'; track.setAttribute('aria-hidden', 'true');
                    track.append(node('span')); // visual thumb
                    const value = node('span', toggle.checked ? label('Tak', 'Yes') : label('Nie', 'No'));
                    value.className = 'r24-extra-switch-value';
                    toggle.onchange = () => {
                        value.textContent = toggle.checked ? label('Tak', 'Yes') : label('Nie', 'No');
                        selections = selections.filter(x => x.id !== extra.id);
                        if (toggle.checked) selections.push({ id: extra.id, quantity: 1 });
                        refresh();
                    };
                    control.append(toggle, track, value);
                    r.append(control);
                } else {
                    const select = node('select'); select.setAttribute('aria-label', isEn() ? extra.name_en : extra.name_pl);
                    for (let i = 0; i <= extra.max_quantity; i++) {
                        const option = node('option', String(i)); option.value = String(i); select.append(option);
                    }
                    select.value = String(selections.find(x => x.id === extra.id)?.quantity || 0);
                    select.onchange = () => {
                        selections = selections.filter(x => x.id !== extra.id);
                        if (Number(select.value)) selections.push({ id: extra.id, quantity: Number(select.value) });
                        refresh();
                    };
                    r.append(select);
                }
            }
            picker.append(r);
        }
        for (const service of (quote.unavailable_services || []).filter(s => s.status !== 'mapping_requires_confirmation')) picker.append(node('p',
            (isEn() ? service.name_en : (service.name_pl || service.name_en)) + ' — ' +
            (service.status === 'price_requires_confirmation'
                ? label('cena wymaga potwierdzenia przez dostawcę; wybór online niedostępny.', 'price requires supplier confirmation; online selection unavailable.')
                : label('usługa wymaga potwierdzenia; wybór online niedostępny.', 'service requires confirmation; online selection unavailable.'))));
        if (quote.unavailable_services?.some(s => s.status === 'mapping_requires_confirmation'))
            picker.append(node('small', label('Pozostałe usługi wymagają indywidualnego potwierdzenia partnera.', 'Other services require individual confirmation by the partner.')));
        picker.append(node('small', label('Kwoty obejmują wybraną liczbę sztuk i dni. Aktualizacja ceny pochodzi bezpośrednio z serwera Ride24.', 'Prices reflect quantity and days. The updated quote comes directly from Ride24.')));
        if (total) {
            const selected = p.items.filter(item => item.kind === 'extra' && !item.included_in_price && (!isKayfleet || item.id !== 'kayfleet:additional_drivers'));
            if (quote.premtimi) {
                const rental=p.items.find(item=>item.kind==='rental');
                row(total,label('Wynajem','Car rental'),money(rental.customer_cents,p.currency));
                for(const item of p.items.filter(item=>item.kind==='fee' && ['premtimi:airport_fee','premtimi:border_fee'].includes(item.id))) row(total,isEn()?item.name_en:item.name_pl,money(item.customer_cents,p.currency));
                for(const item of selected) row(total,(isEn()?item.name_en:item.name_pl)+' × '+item.quantity,money(item.customer_cents,p.currency));
                row(total,label('Łącznie','Total'),money(p.total_cents,p.currency),true);
                return;
            }
            total.append(node('strong', label('Twoje dodatki', 'Your extras') + ': ' + (selected.length ? selected.length : label('brak', 'none'))));
            for (const item of selected) {
                const name = (isEn() ? item.name_en : item.name_pl) + ' × ' + item.quantity + (item.billing === 'day' ? ' × ' + item.days + ' ' + label('dni', 'days') : '');
                row(total, name, money(item.customer_cents, p.currency));
            }
            row(total, label('Łączna cena rezerwacji', 'Total booking price'), money(p.total_cents, p.currency), true);
            row(total, label('Online Ride24', 'Online Ride24'), money(p.online_pln_cents, 'PLN'));
            row(total, label('Do zapłaty partnerowi', 'Payable to partner'), money(p.pickup_payment_cents, p.currency));
        }
    }
    async function refresh() {
        const current = ++revision; lock(); busy = true;
        const box = el('bookingPriceBreakdown'); box.hidden = false;
        box.replaceChildren(node('p', label('Obliczamy pełną cenę…', 'Calculating the full price…')));
        const total = el('bookingExtrasTotal');
        if (total) { total.hidden = false; total.replaceChildren(node('p', label('Aktualizujemy wycenę…', 'Updating your quote…'))); }
        try {
            const c = context();
            const driverExtra = quote?.catalog?.find(x => x.code === 'additional_driver');
            if (driverExtra) {
                selections = selections.filter(x => x.id !== driverExtra.id);
                if (c.additional_driver_id) selections.push({ id: driverExtra.id, quantity: 1 });
            }
            // The verified Arvent driver product is managed by its checkbox, never by the
            // additional-driver person dropdown or a saved driver record.
            const { data: { session } } = await db.auth.getSession();
            if (!session?.access_token) throw new Error(label('Zaloguj się ponownie.', 'Please sign in again.'));
            const response = await fetch(url + '/functions/v1/booking-options', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: key }, body: JSON.stringify({ ...c, extras: selections, ...(quote?.premtimi ? {premtimi_border:border} : {}) }) });
            const result = await response.json();
            if (current !== revision) return;
            if (!response.ok) throw new Error((isEn() ? result.error_en : result.error) || result.error || label('Nie udało się obliczyć ceny.', 'Could not calculate the price.'));
            quote = result; quoteContext = JSON.stringify(c); ready = true; busy = false;
            render();
            const arventSelectedButUncertified=!!quote?.arvent&&selections.length>0&&quote.enabled!==true;
            el('confirmBookingBtn').disabled = !ready||arventSelectedButUncertified;
            // Price recalculation cannot re-enable the booking while the
            // selected main driver's saved licence date is missing.
            if(quote?.arvent&&typeof window!=='undefined')
                window.ride24ArventLicenceCheck?.();
        } catch (error) {
            if (current !== revision) return;
            busy = false;
            box.replaceChildren(node('p', error.message));
            const total = el('bookingExtrasTotal');
            if (total) { total.hidden = false; total.replaceChildren(node('p', error.message)); }
            const retry = node('button', label('Spróbuj ponownie', 'Try again')); retry.type = 'button'; retry.className = 'btn-secondary'; retry.onclick = refresh; box.append(retry);
            // Never permit booking with an unvalidated, stale quote.
            ready = false; el('confirmBookingBtn').disabled = true;
        }
    }
    function rczSecondPayload() {
        const v = Object.fromEntries(Object.entries(rczSecond).map(([k, x]) => [k, String(x ?? '').trim()]));
        if (!v.first_name && !v.last_name && !v.date_of_birth && !v.licence_number) return null;
        if (!v.first_name || !v.last_name || !/^\d{4}-\d\d-\d\d$/.test(v.date_of_birth))
            throw new Error(label('Podaj imię, nazwisko i datę urodzenia dodatkowego kierowcy albo wyczyść te pola.', 'Enter the additional driver’s first name, last name and date of birth, or clear those fields.'));
        const pickup = context().start_date;
        if (typeof pickup === 'string' && /^\d{4}-\d\d-\d\d$/.test(pickup)) {
            const age = Number(pickup.slice(0, 4)) - Number(v.date_of_birth.slice(0, 4)) - Number(pickup.slice(5) < v.date_of_birth.slice(5));
            if (age < 25) throw new Error(label('Dodatkowy kierowca musi mieć co najmniej 25 lat w dniu odbioru.', 'The additional driver must be at least 25 on the pick-up date.'));
        }
        return {first_name: v.first_name, last_name: v.last_name, date_of_birth: v.date_of_birth, ...(v.licence_number ? {licence_number: v.licence_number} : {})};
    }
    return {
        async start() { quote = null; selections = []; border = "none"; birthDate = ""; birthDriver = null;
            rczSecond = {first_name: '', last_name: '', date_of_birth: '', licence_number: ''}; await refresh(); },
        refresh,
        close() { ++revision; ready = false; busy = false; el('kayfleetDriverPriceHint')?.remove();
            if (rczHidRow && el('additionalDriverRow')) el('additionalDriverRow').hidden = false; rczHidRow = false;
            rczSecond = {first_name: '', last_name: '', date_of_birth: '', licence_number: ''}; },
        payload() {
            if (selections.length && !quote?.enabled) throw new Error(label('Płatne dodatki nie są obecnie dostępne. Nie można ich pominąć po cichu.', 'Paid extras are currently unavailable and cannot be silently removed.'));
            if (!ready || busy || quoteContext !== JSON.stringify(context())) throw new Error(label('Sprawdź aktualne podsumowanie ceny.', 'Review the current price summary.'));
            if ((quote?.premtimi || quote?.rentacarzone?.birth_date_required) && !birthDate) throw new Error(label('Podaj datę urodzenia głównego kierowcy.', 'Enter the main driver’s date of birth.'));
            const second = quote?.rentacarzone?.additional_driver?.allowed ? rczSecondPayload() : null;
            return quote?.enabled ? { ...(quote?.premtimi ? {premtimi_birth_date:birthDate} : {}), ...(second ? {rentacarzone_additional_driver: second} : {}), ...(quote?.rentacarzone?.birth_date_required ? {rentacarzone_birth_date:birthDate} : {}), pricing_version: 2, pricing_fingerprint: quote.fingerprint, extras: selections.map(x => ({ ...x })), ...(quote.api_quote_id ? {api_quote_id:quote.api_quote_id} : {}) } : {};
        },
        canSubmit: () => ready && !busy && (!quote?.arvent || !selections.length || quote.enabled === true),
    };
}
