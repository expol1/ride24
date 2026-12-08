// Search form: corrects the pick-up/return to the partner's lead time and minimum rental
// BEFORE results are loaded, in the location's local time (same rule as search, booking and
// payment: assets/js/booking-lead-time.js). Used for North Cyprus (Rent a Car Zone) only.
// The customer is always told about the change; nothing is changed silently.
(function (root) {
    "use strict";
    const RCZ_PARTNER_ID = "7fe075ea-60b1-44af-8f83-a18cd269e445";
    const SLOT_MS = 30 * 60000; // the form offers :00 and :30
    let rulesPromise = null;

    // Wall clock (YYYY-MM-DD, HH:MM) of an instant in a time zone.
    function wall(ms, zone) {
        const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit",
            day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
        return { date: p.year + "-" + p.month + "-" + p.day, time: p.hour + ":" + p.minute };
    }

    /**
     * form: {pickup_date, pickup_time, drop_date, drop_time}; rules: {leadHours, minDays, zone}.
     * Returns null when the form already meets the rules, otherwise the corrected four values
     * plus {lead_changed, minimum_changed}. The rental length is kept (never shortened).
     */
    function adjust(form, rules, now = Date.now()) {
        const lead = root.Ride24LeadTime, duration = root.Ride24RentalDuration;
        if (!lead || !duration || !rules) return null;
        let pickupDate = form.pickup_date, pickupTime = String(form.pickup_time || "").slice(0, 5);
        let dropDate = form.drop_date, dropTime = String(form.drop_time || "").slice(0, 5);
        const pickupMs = lead.pickupEpoch(pickupDate, pickupTime, rules.zone);
        if (!Number.isFinite(pickupMs)) return null;
        let length;
        try { length = duration.calculate(pickupDate, dropDate, pickupTime, dropTime); } catch (_) { length = null; }
        let leadChanged = false, minimumChanged = false;
        const earliest = now + rules.leadHours * 3600000;
        if (rules.leadHours > 0 && pickupMs < earliest) {
            const next = wall(Math.ceil(earliest / SLOT_MS) * SLOT_MS, rules.zone);
            const days = Math.max(1, length ? length.fullDays : 1);
            pickupDate = next.date; pickupTime = next.time;
            dropTime = pickupTime; dropDate = duration.dateAfter(pickupDate, days);
            leadChanged = true;
        }
        const now2 = (() => { try { return duration.calculate(pickupDate, dropDate, pickupTime, dropTime); } catch (_) { return null; } })();
        if (rules.minDays > 1 && (!now2 || !duration.meetsMinimum(now2, rules.minDays))) {
            dropDate = duration.earliestReturnDate(pickupDate, pickupTime, dropTime, rules.minDays);
            minimumChanged = true;
        }
        if (!leadChanged && !minimumChanged) return null;
        return { pickup_date: pickupDate, pickup_time: pickupTime, drop_date: dropDate, drop_time: dropTime,
            lead_changed: leadChanged, minimum_changed: minimumChanged };
    }

    // Partner configuration (partners.min_booking_lead_hours / min_rental_days), one read per page.
    function rulesFor(db, country) {
        if (!rulesPromise) {
            rulesPromise = db.from("partners").select("id,provider_type,min_booking_lead_hours,min_rental_days")
                .eq("id", RCZ_PARTNER_ID).maybeSingle()
                .then(({ data, error }) => {
                    if (error || !data) throw error || new Error("partner rules unavailable");
                    return data;
                })
                .catch(error => { rulesPromise = null; throw error; });
        }
        return rulesPromise.then(partner => ({
            leadHours: root.Ride24LeadTime.effectiveLeadHours(partner),
            minDays: Number.isInteger(partner.min_rental_days) && partner.min_rental_days > 1 ? partner.min_rental_days : 1,
            zone: root.Ride24LeadTime.zoneForCountry(country),
        }));
    }

    function message(fixed, lang) {
        const en = lang === "en";
        const when = fixed.pickup_date + " " + fixed.pickup_time + (en ? ", return " : ", zwrot ") + fixed.drop_date + " " + fixed.drop_time;
        const why = fixed.lead_changed && fixed.minimum_changed
            ? (en ? "minimum advance booking and minimum rental period" : "minimalnego wyprzedzenia i minimalnego okresu wynajmu")
            : fixed.lead_changed ? (en ? "minimum advance booking (local time)" : "minimalnego wyprzedzenia rezerwacji (czas lokalny)")
            : (en ? "minimum rental period" : "minimalnego okresu wynajmu");
        return en ? "Dates adjusted to the " + why + ": pick-up " + when + "."
            : "Termin dostosowano do " + why + ": odbiór " + when + ".";
    }

    root.Ride24PickupAdjust = Object.freeze({ RCZ_PARTNER_ID, adjust, rulesFor, message });
})(typeof window !== "undefined" ? window : globalThis);
