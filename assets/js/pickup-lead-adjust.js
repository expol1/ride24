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


    // LOCAL desk hours: reuse the same partner_time_blocks and half-open wall-clock
    // windows as booking-items.mjs. Never use a representative suggestion's partner
    // ID as the only possible owner of a shared location.
    const deskCache = new Map(), DESK_TTL = 120000;
    const deskSlots = Array.from({length:48}, (_,i) =>
        String(Math.floor(i/2)).padStart(2,"0") + ":" + (i%2 ? "30" : "00"));
    const deskKey = loc => loc?.location_name && loc?.country
        ? JSON.stringify([loc.country,loc.city || "",loc.location_name]) : "";
    function timeSeconds(value) {
        if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) throw new Error("INVALID_TIME");
        const [h,m,s=0] = value.split(":").map(Number);
        return h*3600+m*60+s;
    }
    function inDeskWindow(actual, from, until) {
        const t=timeSeconds(actual), a=timeSeconds(from), b=timeSeconds(until);
        if (a===b) throw new Error("INVALID_TIME_WINDOW");
        return a<b ? t>=a && t<b : t>=a || t<b;
    }
    function pointOpen(row, event, time) {
        return !row.partners.partner_time_blocks.some(b => b.active === true &&
            (b.applies_to === "either" || b.applies_to === event) &&
            (!b.location_id || b.location_id === row.id) &&
            inDeskWindow(time,b.starts_at,b.ends_at));
    }
    function localRoutes(pickups, returns) {
        if (!Array.isArray(pickups) || !Array.isArray(returns) ||
            !pickups.length || !returns.length) return null;
        // API provider hours are still handled by their existing search/quote path.
        // On mixed locations do not hide a potentially available API offer.
        if ([...pickups,...returns].some(r => !r.partners ||
            !["local",null].includes(r.partners.provider_type) ||
            !Array.isArray(r.partners.partner_time_blocks))) return null;
        const routes=[];
        for (const p of pickups) {
            if (p.return_only === true) continue;
            for (const d of returns) {
                if (p.partner_id === d.partner_id) routes.push({pickup:p,drop:d});
            }
        }
        return routes.length ? routes : null;
    }
    async function readDeskLocation(db, loc) {
        const key=deskKey(loc);
        if (!key || !db) return null;
        const cached=deskCache.get(key);
        if (cached && Date.now()-cached.at<DESK_TTL) return cached.promise;
        const promise=(async () => {
            let q=db.from("partner_locations")
                .select("id,partner_id,return_only,partners!inner(id,provider_type,active,account_status,min_rental_days,partner_time_blocks(id,location_id,applies_to,starts_at,ends_at,active))")
                .eq("active",true).eq("partners.active",true).eq("partners.account_status","active")
                .eq("country",loc.country).eq("location_name",loc.location_name);
            if (loc.city) q=q.eq("city",loc.city);
            const {data,error}=await q.limit(101);
            if (error || !Array.isArray(data) || data.length>=101) throw new Error("DESK_HOURS_UNAVAILABLE");
            return data;
        })();
        if (deskCache.size>=32) deskCache.delete(deskCache.keys().next().value);
        deskCache.set(key,{at:Date.now(),promise});
        promise.catch(()=>{if(deskCache.get(key)?.promise===promise)deskCache.delete(key);});
        return promise;
    }
    async function hoursFor(db, pickup, drop) {
        // North Cyprus and shared Cyprus airport aliases keep the existing API
        // location correction path; its provider-side matching can cross names.
        const special = l => /^(north cyprus|cyprus north)$/i.test(l?.country || "") ||
            (/^cyprus$/i.test(l?.country || "") && l?.type === "airport");
        if (special(pickup) || special(drop) || !deskKey(pickup) || !deskKey(drop)) return null;
        const [p,d]=await Promise.all([readDeskLocation(db,pickup),readDeskLocation(db,drop)]);
        return localRoutes(p,d);
    }
    function hoursState(routes,form) {
        if (!routes?.length) return null;
        const p=String(form.pickup_time || "").slice(0,5), d=String(form.drop_time || "").slice(0,5);
        if (!deskSlots.includes(p) || !deskSlots.includes(d)) return null;
        // Precompute each route's allowed half-hour slots once; a union only
        // disables a slot when no eligible LOCAL partner can serve it.
        const candidates=routes.map(r=>({
            p:deskSlots.filter(t=>pointOpen(r.pickup,"pickup",t)),
            d:deskSlots.filter(t=>pointOpen(r.drop,"return",t)),
            min:Math.max(1,Number(r.pickup.partners.min_rental_days)||1)
        }));
        const pickupBlocked=deskSlots.filter(t=>!candidates.some(r=>r.p.includes(t)));
        const returnBlocked=deskSlots.filter(t=>!candidates.some(r=>r.d.includes(t)));
        const blocked=!candidates.some(r=>r.p.includes(p)&&r.d.includes(d));
        if (!pickupBlocked.length && !returnBlocked.length && !blocked) return null;
        let suggestion=null, best=Infinity;
        // Offer an explicit correction without moving dates or shortening the
        // number of full rental days. Preserve existing minimum-rental validation.
        if (blocked && root.Ride24RentalDuration) {
            const dur=root.Ride24RentalDuration;
            let original;
            try { original=dur.calculate(form.pickup_date,form.drop_date,p,d); } catch (_) {}
            if (original) {
                for (const r of candidates) for (const pp of r.p) for (const dd of r.d) {
                    let next;
                    try { next=dur.calculate(form.pickup_date,form.drop_date,pp,dd); } catch (_) { continue; }
                    if (next.fullDays<original.fullDays || !dur.meetsMinimum(next,r.min)) continue;
                    if (new Date(form.pickup_date+"T"+pp).getTime() < Date.now()-300000) continue;
                    const score=Math.abs(timeSeconds(pp)-timeSeconds(p))+Math.abs(timeSeconds(dd)-timeSeconds(d));
                    if (score<best) { best=score; suggestion={pickup_time:pp,drop_time:dd}; }
                }
            }
        }
        return {pickupBlocked,returnBlocked,blocked,suggestion};
    }
    function slotRanges(slots) {
        const groups=[];
        for (const t of slots) {
            const last=groups[groups.length-1];
            if (last && timeSeconds(t)-timeSeconds(last[last.length-1])===1800) last.push(t);
            else groups.push([t]);
        }
        return groups.map(g=>g.length===1 ? g[0] : g[0]+"–"+g[g.length-1]).join(", ");
    }

    root.Ride24PickupAdjust = Object.freeze({ RCZ_PARTNER_ID, adjust, rulesFor, message, hoursFor, hoursState, localRoutes, slotRanges });
})(typeof window !== "undefined" ? window : globalThis);
