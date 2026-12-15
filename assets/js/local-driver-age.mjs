// Local ACCOUNT driver selection only. Server validation remains authoritative.
export function configureLocalDriverAge({car, partner, owner, drivers, mainSelect, extraSelect, isEn}) {
    if (!car || partner?.provider_type !== "local" || car.driver_included === true) return null;
    // Match driver-age.mjs on the server: class minimum overrides partner minimum.
    const min = Number(car.min_driver_age ?? partner.min_driver_age ?? 21);
    const max = partner.max_driver_age == null ? null : Number(partner.max_driver_age);
    const people = new Map([["", owner], ...drivers.map(d => [String(d.id), d])]);
    const reason = person => {
        const age = Number(person?.age);
        if (!person || person.age == null || person.age === "" || !Number.isInteger(age) || age <= 0)
            return {pl:"uzupełnij wiek w Profilu", en:"add age in Profile"};
        if (age < min) return {pl:`za młody – min. ${min} lat`, en:`too young – min. age ${min}`};
        if (max !== null && age > max) return {pl:`powyżej limitu – maks. ${max} lat`, en:`above age limit – max. ${max}`};
        return null;
    };
    const previousMain = mainSelect.value;
    for (const select of [mainSelect, extraSelect]) {
        for (const option of Array.from(select.options)) {
            if (option.value === "none") continue;
            const person = people.get(option.value);
            const issue = reason(person);
            if (!issue) continue;
            const plName = option.value === "" ? `Ja (${owner.name})` : person?.name || "Kierowca";
            const enName = option.value === "" ? `Me (${owner.name})` : person?.name || "Driver";
            option.disabled = true;
            option.dataset.pl = `${plName} — ${issue.pl}`;
            option.dataset.en = `${enName} — ${issue.en}`;
            option.textContent = isEn ? option.dataset.en : option.dataset.pl;
        }
    }
    const placeholder = mainSelect.ownerDocument.createElement("option");
    placeholder.value = "__r24_choose_eligible_driver__";
    placeholder.disabled = true;
    placeholder.dataset.pl = "Wybierz kierowcę spełniającego wymagania wiekowe";
    placeholder.dataset.en = "Select a driver who meets the age requirements";
    placeholder.textContent = isEn ? placeholder.dataset.en : placeholder.dataset.pl;
    mainSelect.prepend(placeholder);
    mainSelect.value = reason(people.get(previousMain)) ? placeholder.value : previousMain;
    extraSelect.value = "none";
    const mainValid = () => !reason(people.get(mainSelect.value));
    const valid = () => mainValid() && (extraSelect.value === "none" || !reason(people.get(extraSelect.value)));
    return {mainValid, valid, min, max};
}
