// Saved date of birth (profiles.birth_date / drivers.birth_date, optional).
// Shared by the client profile and the booking window. The stored age field
// stays for the Android app and is kept equal to the age calculated from the
// date of birth. Dates never leave the client's own profile requests.
(function () {
    function valid(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(value + "T00:00:00Z");
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= "1900-01-01";
    }
    function today() {
        const d = new Date();
        return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }
    // Completed years on the given day (for example the pick-up day).
    function ageOn(birth, day) {
        const on = day || today();
        if (!valid(birth) || !valid(on) || birth >= on) return null;
        return Number(on.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(on.slice(5) < birth.slice(5));
    }
    // Typing a date of birth fills the age field with the matching age.
    function bind(birthInput, ageInput) {
        if (!birthInput || !ageInput) return;
        const sync = () => {
            const age = ageOn(birthInput.value);
            if (age !== null) ageInput.value = String(age);
        };
        birthInput.addEventListener("input", sync);
        birthInput.addEventListener("change", sync);
    }
    window.Ride24BirthDate = { valid, today, ageOn, bind };
})();
