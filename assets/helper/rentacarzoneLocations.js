/* Rent a Car Zone only: PL/EN place labels, office vs car delivery, partner contact number.
 * Display only: stored location names, ids and search matching stay unchanged.
 * Mirror of supabase/functions/_shared/rentacarzone-locations.mjs (a test keeps both identical). */
(function (root) {
    "use strict";
    var PARTNER_ID = "7fe075ea-60b1-44af-8f83-a18cd269e445";
    var CONTACT_PHONE = "+90 533 885 55 33";
    var DELIVERY_CITY_PL = "Samochód zostanie dostarczony na terenie miasta. Miejsce odbioru i zwrotu uzgodnij z Rent a Car Zone.";
    var DELIVERY_CITY_EN = "The car is delivered within the city. Agree the pick-up and return point with Rent a Car Zone.";
    var PLACES = {
        ALSANCAK: { name: "Alsancak – Rent a Car Zone office", service: "office",
            pl: "Alsancak – biuro Rent a Car Zone", en: "Alsancak – Rent a Car Zone office",
            note_pl: "Odbiór i zwrot w biurze Rent a Car Zone.", note_en: "Pick-up and return at the Rent a Car Zone office." },
        ECN: { name: "Ercan Airport (ECN)", service: "airport_delivery",
            pl: "Lotnisko Ercan (ECN) – podstawienie auta", en: "Ercan Airport (ECN) – car delivery",
            note_pl: "Samochód zostanie podstawiony na lotnisko Ercan. Dokładne miejsce przekazania uzgodnij z Rent a Car Zone.",
            note_en: "The car is delivered to Ercan Airport. Agree the exact hand-over point with Rent a Car Zone." },
        KYRENIA: { name: "Kyrenia (Girne)", service: "city_delivery",
            pl: "Kyrenia (Girne) – dostawa na terenie miasta", en: "Kyrenia (Girne) – delivery within the city",
            note_pl: DELIVERY_CITY_PL, note_en: DELIVERY_CITY_EN },
        NICOSIA: { name: "Nicosia (Lefkoşa)", service: "city_delivery",
            pl: "Nikozja (Lefkoşa) – dostawa na terenie miasta", en: "Nicosia (Lefkoşa) – delivery within the city",
            note_pl: DELIVERY_CITY_PL, note_en: DELIVERY_CITY_EN },
        FAMAGUSTA: { name: "Famagusta (Gazimağusa)", service: "city_delivery",
            pl: "Famagusta (Gazimağusa) – dostawa na terenie miasta", en: "Famagusta (Gazimağusa) – delivery within the city",
            note_pl: DELIVERY_CITY_PL, note_en: DELIVERY_CITY_EN }
    };
    var KIND = {
        office: { pl: "Biuro wypożyczalni", en: "Rental office" },
        delivery: { pl: "Dostawa samochodu", en: "Car delivery" },
        phone: { pl: "Kontakt i numer alarmowy Rent a Car Zone", en: "Rent a Car Zone contact and emergency number" }
    };
    function norm(v) { return String(v == null ? "" : v).trim().toLowerCase(); }
    function esc(v) {
        return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    }
    function isPartner(partnerId) { return norm(partnerId) === PARTNER_ID; }
    // By partner code (ECN) or the stored internal name ("Ercan Airport (ECN)"); unknown -> null.
    function info(codeOrName) {
        var key = norm(codeOrName);
        if (!key) return null;
        for (var code in PLACES) {
            if (!Object.prototype.hasOwnProperty.call(PLACES, code)) continue;
            var p = PLACES[code];
            if (norm(code) === key || norm(p.name) === key) {
                return { code: code, location_name: p.name, service: p.service, delivery: p.service !== "office",
                    pl: p.pl, en: p.en, note_pl: p.note_pl, note_en: p.note_en, phone: CONTACT_PHONE, phone_source: "partner" };
            }
        }
        return null;
    }
    function lng(lang) { return lang === "en" ? "en" : "pl"; }
    // Label for a stored location name of an RCZ booking; other text returned unchanged.
    function label(nameOrInfo, lang) {
        var i = nameOrInfo && typeof nameOrInfo === "object" ? nameOrInfo : info(nameOrInfo);
        return i ? i[lng(lang)] : (nameOrInfo == null ? "" : String(nameOrInfo));
    }
    // Stored booking location name -> PL/EN label, only for Rent a Car Zone bookings.
    function displayName(partnerId, storedName, lang) {
        var i = isPartner(partnerId) ? info(storedName) : null;
        return i ? i[lng(lang)] : storedName;
    }
    // "Car delivery – <note> <contact line>" for booking details; "" for other partners.
    function detailText(partnerId, storedName, lang) {
        var i = isPartner(partnerId) ? info(storedName) : null;
        return i ? kind(i, lang) + " – " + note(i, lang) + " " + phoneLine(i, lang) + "." : "";
    }
    function kind(i, lang) { return i ? KIND[i.delivery ? "delivery" : "office"][lng(lang)] : ""; }
    function note(i, lang) { return i ? i["note_" + lng(lang)] : ""; }
    function phoneLine(i, lang) { return i ? KIND.phone[lng(lang)] + ": " + i.phone : ""; }
    // Card block for search results: place label, office/delivery badge, note, contact number.
    function cardHtml(i, lang) {
        if (!i) return "";
        var l = lng(lang);
        var tel = "tel:" + i.phone.replace(/\s+/g, "");
        return '<div class="r24-rcz-place" data-rcz-service="' + esc(i.service) + '">'
            + '<span class="r24-rcz-kind r24-rcz-kind--' + (i.delivery ? "delivery" : "office") + '">' + esc(kind(i, l)) + "</span> "
            + '<strong class="r24-rcz-label">' + esc(i[l]) + "</strong>"
            + '<div class="r24-rcz-note">' + esc(note(i, l)) + "</div>"
            + '<div class="r24-rcz-phone">' + esc(KIND.phone[l]) + ': <a href="' + esc(tel) + '">' + esc(i.phone) + "</a></div>"
            + "</div>";
    }
    root.Ride24RentACarZoneLocations = Object.freeze({
        PARTNER_ID: PARTNER_ID, CONTACT_PHONE: CONTACT_PHONE, PLACES: PLACES, KIND: KIND,
        isPartner: isPartner, info: info, label: label, displayName: displayName, detailText: detailText, kind: kind, note: note, phoneLine: phoneLine, cardHtml: cardHtml
    });
})(typeof window !== "undefined" ? window : globalThis);
