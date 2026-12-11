/**
 * TikaModel - data helpers for the editor, without any DOM access.
 *
 * The editor works directly on the plain "system" object that is exported as
 * JSON (see test/test.json): these functions only fill in defaults and mutate
 * that object.
 */
const TikaModel = (() => {
    const DAY = 86400000;
    const DEFAULT_TITLE = "Nouvel itinéraire technique";
    const DEFAULT_STEP_COLOR = "#0db3bf";

    function defaultSystem() {
        return {
            "title": DEFAULT_TITLE,
            "options": {
                "view": "horizontal",
                "show_transcript": true,
                "title_top_interventions": "Contrôle adventices",
                "title_bottom_interventions": "Autres interventions",
                "title_steps": "Étapes de la rotation dans la parcelle",
            },
            "address": {
                "raw": "",
                "town": "",
                "region": "",
                "country": "France",
                "department": "",
                "gpsLocation": null
            },
            "steps": []
        };
    }

    function toDate(value, fallback) {
        const date = value instanceof Date ? new Date(value.valueOf()) : new Date(value);
        return isNaN(date) ? fallback : date;
    }

    /** Date at 00:00 UTC of the given day: steps dates are stored that way. */
    function utcDay(date) {
        const d = new Date(date);
        return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }

    /** 'YYYY-MM-DD' for <input type="date"> */
    function toInputDate(date) {
        const d = toDate(date, null);
        return d ? d.toISOString().split('T')[0] : "";
    }

    function fromInputDate(value) {
        if (!value) return null;
        const d = new Date(value + "T00:00:00.000Z");
        return isNaN(d) ? null : d;
    }

    function addMonths(date, months) {
        const d = new Date(date);
        d.setUTCMonth(d.getUTCMonth() + months);
        return d;
    }

    function addDays(date, days) {
        return new Date(new Date(date).valueOf() + days * DAY);
    }

    function addYears(date, years) {
        const d = new Date(date);
        d.setUTCFullYear(d.getUTCFullYear() + years);
        return d;
    }

    function formatDate(date, withYear = true) {
        const d = toDate(date, null);
        if (!d) return "";
        const opts = { day: 'numeric', month: 'short', timeZone: 'UTC' };
        if (withYear) opts.year = 'numeric';
        return d.toLocaleDateString('fr-FR', opts);
    }

    function formatRelativeDay(day) {
        day = Number(day) || 0;
        return day >= 0 ? "J+" + day : "J" + day;
    }

    function normalizeIntervention(intervention) {
        intervention.id = intervention.id ?? crypto.randomUUID();
        intervention.name = intervention.name ?? "";
        intervention.description = intervention.description ?? "";
        intervention.type = intervention.type === "intervention_top" ? "intervention_top" : "intervention_bottom";
        intervention.day = Number(intervention.day) || 0;
        return intervention;
    }

    function normalizeStep(step, imported = false) {
        step.id = step.id ?? crypto.randomUUID();
        step.name = step.name ?? "";
        step.color = step.color ?? DEFAULT_STEP_COLOR;
        step.startDate = toDate(step.startDate, utcDay(new Date()));
        step.endDate = toDate(step.endDate, addMonths(step.startDate, 2));
        if (step.endDate <= step.startDate)
            step.endDate = addMonths(step.startDate, 1);
        step.description = step.description ?? "";

        // Deprecated attributes are appended to the description (as the renderer does)
        if (Array.isArray(step.attributes) && step.attributes.length > 0) {
            step.description += "\n\n";
            step.attributes.forEach((attr) => { step.description += `${attr.name} : ${attr.value}\n`; });
        }
        delete step.attributes;
        step.secondary_crop = step.secondary_crop ?? false;
        step.interventions = Array.isArray(step.interventions) ? step.interventions : [];
        step.interventions.forEach(normalizeIntervention);
        sortInterventions(step);

        // These flags tell whether the crop info API may still fill in the
        // field: never for a step that comes from a file.
        if (imported) {
            step.useDefaultColor = false;
            step.useDefaultStartDate = false;
            step.useDefaultEndDate = false;
        } else {
            step.useDefaultColor = step.useDefaultColor ?? true;
            step.useDefaultStartDate = step.useDefaultStartDate ?? true;
            step.useDefaultEndDate = step.useDefaultEndDate ?? true;
        }
        return step;
    }

    /**
     * Files exported before the `address` struct existed have region/address/
     * latitude/longitude directly under `options`.
     */
    function migrateLegacyAddress(system) {
        const opts = system.options || {};

        if (system.address || !(opts.region || opts.address || opts.latitude || opts.longitude))
            return;

        const lat = parseFloat(opts.latitude);
        const lng = parseFloat(opts.longitude);

        system.address = {
            raw: opts.address ?? "",
            town: "",
            region: opts.region ?? "",
            country: "",
            department: "",
            gpsLocation: (!isNaN(lat) && !isNaN(lng)) ? { lat, lng } : null
        };

        delete opts.region;
        delete opts.address;
        delete opts.latitude;
        delete opts.longitude;
    }

    /** Fill in the defaults of a system loaded from a file, a backend or the history. */
    function normalizeSystem(system, imported = false) {
        const defaults = defaultSystem();
        system.title = system.title ?? defaults.title;
        system.options = Object.assign({}, defaults.options, system.options ?? {});
        if (system.options.view !== "horizontal")
            system.options.view = "donut";
        migrateLegacyAddress(system);
        system.address = Object.assign({}, defaults.address, system.address ?? {});
        system.steps = Array.isArray(system.steps) ? system.steps : [];
        system.steps.forEach((step) => normalizeStep(step, imported));
        sortSteps(system);
        return system;
    }

    function sortSteps(system) {
        system.steps.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
    }

    function serialize(system) {
        return JSON.stringify(system);
    }

    function deserialize(json) {
        return normalizeSystem(JSON.parse(json));
    }

    function clone(value) {
        return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
    }

    /** Day after the end of the last step, or today for an empty rotation. */
    function rotationEnd(system, exceptStepId = null) {
        let latest = null;
        system.steps.forEach((step) => {
            if (step.id !== exceptStepId && (latest == null || step.endDate > latest))
                latest = step.endDate;
        });
        return latest ? addDays(latest, 1) : utcDay(new Date());
    }

    function findStep(system, stepId) {
        return system.steps.find((step) => step.id === stepId) ?? null;
    }

    function findIntervention(system, interventionId) {
        for (const step of system.steps) {
            const intervention = step.interventions.find((itv) => itv.id === interventionId);
            if (intervention)
                return { step, intervention };
        }
        return null;
    }

    function interventionDate(step, intervention) {
        return addDays(step.startDate, Number(intervention.day) || 0);
    }

    function dayFromDate(step, date) {
        return Math.round((utcDay(date) - utcDay(step.startDate)) / DAY);
    }

    /**
     * The step an intervention at this date belongs to: a main crop covering the
     * date, else a secondary crop covering it, else the closest step.
     */
    function stepAt(system, date) {
        const t = new Date(date).valueOf();
        const covering = system.steps.filter((s) => s.startDate.valueOf() <= t && t <= s.endDate.valueOf());
        const main = covering.find((s) => !s.secondary_crop);
        if (main) return main;
        if (covering.length) return covering[0];

        let best = null, bestDistance = Infinity;
        system.steps.forEach((s) => {
            const distance = Math.min(Math.abs(s.startDate - t), Math.abs(s.endDate - t));
            if (distance < bestDistance) {
                best = s;
                bestDistance = distance;
            }
        });
        return best;
    }

    function createStep(system, fields = {}) {
        const step = normalizeStep(Object.assign({ name: "Nouvelle étape" }, fields));
        if (!fields.endDate)
            step.endDate = addMonths(step.startDate, 2);
        system.steps.push(step);
        sortSteps(system);
        return step;
    }

    function createIntervention(step, fields = {}) {
        const intervention = normalizeIntervention(Object.assign({ name: "Nouvelle intervention", day: 0 }, fields));
        step.interventions.push(intervention);
        sortInterventions(step);
        return intervention;
    }

    function sortInterventions(step) {
        step.interventions.sort((a, b) => (Number(a.day) || 0) - (Number(b.day) || 0));
    }

    function removeStep(system, stepId) {
        system.steps = system.steps.filter((step) => step.id !== stepId);
    }

    function removeIntervention(step, interventionId) {
        step.interventions = step.interventions.filter((itv) => itv.id !== interventionId);
    }

    /** Copy a step (and its interventions) after the end of the rotation, keeping its season. */
    function duplicateStep(system, stepId) {
        const original = findStep(system, stepId);
        if (!original) return null;

        const end = rotationEnd(system);
        let years = 0;
        while (addYears(original.startDate, years) < end)
            years++;

        const copy = clone(original);
        copy.id = crypto.randomUUID();
        copy.startDate = addYears(original.startDate, years);
        copy.endDate = addYears(original.endDate, years);
        copy.interventions = (copy.interventions ?? []).map((itv) => Object.assign(itv, { id: crypto.randomUUID() }));
        normalizeStep(copy);
        copy.useDefaultColor = copy.useDefaultStartDate = copy.useDefaultEndDate = false;

        system.steps.push(copy);
        sortSteps(system);
        return copy;
    }

    function duplicateIntervention(step, interventionId) {
        const original = step.interventions.find((itv) => itv.id === interventionId);
        if (!original) return null;

        const copy = clone(original);
        copy.id = crypto.randomUUID();
        copy.day = (Number(original.day) || 0) + 15; // a bit later, so both are visible
        step.interventions.push(copy);
        sortInterventions(step);
        return copy;
    }

    function shiftStepYears(step, years) {
        step.startDate = addYears(step.startDate, years);
        step.endDate = addYears(step.endDate, years);
    }

    function durationLabel(step) {
        const months = Math.round((step.endDate - step.startDate) / (30 * DAY));
        if (months < 1) {
            const days = Math.round((step.endDate - step.startDate) / DAY);
            return days + " jour" + (days > 1 ? "s" : "");
        }
        if (months < 24) return months + " mois";
        return Math.floor(months / 12) + " ans" + (months % 12 ? " et " + (months % 12) + " mois" : "");
    }

    return {
        DAY, DEFAULT_TITLE,
        defaultSystem, normalizeSystem, normalizeStep, sortSteps,
        serialize, deserialize, clone,
        utcDay, toInputDate, fromInputDate, addDays, addMonths, addYears, formatDate, formatRelativeDay,
        rotationEnd, findStep, findIntervention, interventionDate, dayFromDate, stepAt,
        createStep, createIntervention, sortInterventions, removeStep, removeIntervention,
        duplicateStep, duplicateIntervention, shiftStepYears, durationLabel,
    };
})();

window.TikaModel = TikaModel;
