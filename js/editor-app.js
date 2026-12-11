/**
 * TikaEditor - the itinerary editor.
 *
 * The frise is the editing surface: clicking an item selects it and opens it
 * in the side panel (TikaInspector), clicking an empty area creates an item at
 * that date. The editor owns the `system` object (exported as is), the
 * selection, the undo/redo history and the backend loader.
 */
class TikaEditor {
    constructor() {
        this.system = TikaModel.defaultSystem();
        this.selection = { kind: 'root' };
        this.renderer = null;
        this.editorLoader = null;

        this.history = [];
        this.historyIndex = -1;
        this.commitTimer = null;
        this.renderTimer = null;
        this.cropInfoTimer = null;

        this.dom = {
            title: document.getElementById('tk-title'),
            chart: document.getElementById('itk'),
            empty: document.getElementById('tk-empty'),
            canvasFoot: document.getElementById('tk-canvas-foot'),
            undo: document.getElementById('tk-undo'),
            redo: document.getElementById('tk-redo'),
            notice: document.getElementById('tk-notice'),
        };

        this.inspector = new TikaInspector(this, document.getElementById('tk-inspector'));
    }

    initialize() {
        this.setupTopBar();
        this.setupKeyboard();
        this.setupLoader();
        this.loadSystem(this.system);
    }

    /* ------------------------------------------------------------------ */
    /* Loading                                                              */
    /* ------------------------------------------------------------------ */

    /**
     * Replace the whole itinerary (called by the loaders).
     * @param {boolean} imported true for data coming from a file or a backend:
     *   the crop info API then never overrides the steps' color and dates.
     */
    loadSystem(system, imported = true) {
        this.system = TikaModel.normalizeSystem(system, imported);
        this.selection = { kind: 'root' };
        this.history = [TikaModel.serialize(this.system)];
        this.historyIndex = 0;
        clearTimeout(this.commitTimer);
        this.commitTimer = null;

        this.refreshAll();
    }

    /** Kept for the loaders written against the previous editor */
    reloadCropsFromJson(system) {
        this.loadSystem(system);
    }

    setEmbedSnippet(snippet) {
        this.inspector.setEmbedSnippet(snippet);
    }

    setupLoader() {
        const host = window.location.hostname;
        const search = window.location.search;

        if ((host.includes("itinera") || host.includes("localhost")) && search.includes("itinera")) {
            // In Itinera: *.itinera.ag, or localhost with an itinera param
            this.editorLoader = new ItineraLoader(this);
            this.editorLoader.setupButtons();
            this.editorLoader.loadPageFromURL();
        } else if (host.includes("tripleperformance.ag") || host.includes("tripleperformance.fr")) {
            this.editorLoader = new WikiLoader(this);
            this.editorLoader.setupButtons();
            this.editorLoader.loadPageFromURL();
        } else {
            this.editorLoader = new DefaultLoader(this);
            this.editorLoader.setupButtons();
        }
    }

    /* ------------------------------------------------------------------ */
    /* Rendering                                                            */
    /* ------------------------------------------------------------------ */

    refreshAll() {
        this.dom.title.value = this.system.title;
        this.inspector.render();
        this.renderChart();
        this.refreshUndoButtons();
    }

    selectedId() {
        if (this.selection.kind === 'intervention') return this.selection.interventionId;
        if (this.selection.kind === 'step') return this.selection.stepId;
        return null;
    }

    renderChart() {
        clearTimeout(this.renderTimer);
        this.renderTimer = null;

        const empty = this.system.steps.length === 0;
        this.dom.empty.hidden = !empty;
        this.dom.chart.hidden = empty;
        this.dom.canvasFoot.hidden = empty;
        if (empty)
            return;

        if (!this.renderer) {
            this.renderer = new RotationRenderer(this.dom.chart, this.system, {
                selectedId: this.selectedId(),
                onSelect: (target) => this.onChartSelect(target),
                onBackgroundClick: (at) => this.onChartBackgroundClick(at),
            });
            this.renderer.render();
        } else {
            this.renderer.update(this.system, { selectedId: this.selectedId() });
            // The chart may have been hidden (empty rotation) when it was last sized
            this.renderer.resize();
        }
    }

    scheduleRender() {
        clearTimeout(this.renderTimer);
        this.renderTimer = setTimeout(() => this.renderChart(), 250);
    }

    /**
     * To be called after every change of the data.
     * @param {object} opts typing: the change comes from a key stroke, the chart
     *   and the history are updated a bit later; structural: rebuild the panel.
     */
    changed({ typing = false, structural = false } = {}) {
        if (structural)
            this.inspector.render();

        if (typing) {
            this.scheduleRender();
            this.scheduleCommit();
        } else {
            this.renderChart();
            this.commit();
        }
    }

    /* ------------------------------------------------------------------ */
    /* Selection                                                            */
    /* ------------------------------------------------------------------ */

    select(selection, { focus = null } = {}) {
        this.flushPending();
        this.selection = selection;
        this.inspector.render();
        this.renderChart();

        if (focus)
            this.inspector.focus(focus, true);
    }

    onChartSelect(target) {
        switch (target.kind) {
            case 'step':
                this.select({ kind: 'step', stepId: target.stepId });
                break;
            case 'intervention':
                this.select({ kind: 'intervention', stepId: target.stepId, interventionId: target.interventionId });
                break;
            case 'title':
                this.dom.title.focus();
                this.dom.title.select();
                break;
            case 'lane': {
                const field = { intervention_top: '#tk-title-top', step: '#tk-title-steps', intervention_bottom: '#tk-title-bottom' }[target.lane];
                this.select({ kind: 'root' }, { focus: field });
                break;
            }
        }
    }

    onChartBackgroundClick({ date, lane }) {
        date = TikaModel.utcDay(date);

        if (lane === 'step') {
            this.addStep({ startDate: date, useDefaultStartDate: false });
            return;
        }

        const step = TikaModel.stepAt(this.system, date);
        if (!step) {
            this.notify("Ajoutez d'abord une étape.");
            return;
        }
        this.addIntervention(step.id, lane, TikaModel.dayFromDate(step, date));
    }

    /* ------------------------------------------------------------------ */
    /* Actions                                                              */
    /* ------------------------------------------------------------------ */

    addStep(fields = {}) {
        this.flushPending();
        if (!fields.startDate)
            fields.startDate = TikaModel.rotationEnd(this.system);
        const step = TikaModel.createStep(this.system, fields);
        this.commit();
        this.select({ kind: 'step', stepId: step.id }, { focus: '#tk-step-name' });
    }

    addIntervention(stepId, type, day = null) {
        this.flushPending();
        const step = TikaModel.findStep(this.system, stepId);
        if (!step) return;

        if (day === null) {
            // After the last intervention of this lane, or at the start of the step
            const sameLane = step.interventions.filter((itv) => itv.type === type);
            day = sameLane.length ? (Number(sameLane[sameLane.length - 1].day) || 0) + 7 : 0;
        }

        const intervention = TikaModel.createIntervention(step, { type, day });
        this.commit();
        this.select({ kind: 'intervention', stepId: step.id, interventionId: intervention.id }, { focus: '#tk-itv-name' });
    }

    duplicateStep(stepId) {
        this.flushPending();
        const copy = TikaModel.duplicateStep(this.system, stepId);
        if (!copy) return;
        this.commit();
        this.select({ kind: 'step', stepId: copy.id });
        this.notify("Étape dupliquée à la fin de la rotation.");
    }

    shiftStep(stepId, years) {
        this.flushPending();
        const step = TikaModel.findStep(this.system, stepId);
        if (!step) return;
        TikaModel.shiftStepYears(step, years);
        TikaModel.sortSteps(this.system);
        this.changed({ structural: true });
    }

    duplicateIntervention(interventionId) {
        this.flushPending();
        const found = TikaModel.findIntervention(this.system, interventionId);
        if (!found) return;
        const copy = TikaModel.duplicateIntervention(found.step, interventionId);
        this.commit();
        this.select({ kind: 'intervention', stepId: found.step.id, interventionId: copy.id });
        this.notify("Intervention dupliquée 15 jours plus tard.");
    }

    /** Move an intervention to another step, keeping its date */
    moveIntervention(interventionId, stepId) {
        const found = TikaModel.findIntervention(this.system, interventionId);
        const target = TikaModel.findStep(this.system, stepId);
        if (!found || !target || found.step === target) return;

        const date = TikaModel.interventionDate(found.step, found.intervention);
        TikaModel.removeIntervention(found.step, interventionId);
        found.intervention.day = TikaModel.dayFromDate(target, date);
        target.interventions.push(found.intervention);
        TikaModel.sortInterventions(target);

        this.selection = { kind: 'intervention', stepId: target.id, interventionId };
        this.changed({ structural: true });
    }

    deleteSelection() {
        this.flushPending();
        const selection = this.selection;

        if (selection.kind === 'intervention') {
            const found = TikaModel.findIntervention(this.system, selection.interventionId);
            if (!found) return;
            TikaModel.removeIntervention(found.step, selection.interventionId);
            this.selection = { kind: 'step', stepId: found.step.id };
            this.changed({ structural: true });
            this.notify(`Intervention « ${found.intervention.name || 'sans nom'} » supprimée.`, true);
        } else if (selection.kind === 'step') {
            const step = TikaModel.findStep(this.system, selection.stepId);
            if (!step) return;
            TikaModel.removeStep(this.system, step.id);
            this.selection = { kind: 'root' };
            this.changed({ structural: true });
            this.notify(`Étape « ${step.name || 'sans nom'} » supprimée.`, true);
        }
    }

    /** Escape: go up one level */
    selectParent() {
        if (this.selection.kind === 'intervention')
            this.select({ kind: 'step', stepId: this.selection.stepId });
        else if (this.selection.kind === 'step')
            this.select({ kind: 'root' });
    }

    /* ------------------------------------------------------------------ */
    /* Undo / redo                                                          */
    /* ------------------------------------------------------------------ */

    commit() {
        clearTimeout(this.commitTimer);
        this.commitTimer = null;

        const snapshot = TikaModel.serialize(this.system);
        if (snapshot === this.history[this.historyIndex])
            return;

        this.history = this.history.slice(0, this.historyIndex + 1);
        this.history.push(snapshot);
        if (this.history.length > 200)
            this.history.shift();
        this.historyIndex = this.history.length - 1;

        this.editorLoader?.markDirty?.();
        this.refreshUndoButtons();
    }

    scheduleCommit() {
        clearTimeout(this.commitTimer);
        this.commitTimer = setTimeout(() => this.commit(), 800);
    }

    /** Apply what is waiting for the end of a key stroke sequence */
    flushPending() {
        if (this.commitTimer)
            this.commit();
        if (this.renderTimer)
            this.renderChart();
    }

    undo() {
        this.flushPending();
        if (this.historyIndex <= 0) return;
        this.historyIndex--;
        this.restoreHistory();
    }

    redo() {
        this.flushPending();
        if (this.historyIndex >= this.history.length - 1) return;
        this.historyIndex++;
        this.restoreHistory();
    }

    restoreHistory() {
        this.system = TikaModel.deserialize(this.history[this.historyIndex]);

        // Keep the selection when the item still exists
        const s = this.selection;
        if (s.kind === 'intervention' && !TikaModel.findIntervention(this.system, s.interventionId))
            this.selection = TikaModel.findStep(this.system, s.stepId) ? { kind: 'step', stepId: s.stepId } : { kind: 'root' };
        else if (s.kind === 'step' && !TikaModel.findStep(this.system, s.stepId))
            this.selection = { kind: 'root' };

        this.editorLoader?.markDirty?.();
        this.refreshAll();
    }

    refreshUndoButtons() {
        this.dom.undo.disabled = this.historyIndex <= 0;
        this.dom.redo.disabled = this.historyIndex >= this.history.length - 1;
    }

    /* ------------------------------------------------------------------ */
    /* Top bar, keyboard, notices, preview                                  */
    /* ------------------------------------------------------------------ */

    setupTopBar() {
        this.dom.title.addEventListener('input', () => {
            this.system.title = this.dom.title.value;
            this.system.defaultTitle = false;
            this.changed({ typing: true });
        });
        this.dom.title.addEventListener('change', () => {
            if (this.dom.title.value.trim() === '') {
                this.dom.title.value = this.system.title = TikaModel.DEFAULT_TITLE;
                this.changed();
            }
        });
        this.dom.title.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this.dom.title.blur();
        });

        this.dom.undo.addEventListener('click', () => this.undo());
        this.dom.redo.addEventListener('click', () => this.redo());
        document.getElementById('tk-preview-button').addEventListener('click', () => this.openPreview());

        document.querySelectorAll('[data-empty-action]').forEach((button) => {
            button.addEventListener('click', () => {
                const action = button.dataset.emptyAction;
                if (action === 'add-step') this.addStep();
                else if (action === 'example') this.editorLoader?.importFromTestJson();
                else if (action === 'import') this.editorLoader?.importFromJsonFile();
            });
        });
    }

    setupKeyboard() {
        document.addEventListener('keydown', (e) => {
            if (document.querySelector('.modal.show'))
                return;

            const t = e.target;
            const typing = t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
            const mod = e.ctrlKey || e.metaKey;

            if (mod && !typing && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                e.shiftKey ? this.redo() : this.undo();
            } else if (mod && !typing && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                this.redo();
            } else if (e.key === 'Escape') {
                if (typing) t.blur();
                this.selectParent();
            } else if (!typing && (e.key === 'Delete' || e.key === 'Backspace')) {
                if (this.selection.kind !== 'root') {
                    e.preventDefault();
                    this.deleteSelection();
                }
            }
        });
    }

    /** Short message under the chart, with an undo link for destructive actions */
    notify(message, undoable = false) {
        const notice = this.dom.notice;
        notice.innerHTML = '';
        notice.append(document.createTextNode(message));
        if (undoable) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn btn-link btn-sm';
            button.textContent = 'Annuler';
            button.addEventListener('click', () => {
                this.undo();
                notice.hidden = true;
            });
            notice.append(button);
        }
        notice.hidden = false;
        clearTimeout(this.noticeTimer);
        this.noticeTimer = setTimeout(() => { notice.hidden = true; }, 6000);
    }

    /** The final rendering (frise or donut, with transcript) in a modal */
    openPreview() {
        this.flushPending();
        const modalElement = document.getElementById('tk-preview-modal');
        const target = document.getElementById('tk-preview');
        const modal = bootstrap.Modal.getOrCreateInstance(modalElement);

        modalElement.addEventListener('shown.bs.modal', () => {
            target.innerHTML = '';
            this.previewRenderer = new RotationRenderer(target, TikaModel.deserialize(TikaModel.serialize(this.system)));
            this.previewRenderer.render();
        }, { once: true });

        modalElement.addEventListener('hidden.bs.modal', () => {
            this.previewRenderer?.dispose();
            this.previewRenderer = null;
            target.innerHTML = '';
        }, { once: true });

        modal.show();
    }

    /* ------------------------------------------------------------------ */
    /* itk-info API                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * Fill in the color and the dates of a new step from its crop name, as long
     * as the user didn't set them by hand.
     */
    lookupCropInfo(step) {
        clearTimeout(this.cropInfoTimer);

        if (!step.useDefaultColor && !step.useDefaultStartDate && !step.useDefaultEndDate) {
            this.inspector.setApiComment('');
            return;
        }

        this.cropInfoTimer = setTimeout(async () => {
            const name = step.name.trim();
            if (name.length < 3) return;

            this.inspector.setApiComment('<i class="fa fa-spinner fa-spin"></i> Recherche des informations sur la culture…');

            try {
                const response = await fetch("https://itk-info.tripleperformance.fr/api/culture", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ culture: name, region: this.system.address?.region || "France" })
                });
                if (!response.ok) throw new Error("HTTP " + response.status);
                const data = await response.json();

                // The user kept typing or left the step meanwhile
                if (step.name.trim() !== name || !TikaModel.findStep(this.system, step.id)) return;

                this.applyCropInfo(step, data);

                if (this.selection.stepId === step.id && this.selection.kind === 'step') {
                    this.inspector.syncStepFields(step);
                    this.inspector.setApiComment(data.source_explanation ? '<i class="fa fa-magic"></i> ' + TikaInspector.esc(data.source_explanation) : '');
                }
                this.changed();
            } catch (err) {
                console.error("itk-info culture:", err);
                this.inspector.setApiComment('');
            }
        }, 1000);
    }

    applyCropInfo(step, data) {
        if (data.color_hex && step.useDefaultColor)
            step.color = data.color_hex;

        // data.average_sowing_date and data.end_of_season are 'MM-DD'
        let start = step.startDate;
        if (data.average_sowing_date && step.useDefaultStartDate) {
            const reference = TikaModel.rotationEnd(this.system, step.id);
            start = new Date(`${reference.getUTCFullYear()}-${data.average_sowing_date}T00:00:00.000Z`);
            if (!isNaN(start)) {
                if (start < reference)
                    start = TikaModel.addYears(start, 1);
                const duration = step.endDate - step.startDate;
                step.startDate = start;
                step.endDate = new Date(start.valueOf() + duration);
            } else {
                start = step.startDate;
            }
        }

        if (data.end_of_season && step.useDefaultEndDate) {
            let end = new Date(`${start.getUTCFullYear()}-${data.end_of_season}T00:00:00.000Z`);
            if (!isNaN(end)) {
                if (end <= start)
                    end = TikaModel.addYears(end, 1);
                step.endDate = end;
            }
        }

        TikaModel.sortSteps(this.system);
    }

    /** Geocode the plot address and get its climate normals */
    async searchLocation(address) {
        const response = await fetch("https://itk-info.tripleperformance.fr/api/location", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ address })
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const data = await response.json();

        const hasGps = data.latitude && data.longitude;
        this.system.address = {
            raw: data.raw ?? address,
            town: data.city ?? "",
            region: data.region ?? "",
            country: data.country ?? "",
            department: data.department ?? "",
            gpsLocation: hasGps ? { lat: parseFloat(data.latitude), lng: parseFloat(data.longitude) } : null
        };

        if (data.monthly_temperatures && data.monthly_rainfall) {
            this.system.options.climate_data = {
                temperatures: data.monthly_temperatures,
                precipitations: data.monthly_rainfall
            };
            this.system.options.show_climate_diagram = true;
        }

        this.changed();
        return data;
    }
}

window.TikaEditor = TikaEditor;
