/**
 * TikaInspector - the side panel of the editor.
 *
 * It shows, depending on the editor's selection:
 * - nothing selected: the whole itinerary (list of steps, display settings,
 *   plot location and climate, embed code);
 * - a step: its form, its actions and its interventions;
 * - an intervention: its form and its actions.
 *
 * The panel is rebuilt when the selection or the structure changes; while the
 * user types, only the data and the chart are updated, so the focus is kept.
 */
class TikaInspector {
    constructor(editor, element) {
        this.editor = editor;
        this.el = element;
        this.embedSnippet = null;
        this.openSections = new Set(['steps', 'display']);

        this.el.addEventListener('click', (e) => this.onClick(e));
        this.el.addEventListener('input', (e) => this.onField(e, 'input'));
        this.el.addEventListener('change', (e) => this.onField(e, 'change'));
        this.el.addEventListener('toggle', (e) => {
            const section = e.target.dataset?.section;
            if (!section) return;
            if (e.target.open) this.openSections.add(section);
            else this.openSections.delete(section);
        }, true);
    }

    get system() {
        return this.editor.system;
    }

    static esc(value) {
        return String(value ?? "").replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    laneTitle(type) {
        const options = this.system.options;
        if (type === 'intervention_top') return options.title_top_interventions || "Interventions du haut";
        if (type === 'intervention_bottom') return options.title_bottom_interventions || "Interventions du bas";
        return options.title_steps || "Étapes";
    }

    /* ------------------------------------------------------------------ */
    /* Rendering                                                           */
    /* ------------------------------------------------------------------ */

    render() {
        const selection = this.editor.selection;
        let html;

        if (selection.kind === 'intervention') {
            const found = TikaModel.findIntervention(this.system, selection.interventionId);
            html = found ? this.interventionPanel(found.step, found.intervention) : this.rootPanel();
        } else if (selection.kind === 'step') {
            const step = TikaModel.findStep(this.system, selection.stepId);
            html = step ? this.stepPanel(step) : this.rootPanel();
        } else {
            html = this.rootPanel();
        }

        this.el.innerHTML = html;
        this.el.scrollTop = 0;
        this.refreshLocationLink();
    }

    rootPanel() {
        const esc = TikaInspector.esc;
        const system = this.system;
        const options = system.options;
        const address = system.address ?? {};
        const open = (name) => this.openSections.has(name) ? 'open' : '';

        const steps = system.steps.map((step) => `
            <li>
                <button type="button" class="tk-list-item" data-action="select-step" data-id="${esc(step.id)}">
                    <span class="tk-swatch" style="background:${esc(step.color)}"></span>
                    <span class="tk-item-main">
                        <span class="tk-item-title">${esc(step.name) || '<em>Sans nom</em>'}${step.secondary_crop ? ' <span class="badge text-bg-light">secondaire</span>' : ''}</span>
                        <small>${TikaModel.formatDate(step.startDate)} → ${TikaModel.formatDate(step.endDate)}</small>
                    </span>
                    <span class="tk-item-meta" title="Interventions">${step.interventions.length} <i class="fa fa-map-pin"></i></span>
                </button>
            </li>`).join('');

        const climate = options.climate_data;
        const climateText = climate?.temperatures && climate?.precipitations
            ? climate.temperatures.join(' ') + '\n' + climate.precipitations.join(' ')
            : '';
        const lat = address.gpsLocation?.lat ?? '';
        const lng = address.gpsLocation?.lng ?? '';
        const addressDetails = [address.town, address.department, address.region, address.country].filter(Boolean).join(' · ');

        return `
        <div class="tk-panel">
            <div class="tk-panel-head">
                <h2>Itinéraire</h2>
            </div>
            <p class="tk-help">Cliquez sur un élément du graphique pour le modifier, ou dans une zone vide pour en créer un à cette date.</p>

            <details class="tk-section" data-section="steps" ${open('steps')}>
                <summary>Étapes de la rotation <span class="badge rounded-pill text-bg-secondary">${system.steps.length}</span></summary>
                ${system.steps.length ? `<ul class="tk-list">${steps}</ul>` : '<p class="tk-empty-note">Aucune étape pour l\'instant.</p>'}
                <button type="button" class="btn btn-sm btn-success w-100" data-action="add-step"><i class="fa fa-plus"></i> Ajouter une étape</button>
            </details>

            <details class="tk-section" data-section="display" ${open('display')}>
                <summary>Affichage</summary>
                <label class="form-label" for="tk-view">Affichage par défaut</label>
                <select class="form-select form-select-sm mb-2" id="tk-view" data-field="options.view">
                    <option value="horizontal" ${options.view === 'horizontal' ? 'selected' : ''}>En frise</option>
                    <option value="donut" ${options.view !== 'horizontal' ? 'selected' : ''}>En donut (rotation)</option>
                </select>
                <div class="form-check form-switch mb-3">
                    <input class="form-check-input" type="checkbox" role="switch" id="tk-transcript" data-field="options.show_transcript" ${options.show_transcript ? 'checked' : ''}>
                    <label class="form-check-label" for="tk-transcript">Afficher la transcription textuelle</label>
                </div>
                <label class="form-label" for="tk-title-top">Titre des interventions du haut</label>
                <input type="text" class="form-control form-control-sm mb-2" id="tk-title-top" data-field="options.title_top_interventions" value="${esc(options.title_top_interventions)}">
                <label class="form-label" for="tk-title-steps">Titre des étapes</label>
                <input type="text" class="form-control form-control-sm mb-2" id="tk-title-steps" data-field="options.title_steps" value="${esc(options.title_steps)}">
                <label class="form-label" for="tk-title-bottom">Titre des interventions du bas</label>
                <input type="text" class="form-control form-control-sm mb-3" id="tk-title-bottom" data-field="options.title_bottom_interventions" value="${esc(options.title_bottom_interventions)}">
                <button type="button" class="btn btn-sm btn-outline-secondary w-100" data-action="preview"><i class="fa fa-eye"></i> Aperçu du rendu final</button>
            </details>

            <details class="tk-section" data-section="location" ${open('location')}>
                <summary>Parcelle et climat</summary>
                <label class="form-label" for="tk-address">Adresse</label>
                <div class="input-group input-group-sm">
                    <input type="text" class="form-control" id="tk-address" data-field="address.raw" placeholder="Commune, adresse…" value="${esc(address.raw)}">
                    <button class="btn btn-outline-success" type="button" data-action="search-location"><i class="fa fa-search"></i> Rechercher</button>
                </div>
                <div class="form-text" id="tk-location-status"></div>
                <div class="form-text mb-2" id="tk-address-details">${esc(addressDetails)}</div>
                <div class="row g-2 mb-1">
                    <div class="col">
                        <label class="form-label" for="tk-lat">Latitude</label>
                        <input type="text" class="form-control form-control-sm" id="tk-lat" data-field="address.lat" placeholder="48.8566" value="${esc(lat)}">
                    </div>
                    <div class="col">
                        <label class="form-label" for="tk-lng">Longitude</label>
                        <input type="text" class="form-control form-control-sm" id="tk-lng" data-field="address.lng" placeholder="2.3522" value="${esc(lng)}">
                    </div>
                </div>
                <a id="tk-maps-link" class="small" href="#" target="_blank" rel="noopener" style="display:none"><i class="fa fa-map-marker"></i> Voir sur Google Maps</a>
                <div class="form-check form-switch mt-3 mb-2">
                    <input class="form-check-input" type="checkbox" role="switch" id="tk-climate" data-field="options.show_climate_diagram" ${options.show_climate_diagram ? 'checked' : ''}>
                    <label class="form-check-label" for="tk-climate">Diagramme ombrothermique</label>
                </div>
                <label class="form-label" for="tk-climate-data">Normales mensuelles, de janvier à décembre</label>
                <textarea class="form-control form-control-sm tk-mono" id="tk-climate-data" rows="3" data-field="options.climate_data"
                    placeholder="7.5 7.3 8.9 10.8 13.4 16.4 17.8 18.0 16.7 14.5 11.0 8.3&#10;82 60 54 50 52 32 38 33 56 77 78 85">${esc(climateText)}</textarea>
                <div class="form-text" id="tk-climate-status">Ligne 1 : températures (°C), ligne 2 : précipitations (mm). Remplies automatiquement par la recherche d'adresse.</div>
            </details>

            ${this.embedSnippet ? `
            <details class="tk-section" data-section="embed" ${open('embed')}>
                <summary>Intégration</summary>
                <label class="form-label" for="tk-snippet">Code à insérer dans la page</label>
                <textarea readonly class="form-control form-control-sm tk-mono" id="tk-snippet" rows="5" onfocus="this.select()">${esc(this.embedSnippet)}</textarea>
            </details>` : ''}
        </div>`;
    }

    stepPanel(step) {
        const esc = TikaInspector.esc;
        const lanes = ['intervention_top', 'intervention_bottom'].map((type) => `
            <div class="tk-lane">
                <div class="tk-lane-head">
                    <span>${esc(this.laneTitle(type))}</span>
                    <button type="button" class="btn btn-sm btn-link" data-action="add-intervention" data-type="${type}" title="Ajouter une intervention"><i class="fa fa-plus"></i> Ajouter</button>
                </div>
                <ul class="tk-list" data-bind="interventions-${type}">${this.interventionItems(step, type)}</ul>
            </div>`).join('');

        return `
        <div class="tk-panel">
            <nav class="tk-crumbs">
                <a href="#" data-action="select-root"><i class="fa fa-angle-left"></i> Itinéraire</a>
            </nav>
            <div class="tk-panel-head">
                <span class="tk-swatch tk-swatch-lg" data-bind="step-swatch" style="background:${esc(step.color)}"></span>
                <h2 data-bind="step-name">${esc(step.name) || 'Sans nom'}</h2>
                <span class="tk-kind">Étape</span>
            </div>

            <label class="form-label" for="tk-step-name">Culture / nom de l'étape</label>
            <input type="text" class="form-control mb-1" id="tk-step-name" data-field="step.name" value="${esc(step.name)}" autocomplete="off">
            <div class="tk-api-comment" id="tk-api-comment"></div>

            <div class="row g-2 mb-2">
                <div class="col">
                    <label class="form-label" for="tk-step-start">Début</label>
                    <input type="date" class="form-control form-control-sm" id="tk-step-start" data-field="step.startDate" value="${TikaModel.toInputDate(step.startDate)}">
                </div>
                <div class="col">
                    <label class="form-label" for="tk-step-end">Fin</label>
                    <input type="date" class="form-control form-control-sm" id="tk-step-end" data-field="step.endDate" value="${TikaModel.toInputDate(step.endDate)}">
                </div>
                <div class="col-auto">
                    <label class="form-label" for="tk-step-color">Couleur</label>
                    <input type="color" class="form-control form-control-sm form-control-color" id="tk-step-color" data-field="step.color" value="${esc(step.color)}">
                </div>
            </div>
            <div class="tk-duration mb-2" data-bind="step-duration">Durée : ${TikaModel.durationLabel(step)}</div>

            <div class="form-check form-switch mb-2">
                <input class="form-check-input" type="checkbox" role="switch" id="tk-step-secondary" data-field="step.secondary_crop" ${step.secondary_crop ? 'checked' : ''}>
                <label class="form-check-label" for="tk-step-secondary">Culture secondaire (couvert, culture associée…)</label>
            </div>

            <label class="form-label" for="tk-step-description">Description</label>
            <textarea class="form-control form-control-sm mb-3" id="tk-step-description" rows="5" data-field="step.description"
                placeholder="Variété, densité, rendement…">${esc(step.description)}</textarea>

            <div class="tk-actions">
                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="shift-step" data-years="-1" title="Reculer d'un an"><i class="fa fa-angle-double-left"></i> 1 an</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="shift-step" data-years="1" title="Avancer d'un an">1 an <i class="fa fa-angle-double-right"></i></button>
                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="duplicate-step" title="Copier l'étape et ses interventions à la fin de la rotation"><i class="fa fa-copy"></i> Dupliquer</button>
                <button type="button" class="btn btn-sm btn-outline-danger" data-action="delete-step" title="Supprimer l'étape (Suppr)"><i class="fa fa-trash"></i></button>
            </div>

            <section class="tk-section tk-interventions">
                <h3>Interventions</h3>
                ${lanes}
            </section>
        </div>`;
    }

    interventionItems(step, type) {
        const esc = TikaInspector.esc;
        const items = step.interventions.filter((itv) => itv.type === type);
        if (!items.length)
            return '<li class="tk-empty-note">Aucune intervention</li>';

        return items.map((itv) => `
            <li>
                <button type="button" class="tk-list-item" data-action="select-intervention" data-id="${esc(itv.id)}">
                    <span class="tk-item-date">${TikaModel.formatDate(TikaModel.interventionDate(step, itv), false)}</span>
                    <span class="tk-item-main"><span class="tk-item-title">${esc(itv.name) || '<em>Sans nom</em>'}${itv.important ? ' ⚠️' : ''}</span></span>
                    <span class="tk-item-meta">${TikaModel.formatRelativeDay(itv.day)}</span>
                </button>
            </li>`).join('');
    }

    interventionPanel(step, itv) {
        const esc = TikaInspector.esc;
        const stepOptions = this.system.steps.map((s) =>
            `<option value="${esc(s.id)}" ${s.id === step.id ? 'selected' : ''}>${esc(s.name) || 'Sans nom'} (${TikaModel.formatDate(s.startDate)})</option>`).join('');
        const typeRadio = (type) => `
            <input type="radio" class="btn-check" name="tk-itv-type" id="tk-itv-${type}" value="${type}" data-field="intervention.type" ${itv.type === type ? 'checked' : ''}>
            <label class="btn btn-sm btn-outline-success" for="tk-itv-${type}">${esc(this.laneTitle(type))}</label>`;

        return `
        <div class="tk-panel">
            <nav class="tk-crumbs">
                <a href="#" data-action="select-root"><i class="fa fa-angle-left"></i> Itinéraire</a>
                <span class="tk-crumb-sep">›</span>
                <a href="#" data-action="select-step" data-id="${esc(step.id)}"><span class="tk-swatch" style="background:${esc(step.color)}"></span> ${esc(step.name) || 'Sans nom'}</a>
            </nav>
            <div class="tk-panel-head">
                <h2 data-bind="intervention-name">${esc(itv.name) || 'Sans nom'}</h2>
                <span class="tk-kind">Intervention</span>
            </div>

            <label class="form-label" for="tk-itv-name">Nom</label>
            <input type="text" class="form-control mb-2" id="tk-itv-name" data-field="intervention.name" value="${esc(itv.name)}" autocomplete="off">

            <div class="row g-2 mb-2">
                <div class="col">
                    <label class="form-label" for="tk-itv-date">Date</label>
                    <input type="date" class="form-control form-control-sm" id="tk-itv-date" data-field="intervention.date" value="${TikaModel.toInputDate(TikaModel.interventionDate(step, itv))}">
                </div>
                <div class="col-4">
                    <label class="form-label" for="tk-itv-day" title="Nombre de jours depuis le début de l'étape">Jour relatif</label>
                    <div class="input-group input-group-sm">
                        <span class="input-group-text">J</span>
                        <input type="number" class="form-control" id="tk-itv-day" data-field="intervention.day" value="${Number(itv.day) || 0}">
                    </div>
                </div>
            </div>

            <label class="form-label d-block">Position sur la frise</label>
            <div class="btn-group btn-group-sm w-100 mb-2" role="group">
                ${typeRadio('intervention_top')}
                ${typeRadio('intervention_bottom')}
            </div>

            <label class="form-label" for="tk-itv-step">Étape</label>
            <select class="form-select form-select-sm mb-2" id="tk-itv-step" data-field="intervention.step">${stepOptions}</select>

            <div class="form-check mb-2">
                <input class="form-check-input" type="checkbox" id="tk-itv-important" data-field="intervention.important" ${itv.important ? 'checked' : ''}>
                <label class="form-check-label" for="tk-itv-important">Intervention importante (⚠️)</label>
            </div>

            <label class="form-label" for="tk-itv-description">Description</label>
            <textarea class="form-control form-control-sm mb-3" id="tk-itv-description" rows="5" data-field="intervention.description"
                placeholder="Outil, produit, dose, conditions…">${esc(itv.description)}</textarea>

            <div class="tk-actions">
                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="duplicate-intervention" title="Copier l'intervention 15 jours plus tard"><i class="fa fa-copy"></i> Dupliquer</button>
                <button type="button" class="btn btn-sm btn-outline-danger" data-action="delete-intervention" title="Supprimer l'intervention (Suppr)"><i class="fa fa-trash"></i> Supprimer</button>
                <button type="button" class="btn btn-sm btn-success ms-auto" data-action="select-step" data-id="${esc(step.id)}" title="Revenir à l'étape (Échap)"><i class="fa fa-check"></i> Fermer</button>
            </div>
        </div>`;
    }

    /* ------------------------------------------------------------------ */
    /* Partial refreshes (keep the focus while typing)                     */
    /* ------------------------------------------------------------------ */

    bind(name) {
        return this.el.querySelector(`[data-bind="${name}"]`);
    }

    setInput(id, value) {
        const input = this.el.querySelector('#' + id);
        if (input && document.activeElement !== input)
            input.value = value;
    }

    /** Refresh what is computed from the step (after a change of its dates, name…) */
    refreshStepDerived(step) {
        const name = this.bind('step-name');
        if (name) name.textContent = step.name || 'Sans nom';
        const swatch = this.bind('step-swatch');
        if (swatch) swatch.style.background = step.color;
        const duration = this.bind('step-duration');
        if (duration) duration.textContent = 'Durée : ' + TikaModel.durationLabel(step);
        ['intervention_top', 'intervention_bottom'].forEach((type) => {
            const list = this.bind('interventions-' + type);
            if (list) list.innerHTML = this.interventionItems(step, type);
        });
    }

    /** The crop info API filled in some fields of the selected step */
    syncStepFields(step) {
        this.setInput('tk-step-start', TikaModel.toInputDate(step.startDate));
        this.setInput('tk-step-end', TikaModel.toInputDate(step.endDate));
        this.setInput('tk-step-color', step.color);
        this.refreshStepDerived(step);
    }

    setApiComment(html) {
        const comment = this.el.querySelector('#tk-api-comment');
        if (comment) comment.innerHTML = html;
    }

    refreshLocationLink() {
        const link = this.el.querySelector('#tk-maps-link');
        if (!link) return;
        const gps = this.system.address?.gpsLocation;
        if (gps) {
            link.href = `https://www.google.com/maps?q=${gps.lat},${gps.lng}`;
            link.style.display = '';
        } else {
            link.style.display = 'none';
        }
    }

    focus(selector, select = false) {
        const input = this.el.querySelector(selector);
        if (!input) return;
        const details = input.closest('details');
        if (details) details.open = true;
        input.focus();
        if (select && input.select) input.select();
        input.scrollIntoView({ block: 'nearest' });
    }

    setEmbedSnippet(snippet) {
        this.embedSnippet = snippet;
        if (this.editor.selection.kind === 'root')
            this.render();
    }

    /* ------------------------------------------------------------------ */
    /* Events                                                              */
    /* ------------------------------------------------------------------ */

    onClick(e) {
        const target = e.target.closest('[data-action]');
        if (!target || !this.el.contains(target)) return;
        e.preventDefault();

        const editor = this.editor;
        const selection = editor.selection;
        const id = target.dataset.id;

        switch (target.dataset.action) {
            case 'select-root': editor.select({ kind: 'root' }); break;
            case 'select-step': editor.select({ kind: 'step', stepId: id }); break;
            case 'select-intervention': editor.select({ kind: 'intervention', stepId: selection.stepId, interventionId: id }); break;
            case 'add-step': editor.addStep(); break;
            case 'add-intervention': editor.addIntervention(selection.stepId, target.dataset.type); break;
            case 'shift-step': editor.shiftStep(selection.stepId, Number(target.dataset.years)); break;
            case 'duplicate-step': editor.duplicateStep(selection.stepId); break;
            case 'delete-step': editor.deleteSelection(); break;
            case 'duplicate-intervention': editor.duplicateIntervention(selection.interventionId); break;
            case 'delete-intervention': editor.deleteSelection(); break;
            case 'search-location': this.searchLocation(target); break;
            case 'preview': editor.openPreview(); break;
        }
    }

    onField(e, eventType) {
        const input = e.target;
        const field = input.dataset?.field;
        if (!field) return;

        const [scope, name] = field.split('.');
        if (scope === 'step') this.onStepField(name, input, eventType);
        else if (scope === 'intervention') this.onInterventionField(name, input, eventType);
        else this.onRootField(scope, name, input, eventType);
    }

    onStepField(name, input, eventType) {
        const editor = this.editor;
        const step = TikaModel.findStep(this.system, editor.selection.stepId);
        if (!step) return;

        switch (name) {
            case 'name':
            case 'description':
                if (eventType !== 'input') return;
                step[name] = input.value;
                if (name === 'name') {
                    this.refreshStepDerived(step);
                    editor.lookupCropInfo(step);
                }
                editor.changed({ typing: true });
                return;

            case 'color':
                step.color = input.value;
                step.useDefaultColor = false;
                this.refreshStepDerived(step);
                editor.changed({ typing: eventType === 'input' });
                return;

            case 'secondary_crop':
                if (eventType !== 'change') return;
                step.secondary_crop = input.checked;
                editor.changed();
                return;

            case 'startDate':
            case 'endDate': {
                if (eventType !== 'change') return;
                const date = TikaModel.fromInputDate(input.value);
                const other = name === 'startDate' ? step.endDate : step.startDate;
                const valid = date && (name === 'startDate' ? true : date > step.startDate);
                input.classList.toggle('is-invalid', !valid);
                if (!valid) return;

                step[name] = date;
                if (name === 'startDate') {
                    step.useDefaultStartDate = false;
                    // Keep the end after the start
                    if (other <= date) {
                        step.endDate = TikaModel.addMonths(date, 1);
                        this.setInput('tk-step-end', TikaModel.toInputDate(step.endDate));
                    }
                } else {
                    step.useDefaultEndDate = false;
                }
                TikaModel.sortSteps(this.system);
                this.refreshStepDerived(step);
                editor.changed();
                return;
            }
        }
    }

    onInterventionField(name, input, eventType) {
        const editor = this.editor;
        const found = TikaModel.findIntervention(this.system, editor.selection.interventionId);
        if (!found) return;
        const { step, intervention } = found;

        switch (name) {
            case 'name':
            case 'description':
                if (eventType !== 'input') return;
                intervention[name] = input.value;
                if (name === 'name') {
                    const title = this.bind('intervention-name');
                    if (title) title.textContent = input.value || 'Sans nom';
                }
                editor.changed({ typing: true });
                return;

            case 'date': {
                if (eventType !== 'change') return;
                const date = TikaModel.fromInputDate(input.value);
                input.classList.toggle('is-invalid', !date);
                if (!date) return;
                intervention.day = TikaModel.dayFromDate(step, date);
                this.setInput('tk-itv-day', intervention.day);
                TikaModel.sortInterventions(step);
                editor.changed();
                return;
            }

            case 'day': {
                const day = parseInt(input.value, 10);
                if (isNaN(day)) return;
                intervention.day = day;
                this.setInput('tk-itv-date', TikaModel.toInputDate(TikaModel.interventionDate(step, intervention)));
                TikaModel.sortInterventions(step);
                editor.changed({ typing: eventType === 'input' });
                return;
            }

            case 'type':
                if (eventType !== 'change' || !input.checked) return;
                intervention.type = input.value;
                editor.changed();
                return;

            case 'important':
                if (eventType !== 'change') return;
                if (input.checked) intervention.important = true;
                else delete intervention.important;
                editor.changed();
                return;

            case 'step':
                if (eventType !== 'change') return;
                editor.moveIntervention(intervention.id, input.value);
                return;
        }
    }

    onRootField(scope, name, input, eventType) {
        const editor = this.editor;
        const system = this.system;

        if (scope === 'options') {
            switch (name) {
                case 'title_top_interventions':
                case 'title_bottom_interventions':
                case 'title_steps':
                    if (eventType !== 'input') return;
                    system.options[name] = input.value;
                    editor.changed({ typing: true });
                    return;

                case 'view':
                    system.options.view = input.value;
                    editor.changed();
                    return;

                case 'show_transcript':
                case 'show_climate_diagram':
                    if (eventType !== 'change') return;
                    system.options[name] = input.checked;
                    editor.changed();
                    return;

                case 'climate_data':
                    if (eventType !== 'change') return;
                    this.applyClimateText(input.value);
                    return;
            }
        }

        if (scope === 'address') {
            system.address = system.address ?? {};
            if (name === 'raw') {
                if (eventType !== 'input') return;
                system.address.raw = input.value;
                editor.changed({ typing: true });
                return;
            }

            if ((name === 'lat' || name === 'lng') && eventType === 'change') {
                const lat = parseFloat(this.el.querySelector('#tk-lat').value);
                const lng = parseFloat(this.el.querySelector('#tk-lng').value);
                system.address.gpsLocation = (!isNaN(lat) && !isNaN(lng)) ? { lat, lng } : null;
                this.refreshLocationLink();
                editor.changed();
            }
        }
    }

    applyClimateText(text) {
        const status = this.el.querySelector('#tk-climate-status');
        const lines = text.trim().split('\n').filter((l) => l.trim() !== '');
        const parse = (line) => (line ?? '').trim().split(/[\s;]+/).map((v) => parseFloat(v.replace(',', '.'))).filter((v) => !isNaN(v));

        if (lines.length === 0) {
            delete this.system.options.climate_data;
            if (status) status.innerHTML = 'Aucune donnée climatique.';
            this.editor.changed();
            return;
        }

        const temperatures = parse(lines[0]);
        const precipitations = parse(lines[1]);

        if (temperatures.length !== 12 || precipitations.length !== 12) {
            if (status) status.innerHTML = `<span class="text-danger">Il faut 12 températures et 12 précipitations (lu : ${temperatures.length} et ${precipitations.length}).</span>`;
            return;
        }

        this.system.options.climate_data = { temperatures, precipitations };
        if (status) status.innerHTML = '<span class="text-success">✓ Données climatiques enregistrées.</span>';
        this.editor.changed();
    }

    async searchLocation(button) {
        const status = this.el.querySelector('#tk-location-status');
        const address = this.el.querySelector('#tk-address').value.trim();

        if (!address) {
            status.innerHTML = '<span class="text-warning">Veuillez saisir une adresse.</span>';
            return;
        }

        button.disabled = true;
        status.innerHTML = '<i class="fa fa-spinner fa-spin"></i> Recherche en cours…';

        try {
            const data = await this.editor.searchLocation(address);

            // The panel may have been rebuilt meanwhile
            if (!this.el.contains(button)) return;

            const gps = this.system.address.gpsLocation;
            this.setInput('tk-lat', gps?.lat ?? '');
            this.setInput('tk-lng', gps?.lng ?? '');
            this.refreshLocationLink();
            const a = this.system.address;
            this.el.querySelector('#tk-address-details').textContent = [a.town, a.department, a.region, a.country].filter(Boolean).join(' · ');

            const climate = this.system.options.climate_data;
            if (climate) {
                this.setInput('tk-climate-data', climate.temperatures.join(' ') + '\n' + climate.precipitations.join(' '));
                const check = this.el.querySelector('#tk-climate');
                if (check) check.checked = !!this.system.options.show_climate_diagram;
            }

            status.innerHTML = '<span class="text-success">✓ Coordonnées trouvées' + (data.source_explanation ? ' — ' + TikaInspector.esc(data.source_explanation) : '') + '</span>';
        } catch (err) {
            console.error("Location search error:", err);
            if (this.el.contains(status))
                status.innerHTML = '<span class="text-danger">Erreur lors de la recherche.</span>';
        } finally {
            button.disabled = false;
        }
    }
}

window.TikaInspector = TikaInspector;
