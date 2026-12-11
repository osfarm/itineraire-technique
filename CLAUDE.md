# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

TIKA (`@osfarm/itineraire-technique`) is a vanilla-JS library + demo site that visualizes agricultural
"itinéraires techniques" (technical itineraries): the sequence of interventions (tillage, sowing,
spraying, harvest, etc.) applied to a plot across one or more crops/steps. It renders as an interactive
Apache ECharts timeline ("frise") or a circular rotation diagram, and ships with a standalone editor for
building the underlying JSON by hand.

No framework, no bundler, no transpilation: everything is plain JS files loaded via `<script>` tags and
plain SCSS compiled to CSS. There is no automated test suite and no linter configured.

## Commands

```bash
npm install          # installs the one devDependency (sass)
npm run dev:scss      # compile both SCSS files once, uncompressed (use while developing styles)
npm run watch:scss    # same as above but watches for changes (this is what `npm start` runs)
npm run build:scss    # compressed production build of both stylesheets (this is what `npm run build` runs)
```

There is no test runner. "Testing" means manually loading one of the JSON files under `test/` (e.g.
`test/test.json`, `test/test.after.json`, `test/itk-templates/export-itk-1.json`) into the editor or
visualizer in a browser and checking the rendered output. Use the `/run` skill to actually launch and
click through `editor.html` / `visualisateur.html` when validating changes — type-checking doesn't apply
here since this is untyped JS, so the only way to confirm a rendering/editor change works is to open it.

**Publishing is automatic**: `.github/workflows/publish.yml` runs `npm publish` on every push to `main`.
Bump the `version` in `package.json` as part of any PR that should ship a new npm release; pushing to
`main` without bumping it will make the publish step fail (npm rejects re-publishing the same version).

## Entry points

- `editor.html` — the itinerary builder UI: the frise is the editing surface (click to edit, click an
  empty area to create), with a side panel for the selected item, undo/redo, import/export.
- `visualisateur.html` — minimal demo that just renders a JSON file with `RotationRenderer`.
- `index.html` — richer demo/landing page combining rendering with extra chrome.
- `rendu_statique_1.html`, `visualisateur_avant-apres.html` — additional static demo variants.

Local script include order matters and mirrors the dependency graph below (see `editor.html`):
`chart-render.js` → `editor-model.js` → `editor-inspector.js` → `editor-loader-default.js` →
`editor-loader-wiki.js` → `editor-loader-itinera.js` → `editor-app.js`.
External deps (Echarts, Bootstrap, and jQuery for the Wiki/Itinera loaders only) are pulled from CDN in the
HTML `<head>`, not from `node_modules` — this repo's own `js`/`css` files are the npm package payload
consumed by *other* projects (see the "Utilisation dans un autre contexte" section of `README.md` for the
npm consumer-side integration snippet).

## Architecture

### Rendering (`js/chart-render.js`)

Everything rendering-related lives in one class, `RotationRenderer` (exposed as `window.RotationRenderer`),
constructed with a target div id and a "system" JSON object (see schema below). It builds ECharts
`option` objects for two mutually exclusive views selected by `system.options.view`:
- `"horizontal"` (frise): a Gantt-like custom-series timeline of steps with interventions plotted above
  ("intervention_top", e.g. weed control) and below ("intervention_bottom", e.g. everything else) the
  timeline, plus optional temperature/precipitation series overlaid from `system.options.climate_data`.
- `"donut"` (rotation): the same steps laid out as a circular sunburst-style diagram instead.

This same class also renders the textual step/intervention list ("transcript") alongside the chart and
wires up click-to-highlight between the chart and that list. There's no separate view layer — chart
option-building, DOM/HTML string building, and event wiring are all methods on `RotationRenderer`.

A third constructor argument, `editOptions`, puts the renderer in **edit mode** (used only by the editor):
always a frise, no transcript, no animation, the item whose id is `editOptions.selectedId` is outlined,
clicks call `editOptions.onSelect({kind, stepId, interventionId, lane})` and clicks on an empty part of the
grid call `editOptions.onBackgroundClick({date, lane})`. `update(system, editOptions)` redraws while
keeping the zoom. Chart data items carry `stepId`/`interventionId` for this. Never call `zr.off(event)`
without a handler: it removes ECharts' own zrender handlers too (item clicks silently stop working).

### Data model (`js/editor-model.js`)

`TikaModel` is a set of DOM-free helpers working directly on the plain JSON object (there are no wrapper
classes: editing the object *is* editing the exported data). `normalizeSystem(system, imported)` fills in
defaults (ids via `crypto.randomUUID()`, Date objects, numeric `day`, sorted steps/interventions, the
`useDefaultColor`/`useDefaultStartDate`/`useDefaultEndDate` flags — forced to false for `imported` data
so the crop API never overrides them) and migrates legacy fields. The rest are mutation helpers
(`createStep`, `createIntervention`, `duplicateStep`, `shiftStepYears`, `stepAt`, `dayFromDate`…).
Dates are handled as UTC midnights, like the stored `"…T00:00:00.000Z"` values.

The overall JSON schema consumed by both the renderer and the editor:
```
{
  "title": string,
  "options": {
    "view": "horizontal" | "donut",
    "show_transcript": bool,
    "title_top_interventions": string,
    "title_bottom_interventions": string,
    "title_steps": string,
    "show_climate_diagram": bool,
    "climate_data": { "temperatures": number[12], "precipitations": number[12] }
  },
  "address": {
    "raw": string,           // free-text address as typed/geocoded, e.g. "Rouen, France"
    "town": string,
    "region": string,        // French administrative région, e.g. "Normandie"
    "department": string,
    "country": string,
    "gpsLocation": { "lat": number, "lng": number } | null
  },
  "steps": [{
    "id", "name", "color", "startDate", "endDate", "description", "duration",
    "secondary_crop": bool,
    "useDefaultColor" / "useDefaultStartDate" / "useDefaultEndDate": bool,
    "attributes": {...},
    "interventions": [{ "id", "day", "name", "type": "intervention_top"|"intervention_bottom", "description" }]
  }]
}
```
`test/test.json` is the canonical example; treat it as the source of truth over this summary when the two
disagree. `address` is populated wholesale from the `itk-info` geocoding API response (see below) rather
than edited field-by-field; only `address.raw` and `address.gpsLocation` can be hand-edited in the editor
UI. Files exported before this struct existed may instead have `region`/`address`/`latitude`/`longitude`
directly under `options` — `migrateLegacyAddress()` in `js/editor-model.js` converts those into
the new `address` struct the first time such a file is loaded.

### Editor (`js/editor-app.js`, `js/editor-inspector.js`, `js/editor-loader-*.js`)

`TikaEditor` (`js/editor-app.js`) owns the in-memory `system` object, the selection
(`{kind: 'root'|'step'|'intervention', stepId, interventionId}`), the undo/redo history (JSON snapshots,
see `commit()`/`changed()`), the edit-mode `RotationRenderer`, keyboard shortcuts (Échap, Suppr,
Ctrl+Z/Y), the preview modal and the two `itk-info.tripleperformance.fr` calls: `/api/culture`
(`lookupCropInfo`, fills color/dates of a new step from its name, using `system.address.region` as locale
hint) and `/api/location` (`searchLocation`, geocodes `system.address` and gets climate normals).
Every data change must go through `editor.changed({typing, structural})`: it redraws the chart, records
the history step and flags unsaved changes on the loader.

`TikaInspector` (`js/editor-inspector.js`) is the side panel: it rebuilds its HTML on selection or
structural changes (root view = step list, display settings, plot/climate, embed code; step view;
intervention view) and handles fields through `data-field`/`data-action` attributes with event
delegation. While the user types it only updates the data and the derived bits, never re-renders the
panel (the focus would be lost).

Persistence/integration is pluggable via an "editor loader" chosen at startup based on
`window.location`, not build-time config (`TikaEditor.setupLoader`):
- host contains `itinera` and URL has an `itinera` query param → `ItineraLoader` (saves back into Itinera).
- host is `tripleperformance.ag`/`.fr` → `WikiLoader` (saves back into the Triple Performance MediaWiki).
- anything else (local/standalone use) → `DefaultLoader` (JSON file import/export only).

All three share `DefaultLoader` (`js/editor-loader-default.js`) as their base for the toolbar buttons
(inserted in `#toolbar-buttons-container`), JSON file import/export, the wipe/confirmation modals and
unsaved-changes tracking (`markDirty()` called by the editor, `markClean()` after a save, warning on
`beforeunload`). Loaders talk to the editor through `loadSystem(json)`, `system` and
`setEmbedSnippet(code)`. When adding a new host integration, subclass `DefaultLoader` rather than
branching inside `TikaEditor`.

### Styling

`scss/styles-editor.scss` and `scss/styles-rendering.scss` compile 1:1 to `css/styles-editor.css` and
`css/styles-rendering.css`. The rendering stylesheet is part of the published npm package (consumers copy
it alongside `chart-render.js`); the editor stylesheet is only used by this repo's own `editor.html`.
