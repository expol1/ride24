// Offline ISO 3166-1 list; labels generated from CLDR (Polish/English).
const COUNTRIES = [["AD","Andora","Andorra"],["AE","Zjednoczone Emiraty Arabskie","United Arab Emirates"],["AF","Afganistan","Afghanistan"],["AG","Antigua i Barbuda","Antigua & Barbuda"],["AI","Anguilla","Anguilla"],["AL","Albania","Albania"],["AM","Armenia","Armenia"],["AO","Angola","Angola"],["AQ","Antarktyda","Antarctica"],["AR","Argentyna","Argentina"],["AS","Samoa Amerykańskie","American Samoa"],["AT","Austria","Austria"],["AU","Australia","Australia"],["AW","Aruba","Aruba"],["AX","Wyspy Alandzkie","Åland Islands"],["AZ","Azerbejdżan","Azerbaijan"],["BA","Bośnia i Hercegowina","Bosnia & Herzegovina"],["BB","Barbados","Barbados"],["BD","Bangladesz","Bangladesh"],["BE","Belgia","Belgium"],["BF","Burkina Faso","Burkina Faso"],["BG","Bułgaria","Bulgaria"],["BH","Bahrajn","Bahrain"],["BI","Burundi","Burundi"],["BJ","Benin","Benin"],["BL","Saint-Barthélemy","St. Barthélemy"],["BM","Bermudy","Bermuda"],["BN","Brunei","Brunei"],["BO","Boliwia","Bolivia"],["BQ","Niderlandy Karaibskie","Caribbean Netherlands"],["BR","Brazylia","Brazil"],["BS","Bahamy","Bahamas"],["BT","Bhutan","Bhutan"],["BV","Wyspa Bouveta","Bouvet Island"],["BW","Botswana","Botswana"],["BY","Białoruś","Belarus"],["BZ","Belize","Belize"],["CA","Kanada","Canada"],["CC","Wyspy Kokosowe","Cocos (Keeling) Islands"],["CD","Demokratyczna Republika Konga","Congo - Kinshasa"],["CF","Republika Środkowoafrykańska","Central African Republic"],["CG","Kongo","Congo - Brazzaville"],["CH","Szwajcaria","Switzerland"],["CI","Côte d’Ivoire","Côte d’Ivoire"],["CK","Wyspy Cooka","Cook Islands"],["CL","Chile","Chile"],["CM","Kamerun","Cameroon"],["CN","Chiny","China"],["CO","Kolumbia","Colombia"],["CR","Kostaryka","Costa Rica"],["CU","Kuba","Cuba"],["CV","Republika Zielonego Przylądka","Cape Verde"],["CW","Curaçao","Curaçao"],["CX","Wyspa Bożego Narodzenia","Christmas Island"],["CY","Cypr","Cyprus"],["CZ","Czechy","Czechia"],["DE","Niemcy","Germany"],["DJ","Dżibuti","Djibouti"],["DK","Dania","Denmark"],["DM","Dominika","Dominica"],["DO","Dominikana","Dominican Republic"],["DZ","Algieria","Algeria"],["EC","Ekwador","Ecuador"],["EE","Estonia","Estonia"],["EG","Egipt","Egypt"],["EH","Sahara Zachodnia","Western Sahara"],["ER","Erytrea","Eritrea"],["ES","Hiszpania","Spain"],["ET","Etiopia","Ethiopia"],["FI","Finlandia","Finland"],["FJ","Fidżi","Fiji"],["FK","Falklandy","Falkland Islands"],["FM","Mikronezja","Micronesia"],["FO","Wyspy Owcze","Faroe Islands"],["FR","Francja","France"],["GA","Gabon","Gabon"],["GB","Wielka Brytania","United Kingdom"],["GD","Grenada","Grenada"],["GE","Gruzja","Georgia"],["GF","Gujana Francuska","French Guiana"],["GG","Guernsey","Guernsey"],["GH","Ghana","Ghana"],["GI","Gibraltar","Gibraltar"],["GL","Grenlandia","Greenland"],["GM","Gambia","Gambia"],["GN","Gwinea","Guinea"],["GP","Gwadelupa","Guadeloupe"],["GQ","Gwinea Równikowa","Equatorial Guinea"],["GR","Grecja","Greece"],["GS","Georgia Południowa i Sandwich Południowy","South Georgia & South Sandwich Islands"],["GT","Gwatemala","Guatemala"],["GU","Guam","Guam"],["GW","Gwinea Bissau","Guinea-Bissau"],["GY","Gujana","Guyana"],["HK","SRA Hongkong (Chiny)","Hong Kong SAR China"],["HM","Wyspy Heard i McDonalda","Heard & McDonald Islands"],["HN","Honduras","Honduras"],["HR","Chorwacja","Croatia"],["HT","Haiti","Haiti"],["HU","Węgry","Hungary"],["ID","Indonezja","Indonesia"],["IE","Irlandia","Ireland"],["IL","Izrael","Israel"],["IM","Wyspa Man","Isle of Man"],["IN","Indie","India"],["IO","Brytyjskie Terytorium Oceanu Indyjskiego","British Indian Ocean Territory"],["IQ","Irak","Iraq"],["IR","Iran","Iran"],["IS","Islandia","Iceland"],["IT","Włochy","Italy"],["JE","Jersey","Jersey"],["JM","Jamajka","Jamaica"],["JO","Jordania","Jordan"],["JP","Japonia","Japan"],["KE","Kenia","Kenya"],["KG","Kirgistan","Kyrgyzstan"],["KH","Kambodża","Cambodia"],["KI","Kiribati","Kiribati"],["KM","Komory","Comoros"],["KN","Saint Kitts i Nevis","St. Kitts & Nevis"],["KP","Korea Północna","North Korea"],["KR","Korea Południowa","South Korea"],["KW","Kuwejt","Kuwait"],["KY","Kajmany","Cayman Islands"],["KZ","Kazachstan","Kazakhstan"],["LA","Laos","Laos"],["LB","Liban","Lebanon"],["LC","Saint Lucia","St. Lucia"],["LI","Liechtenstein","Liechtenstein"],["LK","Sri Lanka","Sri Lanka"],["LR","Liberia","Liberia"],["LS","Lesotho","Lesotho"],["LT","Litwa","Lithuania"],["LU","Luksemburg","Luxembourg"],["LV","Łotwa","Latvia"],["LY","Libia","Libya"],["MA","Maroko","Morocco"],["MC","Monako","Monaco"],["MD","Mołdawia","Moldova"],["ME","Czarnogóra","Montenegro"],["MF","Saint-Martin","St. Martin"],["MG","Madagaskar","Madagascar"],["MH","Wyspy Marshalla","Marshall Islands"],["MK","Macedonia Północna","North Macedonia"],["ML","Mali","Mali"],["MM","Mjanma (Birma)","Myanmar (Burma)"],["MN","Mongolia","Mongolia"],["MO","SRA Makau (Chiny)","Macao SAR China"],["MP","Mariany Północne","Northern Mariana Islands"],["MQ","Martynika","Martinique"],["MR","Mauretania","Mauritania"],["MS","Montserrat","Montserrat"],["MT","Malta","Malta"],["MU","Mauritius","Mauritius"],["MV","Malediwy","Maldives"],["MW","Malawi","Malawi"],["MX","Meksyk","Mexico"],["MY","Malezja","Malaysia"],["MZ","Mozambik","Mozambique"],["NA","Namibia","Namibia"],["NC","Nowa Kaledonia","New Caledonia"],["NE","Niger","Niger"],["NF","Norfolk","Norfolk Island"],["NG","Nigeria","Nigeria"],["NI","Nikaragua","Nicaragua"],["NL","Holandia","Netherlands"],["NO","Norwegia","Norway"],["NP","Nepal","Nepal"],["NR","Nauru","Nauru"],["NU","Niue","Niue"],["NZ","Nowa Zelandia","New Zealand"],["OM","Oman","Oman"],["PA","Panama","Panama"],["PE","Peru","Peru"],["PF","Polinezja Francuska","French Polynesia"],["PG","Papua-Nowa Gwinea","Papua New Guinea"],["PH","Filipiny","Philippines"],["PK","Pakistan","Pakistan"],["PL","Polska","Poland"],["PM","Saint-Pierre i Miquelon","St. Pierre & Miquelon"],["PN","Pitcairn","Pitcairn Islands"],["PR","Portoryko","Puerto Rico"],["PS","Terytoria Palestyńskie","Palestinian Territories"],["PT","Portugalia","Portugal"],["PW","Palau","Palau"],["PY","Paragwaj","Paraguay"],["QA","Katar","Qatar"],["RE","Reunion","Réunion"],["RO","Rumunia","Romania"],["RS","Serbia","Serbia"],["RU","Rosja","Russia"],["RW","Rwanda","Rwanda"],["SA","Arabia Saudyjska","Saudi Arabia"],["SB","Wyspy Salomona","Solomon Islands"],["SC","Seszele","Seychelles"],["SD","Sudan","Sudan"],["SE","Szwecja","Sweden"],["SG","Singapur","Singapore"],["SH","Wyspa Świętej Heleny","St. Helena"],["SI","Słowenia","Slovenia"],["SJ","Svalbard i Jan Mayen","Svalbard & Jan Mayen"],["SK","Słowacja","Slovakia"],["SL","Sierra Leone","Sierra Leone"],["SM","San Marino","San Marino"],["SN","Senegal","Senegal"],["SO","Somalia","Somalia"],["SR","Surinam","Suriname"],["SS","Sudan Południowy","South Sudan"],["ST","Wyspy Świętego Tomasza i Książęca","São Tomé & Príncipe"],["SV","Salwador","El Salvador"],["SX","Sint Maarten","Sint Maarten"],["SY","Syria","Syria"],["SZ","Eswatini","Eswatini"],["TC","Turks i Caicos","Turks & Caicos Islands"],["TD","Czad","Chad"],["TF","Francuskie Terytoria Południowe i Antarktyczne","French Southern Territories"],["TG","Togo","Togo"],["TH","Tajlandia","Thailand"],["TJ","Tadżykistan","Tajikistan"],["TK","Tokelau","Tokelau"],["TL","Timor Wschodni","Timor-Leste"],["TM","Turkmenistan","Turkmenistan"],["TN","Tunezja","Tunisia"],["TO","Tonga","Tonga"],["TR","Turcja","Türkiye"],["TT","Trynidad i Tobago","Trinidad & Tobago"],["TV","Tuvalu","Tuvalu"],["TW","Tajwan","Taiwan"],["TZ","Tanzania","Tanzania"],["UA","Ukraina","Ukraine"],["UG","Uganda","Uganda"],["UM","Dalekie Wyspy Mniejsze Stanów Zjednoczonych","U.S. Outlying Islands"],["US","Stany Zjednoczone","United States"],["UY","Urugwaj","Uruguay"],["UZ","Uzbekistan","Uzbekistan"],["VA","Watykan","Vatican City"],["VC","Saint Vincent i Grenadyny","St. Vincent & Grenadines"],["VE","Wenezuela","Venezuela"],["VG","Brytyjskie Wyspy Dziewicze","British Virgin Islands"],["VI","Wyspy Dziewicze Stanów Zjednoczonych","U.S. Virgin Islands"],["VN","Wietnam","Vietnam"],["VU","Vanuatu","Vanuatu"],["WF","Wallis i Futuna","Wallis & Futuna"],["WS","Samoa","Samoa"],["YE","Jemen","Yemen"],["YT","Majotta","Mayotte"],["ZA","Republika Południowej Afryki","South Africa"],["ZM","Zambia","Zambia"],["ZW","Zimbabwe","Zimbabwe"]];
import { isFirstLicenceDate } from "./client-profile-required.mjs";

// Dates are presented as DD-MM-YYYY; validation and the API always use ISO.
// Retain the existing web date bounds and leave all rental date pickers alone.
export function licenceDisplay(iso) {
    if (!isFirstLicenceDate(iso)) return "";
    const [y,m,d] = iso.trim().split("-");
    return [d,m,y].join("-");
}

export function licenceIso(display, today) {
    const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(display ?? "").trim());
    if (!match) return null;
    const iso = [match[3],match[2],match[1]].join("-");
    return isFirstLicenceDate(iso,today) ? iso : null;
}

export function maskLicenceDate(raw) {
    const digits = String(raw ?? "").replace(/\D/g,"").slice(0,8);
    return [digits.slice(0,2),digits.slice(2,4),digits.slice(4,8)].filter(Boolean).join("-");
}

const cursorForDigits = (formatted, count) => {
    if (count <= 0) return 0;
    let seen = 0;
    for (let i=0; i<formatted.length; i++) {
        if (/\d/.test(formatted[i]) && ++seen === count) return i+1;
    }
    return formatted.length;
};

export function bindLicenceInput(input) {
    if (!input || input.dataset.r24LicenceBound) return;
    input.dataset.r24LicenceBound = "1";
    const update = () => {
        const old = input.value;
        const pos = input.selectionStart ?? old.length;
        const digitCount = old.slice(0,pos).replace(/\D/g,"").length;
        const formatted = maskLicenceDate(old);
        if (old !== formatted) {
            input.value = formatted;
            const next = cursorForDigits(formatted,digitCount);
            input.setSelectionRange(next,next);
        }
        input.removeAttribute("aria-invalid");
    };
    input.addEventListener("input", update);
    // Deleting either side of an automatic separator must also remove a digit,
    // otherwise the separator would be reinserted and the caret would get stuck.
    input.addEventListener("beforeinput", event => {
        if (input.readOnly || input.selectionStart !== input.selectionEnd) return;
        const pos = input.selectionStart;
        if (event.inputType === "deleteContentBackward" && pos > 1 && input.value[pos-1] === "-") {
            event.preventDefault();
            input.setRangeText("",pos-2,pos,"end");
            update();
        } else if (event.inputType === "deleteContentForward" && input.value[pos] === "-" && pos+1 < input.value.length) {
            event.preventDefault();
            input.setRangeText("",pos,pos+2,"end");
            update();
        }
    });
    input.addEventListener("paste", event => {
        if (input.readOnly) return;
        const raw = event.clipboardData?.getData("text")?.trim() || "";
        // Also support pasting the existing ISO representation into an empty or selected field.
        if (isFirstLicenceDate(raw) && (!input.value || (input.selectionStart===0 && input.selectionEnd===input.value.length))) {
            event.preventDefault();
            input.value = licenceDisplay(raw);
            input.setSelectionRange(input.value.length,input.value.length);
            input.removeAttribute("aria-invalid");
        }
    });
}

const normal = value => String(value ?? "").trim().toLowerCase().normalize("NFD")
    .replace(/\p{M}/gu,"").replace(/ł/g,"l");
const languageIndex = lang => lang === "en" ? 2 : 1;
export function matchCountry(value) {
    const query = normal(value);
    return query ? COUNTRIES.find(row => row.some(label => normal(label) === query)) || null : null;
}
export function searchCountries(query="", lang="pl") {
    const q = normal(query), index = languageIndex(lang);
    const collator = new Intl.Collator(lang === "en" ? "en" : "pl", {sensitivity:"base"});
    return COUNTRIES.filter(row => !q || normal(row[0]) === q || normal(row[1]).includes(q) || normal(row[2]).includes(q))
        .sort((a,b) => a[0]==="PL" ? -1 : b[0]==="PL" ? 1 : collator.compare(a[index],b[index]));
}

const countryControllers = new WeakMap();

// Accessible searchable list with an independent saved value. Legacy text is
// preserved until explicitly changed; a new choice uses the English country name.
export function bindCountryPicker(input, getLanguage=()=> "pl", requestEdit=null) {
    if (!input) return null;
    if (countryControllers.has(input)) return countryControllers.get(input);
    const box = input.closest(".r24-country-field");
    const list = box?.querySelector(".r24-country-options");
    if (!list) return null;
    const doc = input.ownerDocument;
    let stored = "", lastDisplay = "", selected = null, results = [], active = -1;
    const lang = () => getLanguage()==="en" ? "en" : "pl";
    const label = row => row[languageIndex(lang())];
    const close = () => {
        list.hidden = true;
        input.setAttribute("aria-expanded","false");
        input.removeAttribute("aria-activedescendant");
        active = -1;
    };
    const activate = index => {
        if (!results.length) return;
        active = Math.max(0,Math.min(index,results.length-1));
        Array.from(list.children).forEach((el,i) => el.classList.toggle("r24-country-active",i===active));
        const el = list.children[active];
        if (el) {
            input.setAttribute("aria-activedescendant",el.id);
            el.scrollIntoView?.({block:"nearest"});
        }
    };
    // A saved profile may be switched to its normal edit mode only by an
    // explicit click/key action. Merely focusing it does not unlock it.
    const enableEditing = () => {
        if (input.disabled) return false;
        if (input.readOnly) requestEdit?.();
        return !input.readOnly && !input.disabled;
    };
    const openFromAction = () => {
        if (!enableEditing()) return false;
        if (input.value===lastDisplay && input.value) input.select();
        if (list.hidden) render(input.value===lastDisplay ? "" : input.value);
        return true;
    };
    const choose = row => {
        if (input.readOnly || input.disabled) return;
        selected = row;
        stored = row[2];
        input.value = lastDisplay = label(row);
        input.removeAttribute("aria-invalid");
        close();
        input.focus();
        close();
    };
    const render = query => {
        if (input.readOnly || input.disabled) { close(); return; }
        results = searchCountries(query,lang());
        active = -1;
        input.removeAttribute("aria-activedescendant");
        list.replaceChildren();
        if (!results.length) {
            const empty = doc.createElement("div");
            empty.className = "r24-country-empty";
            empty.setAttribute("role","presentation");
            empty.textContent = lang()==="en" ? "No countries found" : "Brak pasujących krajów";
            list.append(empty);
        } else {
            for (const row of results) {
                const option = doc.createElement("button");
                option.type = "button";
                option.tabIndex = -1;
                option.id = list.id+"-"+row[0];
                option.className = "r24-country-option";
                option.setAttribute("role","option");
                option.setAttribute("aria-selected",String(selected?.[0]===row[0]));
                option.textContent = label(row);
                option.addEventListener("mousedown", event=>event.preventDefault());
                option.addEventListener("click",()=>choose(row));
                list.append(option);
            }
        }
        list.hidden = false;
        list.scrollTop = 0;
        input.setAttribute("aria-expanded","true");
    };
    const set = value => {
        stored = typeof value==="string" ? value.trim() : "";
        selected = matchCountry(stored);
        input.value = lastDisplay = selected ? label(selected) : stored;
        close();
    };
    const getValue = () => {
        if (input.value.trim()===lastDisplay.trim() && stored) return stored;
        const exact = matchCountry(input.value);
        return exact ? exact[2] : "";
    };
    const refresh = () => {
        if (input.value === lastDisplay && selected) input.value = lastDisplay = label(selected);
        input.placeholder = lang()==="en" ? "Select or search country" : "Wybierz lub wpisz kraj";
        input.title = lang()==="en" ? "Click to choose or change country" : "Kliknij, aby wybrać lub zmienić kraj";
        if (!list.hidden) render(input.value===lastDisplay ? "" : input.value);
    };
    input.addEventListener("focus",()=>{
        if (input.readOnly) return;
        const hasSavedDisplay = input.value===lastDisplay;
        if (hasSavedDisplay && input.value) input.select();
        render(hasSavedDisplay ? "" : input.value);
    });
    input.addEventListener("click",()=>{
        if (input.readOnly || list.hidden) openFromAction();
    });
    input.addEventListener("input",()=>{
        if (input.readOnly) return;
        // Don't silently reinterpret a partly edited legacy value as the previous selection.
        if (input.value !== lastDisplay) { stored=""; lastDisplay=""; selected=null; }
        input.removeAttribute("aria-invalid");
        render(input.value);
    });
    input.addEventListener("keydown",event=>{
        if (input.readOnly) {
            if (!["ArrowDown","ArrowUp","Enter"," "].includes(event.key)) return;
            if (!openFromAction()) return;
            event.preventDefault();
            if (event.key==="ArrowDown" || event.key==="ArrowUp") activate(event.key==="ArrowDown" ? 0 : results.length-1);
            return;
        }
        if (input.disabled) return;
        if (event.key==="ArrowDown" || event.key==="ArrowUp") {
            event.preventDefault();
            if (list.hidden) render(input.value===lastDisplay ? "" : input.value);
            activate(active < 0 ? (event.key==="ArrowDown" ? 0 : results.length-1) : active+(event.key==="ArrowDown" ? 1 : -1));
        } else if (event.key==="Enter" && !list.hidden) {
            event.preventDefault();
            const row = results[active] || matchCountry(input.value) || (results.length===1 ? results[0] : null);
            if (row) choose(row);
        } else if (event.key==="Escape" || event.key==="Tab") close();
    });
    box.addEventListener("focusout",event=>{ if (!box.contains(event.relatedTarget)) close(); });
    doc.addEventListener("pointerdown",event=>{ if (!box.contains(event.target)) close(); });
    const controller = {set,getValue,refresh,close};
    countryControllers.set(input,controller);
    set(input.value);
    refresh();
    return controller;
}
