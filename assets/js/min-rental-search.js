/**
 * Ride24 WEB rental minimum, including pickup-month seasonal rules.
 * A standalone dialog; no changes to the existing search form or its click handler.
 */
(() => {
  "use strict";
  const DAY_MS = 86400000;
  let checking = false;
  let bypass = false;
  let pending = null;
  let returnFocus = null;

  const lang = () => {
    try { return localStorage.getItem("lang") === "en" ? "en" : "pl"; }
    catch (_) { return "pl"; }
  };
  const t = (pl, en) => lang() === "en" ? en : pl;
  const utcDate = value => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const date = Date.parse(value + "T00:00:00.000Z");
    return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value
      ? date : NaN;
  };
  const rentalRules = window.Ride24RentalDuration;
  const addDays = (start, days) => rentalRules.dateAfter(start, days);

  async function locationsFor(db, selected) {
    if (!selected?.location_name) return [];
    let query = db.from("partner_locations")
      .select("partner_id,country,partners!inner(id,active,account_status,provider_type,api_enabled,min_booking_lead_hours,min_rental_days,seasonal_min_rental_days,seasonal_min_rental_months)")
      .eq("active", true).eq("location_name", selected.location_name)
      .eq("partners.active", true).eq("partners.account_status", "active");
    if (selected.country) query = query.eq("country", selected.country);
    if (selected.city) query = query.eq("city", selected.city);
    const {data, error} = await query.limit(1000);
    if (error) throw error;
    return data || [];
  }

  async function rulesAtLocation(search) {
    const db = window.supabaseClient;
    if (!db) return null;
    const dropLocation=search.drop_location || search.pickup_location;
    const same=JSON.stringify(search.pickup_location)===JSON.stringify(dropLocation);
    const pickupPromise=locationsFor(db,search.pickup_location);
    const [pickup,drop]=await Promise.all([pickupPromise,same?pickupPromise:locationsFor(db,dropLocation)]);
    if (!pickup.length) return null;
    const dropIds = new Set(drop.map(item => item.partner_id));
    const companies = new Map();
    for (const row of pickup) {
      const partner = Array.isArray(row.partners) ? row.partners[0] : row.partners;
      if (dropIds.has(row.partner_id) && partner) companies.set(row.partner_id, partner);
    }
    if (!companies.size) return null;

    const locals = [...companies].filter(([, partner]) => partner.provider_type !== "api").map(([id]) => id);
    const hasCars = new Set();
    if (locals.length) {
      const {data, error} = await db.from("car_classes")
        .select("partner_id").in("partner_id", locals).eq("active", true).limit(1000);
      if (error) throw error;
      for (const item of (data || [])) hasCars.add(item.partner_id);
    }

    const available = [...companies].filter(([id, partner]) => (
      partner.provider_type === "api" ? partner.api_enabled === true : hasCars.has(id)
    ));
    if (!available.length) return null;
    // The lowest eligible minimum wins; a stricter company cannot extend
    // someone else's shorter, valid rental at the same pickup location.
    const minimum = Math.min(...available.map(([, partner]) =>
      window.Ride24SeasonalMinimum.effectiveForPickup(partner, search.pickup_date).days));
    // Minimum booking lead time (partners.min_booking_lead_hours; locals 48 h,
    // Fast 48 h, Arvent 47 h, Caravel 48 h, instant API partners 0 h). The least
    // restrictive available partner wins, so an early date is only adjusted when
    // no partner on this route can serve it.
    const lead = window.Ride24LeadTime;
    const country = pickup[0]?.country || search.pickup_location?.country || "";
    // Without the shared script keep the previous Fast-only behaviour.
    let advance = available.every(([id, partner]) =>
      id === "776e8e67-0d41-4349-801c-f48fecfdc1d5" && partner.provider_type === "api") ? 48 : 0, zone = "Asia/Nicosia";
    if (lead) {
      const leads = available.map(([, partner]) => ({hours: lead.effectiveLeadHours(partner), zone: lead.partnerZone(partner, country)}));
      const least = leads.reduce((a, b) => (b.hours < a.hours ? b : a));
      advance = least.hours; zone = least.zone;
    }
    return {minimum,advance,zone,available};
  }

  const cyprusFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone:"Asia/Nicosia",year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"
  });
  function cyprusWall(ms) {
    const p=Object.fromEntries(cyprusFormatter.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
    return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second;
  }
  const outerCyprusInstant=(date,time)=>cyprusInstant(date,time);
  function cyprusInstant(date,time) {
    const wall=date+"T"+(time.length===5?time+":00":time);
    const candidates=["+02:00","+03:00"].map(offset=>Date.parse(wall+offset))
      .filter(ms=>Number.isFinite(ms)&&cyprusWall(ms)===wall);
    return candidates.length===1?candidates[0]:NaN;
  }
  function advanceProposal(search,rules,now=Date.now()) {
    if(!rules?.advance)return null;
    const zone=window.Ride24LeadTime?(rules.zone||"Asia/Nicosia"):"Asia/Nicosia";
    const wallFmt=new Intl.DateTimeFormat("en-GB",{timeZone:/^[+-]/.test(zone)?"Etc/GMT"+(zone[0]==="+"?"-":"+")+Number(zone.slice(1,3)):zone,
      year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
    const cyprusWall=ms=>{const p=Object.fromEntries(wallFmt.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
      return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second;};
    const cyprusInstant=(date,time)=>window.Ride24LeadTime?window.Ride24LeadTime.pickupEpoch(date,time,zone):outerCyprusInstant(date,time);
    const threshold=now+rules.advance*3600000;
    const selected=cyprusInstant(search.pickup_date,search.pickup_time||"10:00");
    if(Number.isFinite(selected)&&selected>=threshold)return null;
    // Use the first selectable 30-minute slot; skip ambiguous DST times.
    let ms=Math.ceil(threshold/1800000)*1800000;
    let wall=cyprusWall(ms);
    for(let i=0;i<8 && cyprusInstant(wall.slice(0,10),wall.slice(11,16))!==ms;i++){
      ms+=1800000;wall=cyprusWall(ms);
    }
    const pickup_date=wall.slice(0,10), pickup_time=wall.slice(11,16);
    if(cyprusInstant(pickup_date,pickup_time)!==ms)return null;
    const duration=rentalRules.calculate(search.pickup_date,search.drop_date,search.pickup_time||"10:00",search.drop_time||"10:00");
    const minimum=Math.min(...rules.available.map(([,partner])=>window.Ride24SeasonalMinimum.effectiveForPickup(partner,pickup_date).days));
    const endWall=new Date(Date.parse(wall+"Z")+Math.max(duration.elapsedMs,minimum*DAY_MS)).toISOString();
    return {pickup_date,pickup_time,drop_date:endWall.slice(0,10),drop_time:endWall.slice(11,16)};
  }

  function originalSearch(button) {
    bypass = true;
    try { button.click(); }
    finally { bypass = false; }
  }

  function modalElement() {
    let overlay = document.getElementById("r24-minimum-overlay");
    if (overlay) return overlay;
    const style = document.createElement("style");
    style.textContent = [
      "#r24-minimum-overlay{position:fixed;inset:0;z-index:2147483000;display:none;",
      "align-items:center;justify-content:center;padding:16px;box-sizing:border-box;",
      "background:rgba(15,23,42,.57)}",
      "#r24-minimum-overlay.r24-minimum-visible{display:flex}",
      ".r24-minimum-dialog{width:100%;max-width:360px;box-sizing:border-box;padding:23px;",
      "border-radius:17px;background:#fff;border:1px solid #e0eaca;",
      "color:#0f172a;box-shadow:0 22px 60px rgba(0,0,0,.22);font-family:Inter,Arial,sans-serif}",
      ".r24-minimum-icon{display:flex;align-items:center;justify-content:center;",
      "width:42px;height:42px;margin-bottom:12px;border-radius:12px;",
      "background:#f0f9e1;color:#315c16;font-size:21px}",
      ".r24-minimum-dialog h2{font-size:18px;line-height:1.35;font-weight:800;margin:0 0 8px}",
      ".r24-minimum-dialog p{font-size:14px;line-height:1.6;color:#475569;margin:0 0 15px}",
      ".r24-minimum-dates{border-radius:10px;background:#f5faec;border:1px solid #dfedca;",
      "color:#33591d;font-size:13px;line-height:1.5;font-weight:700;padding:11px;margin-bottom:17px}",
      ".r24-minimum-actions{display:flex;gap:10px}",
      ".r24-minimum-actions button{flex:1;min-width:0;border:0;border-radius:10px;",
      "padding:12px 8px;font-size:13px;font-weight:750;cursor:pointer}",
      "#r24-minimum-cancel{background:#f1f5f9;color:#334155}",
      "#r24-minimum-accept{background:#76c900;color:#15390a}",
      "#r24-minimum-overlay button:focus-visible{outline:3px solid #2563eb;outline-offset:3px}",
      "@media(prefers-reduced-motion:no-preference){.r24-minimum-dialog{animation:r24MinimumIn .16s ease-out}",
      "@keyframes r24MinimumIn{from{transform:translateY(7px);opacity:.7}to{transform:translateY(0);opacity:1}}}"
    ].join("");
    document.head.appendChild(style);
    overlay = document.createElement("div");
    overlay.id = "r24-minimum-overlay";
    overlay.innerHTML = [
      '<div class="r24-minimum-dialog" role="dialog" aria-modal="true" aria-labelledby="r24-minimum-title" aria-describedby="r24-minimum-description">',
      '<div class="r24-minimum-icon" aria-hidden="true">📅</div>',
      '<h2 id="r24-minimum-title"></h2>',
      '<p id="r24-minimum-description"></p>',
      '<div class="r24-minimum-dates" id="r24-minimum-dates"></div>',
      '<div class="r24-minimum-actions">',
      '<button type="button" id="r24-minimum-cancel"></button>',
      '<button type="button" id="r24-minimum-accept"></button>',
      '</div></div>'
    ].join("");
    document.body.appendChild(overlay);

    const close = () => {
      overlay.classList.remove("r24-minimum-visible");
      pending = null;
      if (returnFocus?.focus) returnFocus.focus();
    };
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    overlay.querySelector("#r24-minimum-cancel").addEventListener("click", close);
    overlay.querySelector("#r24-minimum-accept").addEventListener("click", () => {
      if (!pending) return;
      const {search, minimum, button, advanceRules, proposal, deskRoutes, deskOnly, noDesk} = pending;
      close();
      if(noDesk) return;
      if(proposal){
        const current=window.collectSearchData();
        if(JSON.stringify(current)!==JSON.stringify(search))return button.click();
        const nextAdvance=advanceProposal(search,advanceRules);
        const refreshed=nextAdvance && deskRoutes?.length ? window.Ride24PickupAdjust.deskProposal(deskRoutes,nextAdvance) : nextAdvance;
        if(nextAdvance && !refreshed) { showDesk(search,null,button);return; }
        if(refreshed && JSON.stringify(refreshed)!==JSON.stringify(proposal)) {
          showAdvance(search,advanceRules,refreshed,button,deskRoutes);return;
        }
        const pickup=document.getElementById("pickup-date"),drop=document.getElementById("drop-date");
        const pt=document.getElementById("pickup-time"),dt=document.getElementById("drop-time");
        if(!pickup||!drop||!pt||!dt)return;
        pickup.value=proposal.pickup_date;drop.value=proposal.drop_date;
        window.ride24DateRangePicker?.setDate([proposal.pickup_date,proposal.drop_date],false,"Y-m-d");
        pt.value=proposal.pickup_time;dt.value=proposal.drop_time;
        window.updateRide24DateRangeHint?.();
        if(deskOnly) button.click(); else originalSearch(button);return;
      }
      const dropInput = document.getElementById("drop-date");
      if (!dropInput) return;
      const end = rentalRules.earliestReturnDate(
        search.pickup_date, search.pickup_time || "10:00", search.drop_time || "10:00", minimum
      );
      dropInput.value = end;
      const picker = window.ride24DateRangePicker;
      if (picker?.setDate) picker.setDate([search.pickup_date, end], false, "Y-m-d");
      originalSearch(button);
    });
    document.addEventListener("keydown", event => {
      if (!overlay.classList.contains("r24-minimum-visible")) return;
      if (event.key === "Escape") { event.preventDefault(); close(); return; }
      if (event.key !== "Tab") return;
      const buttons = [...overlay.querySelectorAll("button")];
      if (event.shiftKey && document.activeElement === buttons[0]) {
        event.preventDefault(); buttons[1].focus();
      } else if (!event.shiftKey && document.activeElement === buttons[1]) {
        event.preventDefault(); buttons[0].focus();
      }
    });
    return overlay;
  }

  function showMinimum(search, minimum, button) {
    const overlay = modalElement();
    returnFocus = document.activeElement;
    pending = {search, minimum, button};
    overlay.querySelector("#r24-minimum-title").textContent = t("Minimalny okres wynajmu", "Minimum rental period");
    overlay.querySelector("#r24-minimum-description").textContent =
      t("W tej lokalizacji minimalny okres wynajmu wynosi " + minimum + " dni. Możemy dostosować datę zwrotu bez zmieniania pozostałych pól wyszukiwarki.",
        "The minimum rental period at this location is " + minimum + " days. You can extend the return date without changing other search fields.");
    overlay.querySelector("#r24-minimum-dates").textContent =
      t("Nowa data zwrotu: ", "New return date: ") + rentalRules.earliestReturnDate(
          search.pickup_date, search.pickup_time || "10:00", search.drop_time || "10:00", minimum
        );
    overlay.querySelector("#r24-minimum-cancel").textContent = t("Anuluj", "Cancel");
    overlay.querySelector("#r24-minimum-accept").textContent = t("Dostosuj datę", "Adjust date");
    overlay.classList.add("r24-minimum-visible");
    overlay.querySelector("#r24-minimum-accept").focus();
  }

  function showAdvance(search,rules,proposal,button,deskRoutes=null){
    const overlay=modalElement();
    returnFocus=document.activeElement;
    pending={search,button,advanceRules:rules,proposal,deskRoutes};
    overlay.querySelector("#r24-minimum-title").textContent=t("Najwcześniejszy termin odbioru","Earliest pickup date");
    overlay.querySelector("#r24-minimum-description").textContent=t(
      "W tej lokalizacji rezerwacje wymagają minimum "+rules.advance+" godzin wyprzedzenia. Proponowany termin uwzględnia godziny pracy i zachowuje co najmniej wybrany okres wynajmu.",
      "Bookings at this location require at least "+rules.advance+" hours' advance notice. The suggested dates respect desk hours and retain at least your selected rental duration.");
    overlay.querySelector("#r24-minimum-dates").textContent=t("Odbiór: ","Pickup: ")+proposal.pickup_date+" "+proposal.pickup_time+
      " · "+t("Zwrot: ","Return: ")+proposal.drop_date+" "+proposal.drop_time;
    overlay.querySelector("#r24-minimum-cancel").textContent=t("Anuluj","Cancel");
    overlay.querySelector("#r24-minimum-accept").textContent=t("Dostosuj daty","Adjust dates");
    overlay.classList.add("r24-minimum-visible");
    overlay.querySelector("#r24-minimum-accept").focus();
  }


  function showDesk(search,proposal,button,dateBlocked=false){
    const overlay=modalElement();
    returnFocus=document.activeElement;
    pending={search,button,proposal,deskOnly:true,noDesk:!proposal};
    overlay.querySelector("#r24-minimum-title").textContent=dateBlocked?t("Wypożyczalnia zamknięta","Rental office closed"):t("Godziny niedostępne","Times unavailable");
    overlay.querySelector("#r24-minimum-description").textContent=proposal
      ? (dateBlocked
        ? t("Wybrana data odbioru lub zwrotu przypada w dniu zamknięcia. Proponujemy najbliższy termin bez skracania wynajmu.","The pickup or return date falls on a closed day. We suggest the next eligible dates without shortening your rental.")
        : t("Proponujemy najbliższy termin w godzinach pracy, bez skracania wynajmu.","We suggest the next available times without shortening your rental."))
      : t("Wybierz inne godziny lub daty odbioru i zwrotu.","Choose different pickup and return times or dates.");
    overlay.querySelector("#r24-minimum-dates").textContent=proposal
      ? t("Odbiór: ","Pickup: ")+proposal.pickup_date+" "+proposal.pickup_time+" · "+t("Zwrot: ","Return: ")+proposal.drop_date+" "+proposal.drop_time
      : t("Sprawdź dostępne godziny na listach wyboru.","Check available times in the time selectors.");
    overlay.querySelector("#r24-minimum-cancel").textContent=t("Anuluj","Cancel");
    overlay.querySelector("#r24-minimum-accept").textContent=proposal?t("Dostosuj termin","Adjust times"):t("Zmień termin","Change dates");
    overlay.classList.add("r24-minimum-visible");
    overlay.querySelector("#r24-minimum-accept").focus();
  }

  // Capture the click before the existing search button handler. Its original
  // handler is NEVER edited, replaced or copied. Replay only once after validation.
  // Calendar: block days no partner on the selected route can serve
  // (least restrictive partner wins). Time-of-day is handled by the dialog.
  document.addEventListener("focusin", async event => {
    if (event.target?.id !== "pickup-date" || !window.collectSearchData || !window.ride24DateRangePicker) return;
    try {
      const search = window.collectSearchData();
      if (!search?.pickup_location) return;
      const rules = await rulesAtLocation(search);
      if (!rules?.advance) { window.ride24DateRangePicker.set("minDate", "today"); return; }
      const earliest = advanceProposal({...search, pickup_date: new Date().toISOString().slice(0,10), pickup_time: "00:00",
        drop_date: new Date().toISOString().slice(0,10), drop_time: "00:00"}, rules);
      if (earliest) window.ride24DateRangePicker.set("minDate", earliest.pickup_date);
    } catch (_) { /* never block the form on a lookup failure; the server still enforces */ }
  });

  document.addEventListener("click", async event => {
    const button = event.target?.closest?.("#searchBtn");
    if (!button || bypass || button.disabled) return;
    if (!window.collectSearchData || !window.supabaseClient) return;
    const search = window.collectSearchData();
    let rental;
    try {
      rental = rentalRules.calculate(
        search.pickup_date, search.drop_date,
        search.pickup_time || "10:00", search.drop_time || "10:00"
      );
    } catch (_) { return; }
    const dropInput = document.getElementById("smart-search-drop");
    if (!search.pickup_location || (dropInput?.value?.trim() && !search.drop_location)
        || !Number.isInteger(rental.billedDays) || rental.billedDays < 1 || rental.billedDays > 366) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (checking || pending) return;
    checking = true;
    try {
      let desks=null;
      try { desks=await window.Ride24PickupAdjust?.hoursFor(window.supabaseClient,search.pickup_location,search.drop_location||search.pickup_location); }
      catch (_) {
        // Do not launch an expensive results search when the desk-rule lookup fails.
        window.showToast?.(t("Nie udało się sprawdzić godzin i dni pracy. Spróbuj ponownie.","Could not check opening hours and days. Please try again."),"error");
        return;
      }
      if(JSON.stringify(window.collectSearchData())!==JSON.stringify(search)) return;
      const deskState=window.Ride24PickupAdjust?.hoursState(desks,search);
      if(deskState?.blocked) {
        showDesk(search,window.Ride24PickupAdjust.deskProposal(desks,search),button,deskState.dateBlocked);
        return;
      }
      const rules = await rulesAtLocation(search);
      if(JSON.stringify(window.collectSearchData())!==JSON.stringify(search)) return;
      const proposal = advanceProposal(search,rules);
      const needsMin=rules?.minimum && !rentalRules.meetsMinimum(rental,rules.minimum);
      const base=proposal||{pickup_date:search.pickup_date,pickup_time:search.pickup_time,
        drop_date:needsMin?rentalRules.earliestReturnDate(search.pickup_date,search.pickup_time,search.drop_time,rules.minimum):search.drop_date,drop_time:search.drop_time};
      const closed=window.Ride24PickupAdjust?.hoursState(desks,base);
      if(closed?.blocked){
        const corrected=window.Ride24PickupAdjust.deskProposal(desks,base);
        if(proposal&&corrected)showAdvance(search,rules,corrected,button,desks);
        else showDesk(search,corrected,button,closed.dateBlocked);
      }else if(proposal)showAdvance(search,rules,proposal,button,desks);
      else if(needsMin)showMinimum(search,rules.minimum,button);
      else originalSearch(button);
    } catch (error) {
      console.error("Ride24 minimum rental availability lookup failed", error);
      // Fail open for search only; the booking server always checks the rule.
      originalSearch(button);
    } finally {
      checking = false;
    }
  }, true);
})();
