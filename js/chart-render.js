
/**
 * Debounce without dependency (replaces Underscore's _.debounce).
 */
function debounce(fn, wait) {
    let timer = null;
    const debounced = function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), wait);
    };
    debounced.cancel = () => clearTimeout(timer);
    return debounced;
}

class RotationRenderer {
    /**
     * @param {string|HTMLElement} target id of the container element, or the element itself
     * @param {object|object[]} rotationData the itinerary (see test/test.json)
     * @param {object} [editOptions] when given, the chart is drawn for the editor:
     *   always as a frise, without transcript, with clickable items. Keys:
     *   - selectedId: id of the step or intervention to outline
     *   - onSelect({kind: 'step'|'intervention'|'title'|'lane', stepId, interventionId, lane})
     *   - onBackgroundClick({date, lane: 'intervention_top'|'step'|'intervention_bottom'})
     */
    constructor(target, rotationData, editOptions = null) {
        this.barHeight = 100;

        this.currentFocusIndex = null;
        this.noFocusUpdate = false;

        this.chart = null;

        this.chartIndex = new Map();

        if (Array.isArray(rotationData)) {
            this.hasTimeline = true;
            rotationData = rotationData.map((item) => {
                this.fixRotationData(item);
            });
            this.chartOptions = rotationData[0].options;
        }
        else {
            this.hasTimeline = false;
            this.fixRotationData(rotationData);
            this.chartOptions = rotationData.options;
        }

        this.editMode = editOptions;

        // The editor always works on the frise (clicking on a donut makes no sense)
        this.initialLayout = this.editMode ? 'horizontal' : (this.chartOptions.view ?? 'horizontal');
        if (this.initialLayout !== 'horizontal')
            this.initialLayout = 'donut';

        this.data = rotationData;

        this.container = typeof target === 'string' ? document.getElementById(target) : target;
        if (!(this.container instanceof HTMLElement))
            throw new Error('RotationRenderer: container element not found (' + target + ')');
        this.container.style.width = '100%';

        if (!this.container.querySelector('.mainITKContainer')) {
            this.container.insertAdjacentHTML('beforeend', `<div class="row mainITKContainer view-` + this.initialLayout + (this.data.options.show_transcript && !this.editMode ? ' withTranscript' : '') + (this.editMode ? ' editMode' : '') + `">
                <div class="col col-auto chart-div"><div class="charts"></div></div>
                <div class="col col-12 bottom-transcript"><div class="transcript"></div></div>
            </div>`);
        }
    }

    /** All elements matching the selector, inside this renderer's container only. */
    findAll(selector) {
        return Array.from(this.container.querySelectorAll(selector));
    }

    fixRotationData(rotationData) {
        if (!rotationData || typeof rotationData !== 'object') return rotationData;

        if (rotationData.options == undefined)
            rotationData.options = {};

        if (rotationData.options?.view == undefined || rotationData?.options?.view == '')
            rotationData.options.view = 'horizontal';

        // Safety check for steps array
        if (!rotationData.steps || !Array.isArray(rotationData.steps)) {
            rotationData.steps = [];
            return rotationData;
        }

        // Map rotationData items to make sure that the startDate and endDate are proper Date objects
        rotationData.steps.map((item) => {
            if (!item) return item;

            item.startDate = new Date(item.startDate);
            item.endDate = new Date(item.endDate);

            // Safety check for invalid dates
            if (isNaN(item.startDate.getTime())) {
                item.startDate = new Date();
            }
            if (isNaN(item.endDate.getTime()) || item.endDate <= item.startDate) {
                item.endDate = new Date(item.startDate.getTime() + (30 * 24 * 60 * 60 * 1000)); // Default to 30 days later
            }

            // Add a duration in months
            item.duration = Math.round((item.endDate - item.startDate) / (30 * 1000 * 60 * 60 * 24));

            return item;
        });

        return rotationData;
    }

    /**
     * Release everything this renderer holds: the ECharts instance and all the
     * event listeners it added (container and window). Call it before removing
     * the container, or before creating a new renderer on the same element.
     */
    dispose() {
        if (this.listeners) {
            this.listeners.abort();
            this.listeners = null;
        }
        if (this.debouncers) {
            this.debouncers.forEach((d) => d.cancel());
            this.debouncers = null;
        }
        if (this.chart && !this.chart.isDisposed()) {
            this.chart.dispose();
        }
        this.chart = null;
    }

    render() {
        let self = this;

        // Listeners from a previous render are removed in one go.
        if (self.listeners)
            self.listeners.abort();
        self.listeners = new AbortController();
        const signal = self.listeners.signal;

        // Initialize the echarts instance based on the prepared dom, disposing any
        // instance left over from a previous render on the same element
        const chartDom = self.container.querySelector('.charts');
        const existingChart = echarts.getInstanceByDom(chartDom);
        if (existingChart) {
            existingChart.dispose();
        }
        self.chart = echarts.init(chartDom);

        self.renderChart();

        const transcripts = self.findAll('.transcript');
        if (self.data.options.show_transcript && !self.editMode) {
            var html = this.buildHTML();
            transcripts.forEach((el) => {
                el.innerHTML = html;
                el.style.display = '';
            });

            // Event delegation: one listener on the container covers the transcript.
            self.container.addEventListener('mouseover', function (e) {
                // An intervention takes precedence over the step that contains it
                const target = e.target.closest('.transcript .intervention') ?? e.target.closest('.transcript .rotation_item');
                if (target && self.container.contains(target))
                    self.highlightItem(self.getElementID(target));
            }, { signal });
        }
        else
            transcripts.forEach((el) => { el.style.display = 'none'; });

        // resize the chart when the windows is resized
        const onResize = debounce(function () {
            if (self.chart && !self.chart.isDisposed()) {
                self.chart.resize();
            }
        }, 500);

        // Re-render this chart when it crosses the mobile/desktop boundary so
        // the toolbox is shown or hidden accordingly.
        self.wasNarrowViewport = self.isNarrowViewport();
        const onBoundary = debounce(function () {
            if (!self.chart || self.chart.isDisposed()) {
                return;
            }
            let isNarrow = self.isNarrowViewport();
            if (isNarrow !== self.wasNarrowViewport) {
                self.wasNarrowViewport = isNarrow;
                self.renderChart();
            }
        }, 500);

        (self.debouncers ?? []).forEach((d) => d.cancel());
        self.debouncers = [onResize, onBoundary];

        // Watch the container itself rather than the window: in an embedding page
        // (e.g. Triple Performance) its width can change after the first render
        // without any window resize (layout settling, sidebar, tabs...) (#49).
        if (typeof ResizeObserver !== 'undefined') {
            let lastWidth = self.container.clientWidth;
            const observer = new ResizeObserver(() => {
                const width = self.container.clientWidth;
                if (width === lastWidth)
                    return; // height changes (e.g. transcript expanded) don't matter
                lastWidth = width;
                onResize();
                onBoundary();
            });
            observer.observe(self.container);
            signal.addEventListener('abort', () => observer.disconnect());
        }
        else {
            window.addEventListener('resize', onResize, { signal });
            window.addEventListener('resize', onBoundary, { signal });
        }
    }

    resize() {
        this.chart.resize();
    }

    /**
     * Redraw the chart with new data (editor), keeping the current zoom.
     */
    update(rotationData, editOptions = null) {
        let zoom = null;
        if (this.chart && !this.chart.isDisposed()) {
            const dz = this.chart.getOption()?.dataZoom?.[0];
            if (dz && (dz.start > 0 || dz.end < 100))
                zoom = { start: dz.start, end: dz.end };
        }

        this.fixRotationData(rotationData);
        this.data = rotationData;
        this.chartOptions = rotationData.options;
        if (editOptions)
            this.editMode = Object.assign(this.editMode ?? {}, editOptions);

        this.renderChart();

        if (zoom)
            this.chart.dispatchAction({ type: 'dataZoom', start: zoom.start, end: zoom.end });
    }

    getElementID(element) {
        return Array.from(element.classList).find(item => item.match(/Intervention_[0-9]+_[0-9]+|Step_[0-9]+/));
    }

    renderChart() {
        let self = this;
        let option;

        this.currentFocusIndex = null;
        this.noFocusUpdate = false;

        // If some steps have the deprecated attribute field, we add them to the description:
        self.data.steps.map(item => {
            if (item.attributes?.length > 0) {
                item.description += "\n\n";
                item.attributes?.forEach(attr => {
                    item.description += `${attr.name} : ${attr.value}\n`;
                });
            }

            // remove the attributes field to avoid displaying
            delete item.attributes;            
        });

        if (self.initialLayout == 'horizontal')
            option = this.getStepsOption();
        else
            option = this.getDonutOption();

        self.chart.clear();
        self.chart.setOption(option, false);

        // console.log(option);

        // Several series can hold steps (the donut has a ring for the secondary crops)
        self.chartIndex = new Map();
        let options = this.chart.getOption();
        options.series.forEach((serie, seriesIndex) => {
            (serie.data ?? []).forEach((item, dataIndex) => {
                if (item?.divId)
                    self.chartIndex.set(item.divId, { seriesIndex, dataIndex });
            });
        });

        if (self.editMode) {
            self.setupEditEvents();
            return;
        }

        // Add a click event on the chart to scroll to the corresponding item in the transcript
        self.chart.off('click');
        self.chart.on('click', function (params) {
            if (!params.data?.divId)
                return;

            const transcript = self.getVisibleTranscriptDiv();
            const item = transcript ? transcript.querySelector('.' + params.data.divId) : null;
            const element = item ? (item.querySelector('h4') ?? item) : null;

            // No visible transcript (e.g. show_transcript = false): nothing to scroll to
            if (!element)
                return;

            self.noFocusUpdate = true;

            setTimeout(() => {
                self.noFocusUpdate = false;
            }, 1500);

            element.scrollIntoView({ block: "nearest" });

            self.highlightItem(params.data.divId);
        });
    }

    /**
     * Editor: clicks on an item select it, clicks on an empty part of the
     * frise report the date and the lane (to create something there).
     */
    setupEditEvents() {
        const self = this;
        const lanes = ['intervention_bottom', 'step', 'intervention_top'];
        let itemClicked = false;

        self.chart.off('click');
        self.chart.on('click', function (params) {
            const onSelect = self.editMode.onSelect;
            if (!onSelect)
                return;

            if (params.componentType === 'series' && params.data?.stepId) {
                itemClicked = true;
                onSelect({
                    kind: params.data.interventionId ? 'intervention' : 'step',
                    stepId: params.data.stepId,
                    interventionId: params.data.interventionId ?? null
                });
            }
            else if (params.componentType === 'title') {
                itemClicked = true;
                onSelect({ kind: 'title' });
            }
            else if (params.componentType === 'yAxis') {
                itemClicked = true;
                const index = self.getCategoriesLabels().indexOf(params.value);
                onSelect({ kind: 'lane', lane: lanes[index] ?? null });
            }
        });

        const zr = self.chart.getZr();
        const gridPoint = function (e) {
            const point = [e.offsetX, e.offsetY];
            if (!self.chart.containPixel({ gridIndex: 0 }, point))
                return null;
            const x = self.chart.convertFromPixel({ xAxisIndex: 0 }, point[0]);
            const y = self.chart.convertFromPixel({ yAxisIndex: 0 }, point[1]);
            const lane = lanes[Math.min(2, Math.max(0, Math.round(y)))];
            return { date: new Date(x), lane };
        };

        // Only remove our own handlers: ECharts has its own on the same events
        if (self.editZrHandlers) {
            zr.off('click', self.editZrHandlers.click);
            zr.off('mousemove', self.editZrHandlers.mousemove);
        }

        const onClick = function (e) {
            // The ECharts item click (if any) is handled first, in the same event
            setTimeout(() => {
                const wasItem = itemClicked;
                itemClicked = false;
                if (wasItem || !self.editMode.onBackgroundClick)
                    return;
                const at = gridPoint(e);
                if (at && !isNaN(at.date))
                    self.editMode.onBackgroundClick(at);
            }, 0);
        };

        const onMouseMove = function (e) {
            if (!e.target && gridPoint(e))
                zr.setCursorStyle('copy');
        };

        self.editZrHandlers = { click: onClick, mousemove: onMouseMove };
        zr.on('click', onClick);
        zr.on('mousemove', onMouseMove);
    }

    /** The transcript, when it is currently displayed, or null. */
    getVisibleTranscriptDiv() {
        // Same test as jQuery's :visible
        return this.findAll('.transcript').find((el) => el.getClientRects().length > 0) ?? null;
    }

    highlightItem(divID) {
        let self = this;

        let index = self.chartIndex.get(divID);
        if (index === undefined)
            return;

        if (self.currentFocusIndex !== null && self.currentFocusIndex !== index) {
            self.chart.dispatchAction({ type: 'downplay', ...self.currentFocusIndex });
        }

        self.currentFocusIndex = index;
        self.chart.dispatchAction({ type: 'highlight', ...index });

        // Only inside this renderer: several renderers can share the page
        self.findAll('.rotation_item.highlighted, .intervention.highlighted').forEach((el) => el.classList.remove('highlighted'));
        self.findAll('.' + divID).forEach((el) => el.classList.add('highlighted'));
    }

    getStepsOption() {
        let self = this;

        // Specify the configuration items and data for the chart
        var categories = self.getCategoriesLabels();

        let minMaxDates = {};

        if (self.hasTimeline)
            minMaxDates = self.getMinMaxDates(self.data[0].steps);
        else
            minMaxDates = self.getMinMaxDates(self.data.steps);

        let option = self.getDefaultOption({
            dataZoom: [
                {
                    type: 'slider',
                    filterMode: 'weakFilter',
                    showDataShadow: false,
                    top: self.barHeight * 3 + 100,
                    labelFormatter: '',
                },
                {
                    type: 'inside',
                    filterMode: 'weakFilter',
                }
            ],

            grid: {
                height: self.barHeight * 3,
                right: 6,
                left: 6
            },

            xAxis: {
                min: minMaxDates.min,
                max: minMaxDates.max,
                type: 'time',
                axisTick: { show: true },
                axisLine: { show: true },
                splitLine: { show: true },
                // Editor: a vertical line follows the mouse with its date,
                // to show where a click on an empty area creates something
                axisPointer: self.editMode ? {
                    show: true,
                    snap: false,
                    triggerTooltip: false,
                    lineStyle: { color: '#6fa76f', type: 'dashed' },
                    label: {
                        backgroundColor: '#2e6b2e',
                        formatter: (params) => new Date(params.value).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })
                    }
                } : undefined,
                axisLabel: {
                    formatter: {
                        year: '{yyyy}',
                        month: '{MMM} {yy}',
                        day: '{d} {MMM} {yy}'
                    },
                }
            },

            yAxis: [
                {
                    data: categories,
                    triggerEvent: !!self.editMode,
                    axisLabel: {
                        width: 100,
                        // On a narrow (mobile) display, give the space of the
                        // series names to the chart itself (#45)
                        show: !self.isNarrowViewport(),
                    }
                },
                {
                    name: 'Température (°C)',
                    // Keep the climate diagram low in the chart, but never clip
                    // a very rainy month
                    max: (value) => Math.max(100, value.max),
                    show: false
                }
            ],

            series: []
        });

        if (self.hasTimeline) {
            option.series = self.getStepsSeries(self.data[0].steps);
            option.options = [];

            self.data.forEach((item) => {
                option.options.push({
                    series: self.getStepsSeries(item.steps)
                    // ,
                    // title: item.timelineTitle ?? item.title
                });
            }
            );
        } else {
            option.series = self.getStepsSeries(self.data.steps);
        }

        if (self.data.options.show_climate_diagram) {
            option.series.push(self.getTemperatureSeries(minMaxDates.min, minMaxDates.max));
            option.series.push(self.getPrecipitationSeries(minMaxDates.min, minMaxDates.max));
        }

        if (this.data.options?.climate_data?.temperatures.length == 12 &&
            this.data.options?.climate_data?.precipitations.length == 12 &&
            !self.isNarrowViewport()) {
            option.toolbox.feature.myToolShowClimate.show = true;
        }

        return option;
    }

    /**
     * Returns a series configuration to display temperature data between start and end dates.
     */
    getTemperatureSeries(start, end) {
        if (!this.data.options.climate_data || 
            !this.data.options.climate_data.temperatures ||
            this.data.options.climate_data.temperatures.length != 12) {
            return null;
        }

        const data = [];
        for (let i = start; i <= end; i += 1000 * 60 * 60 * 24 * 30) { // Increment by 1 month
            const month = new Date(i).getMonth();
            data.push([i, this.data.options.climate_data.temperatures[month]]);
        }

        return {
            type: 'line',
            yAxisIndex: 1,
            showSymbol: false,
            emphasis: {
                scale: false
            },
            areaStyle: {
                color: {
                    type: 'linear',
                    x: 0,
                    y: 0,
                    x2: 0,
                    y2: 1,
                    global: false,
                    colorStops: [
                        {
                            offset: 0,
                            color: '#e9a0405b'
                        },
                        {
                            offset: 0.5,
                            color: '#58a0fd5b'
                        },
                        {
                            offset: 1,
                            color: '#2a28a35b'
                        }
                    ]
                }
            },
            lineStyle: {
                color: '#cccccc42'
            },

            data: data,
            z: -1
        };
    }

    /**
     * Returns a series configuration to display temperature data between start and end dates.
     */
    getPrecipitationSeries(start, end) {
        if (!this.data.options.climate_data || 
            !this.data.options.climate_data.temperatures ||
            this.data.options.climate_data.temperatures.length != 12 ||
            !this.data.options.climate_data.precipitations ||
            this.data.options.climate_data.precipitations.length != 12) {
            return null;
        }

        const data = [];
        for (let i = start; i <= end; i += 1000 * 60 * 60 * 24 * 30) { // Increment by 1 month
            const month = new Date(i).getMonth();
            const temp = this.data.options.climate_data.temperatures[month];
            const precip = this.data.options.climate_data.precipitations[month];
            // Ombrothermic scale P = 2T: 2 mm of precipitation are drawn at the
            // same height as 1 °C, on the temperature axis (#44)
            data.push([i, precip / 2, precip, temp]);
        }

        return {
            type: 'bar',
            yAxisIndex: 1,
            showSymbol: false,
            tooltip: {
                formatter: function (params) {
                    const month = new Date(params.data[0]).getMonth();
                    const monthNames = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
                        "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
                    const monthName = monthNames[month];    

                    const mm = params.data[2];
                    const temp = params.data[3];
                    return monthName + ' : ' + temp + ' °C / ' + mm + ' mm';
                },
                position: 'top',
                show: true
            },            
            emphasis: {
                scale: false
            },
            itemStyle: {
                color: '#3b629c2c'
            },
            data: data,
            z: 0
        };
    }

    getMinMaxDates(steps) {
        let minDate = null;
        let maxDate = null;

        steps.forEach((item) => {
            const stepStart = item.startDate.valueOf() - 86400000 * 30; // Subtract some space for the start of the arrow
            const stepEnd = item.endDate.valueOf() + 86400000 * 50; // Add some space for the end of the arrow

            if (!minDate || minDate > stepStart)
                minDate = stepStart;

            if (!maxDate || maxDate < stepEnd)
                maxDate = stepEnd;
        });

        return { min: minDate, max: maxDate };
    }

    getStepsSeries(steps) {
        let self = this;
        let data = [];

        let bHasSecondaryCrops = steps.some(item => item.secondary_crop);

        steps.forEach((item, index) => {
            if (item.name == Number(item.name))
                item.name = "Etape " + item.name; // Force the item name to be a string

            let description = self.getHTMLFormatedDescription(item.description);

            data.push({
                name: item.name,
                divId: 'Step_' + index,
                stepId: item.id,
                selected: !!self.editMode && self.editMode.selectedId != null && self.editMode.selectedId === item.id,
                type: 'rotation_item',
                startDate: new Date(item.startDate.valueOf()), // Date de début
                endDate: new Date(item.endDate.valueOf()), // Date de fin
                duration: item.duration,
                description: description,
                value: [
                    1, // Parcelle (index de la série)
                    item.startDate.valueOf(), // Date de début
                    item.endDate.valueOf(), // Date de fin
                    item.name, // Nom
                    'rotation_item', // Type
                    item.secondary_crop ? true : false,
                    bHasSecondaryCrops ? true : false
                ],
                itemStyle: {
                    color: item.color
                }
            });

            if (item.interventions) {
                item.interventions.forEach((intervention, interventionIndex) => {

                    data.push({
                        name: intervention.name,
                        type: intervention.type,
                        value: [
                            intervention.type == 'intervention_top' ? 2 : 0, // Interventions en haut ou en bas (index de la série)
                            item.startDate.valueOf() + Number(intervention.day) * 86400000, // Date de début (ms)
                            item.startDate.valueOf() + (Number(intervention.day) + 1) * 86400000, // Date de début (ms)
                            intervention.important === true ? intervention.name + ' ⚠️' : intervention.name, // Nom
                            intervention.type == 'intervention_top' ? 'intervention_top' : 'intervention_bottom' // Type
                        ],
                        divId: 'Intervention_' + index + '_' + interventionIndex,
                        stepId: item.id,
                        interventionId: intervention.id,
                        selected: !!self.editMode && self.editMode.selectedId != null && self.editMode.selectedId === intervention.id,
                        interventionDate: new Date(item.startDate.valueOf() + intervention.day * 86400000),
                        interventionDays: intervention.day,
                        itemStyle: {
                            color: item.color
                        },
                        description: self.getHTMLFormatedDescription(intervention.description)
                    });
                });
            }
        });

        function wrapText(echarts, text, maxWidth, maxHeight) {
            const words = text.split(' ');
            let line = '';
            let lines = [];

            for (let word of words) {
                const testLine = line + word + ' ';
                let testWidth = echarts.format.getTextRect(testLine).width;
                if (testWidth > maxWidth && line !== '') {
                    lines.push(line);
                    line = word + ' ';
                } else {
                    line = testLine;
                }

                // Avoid words that are too long
                testWidth = echarts.format.getTextRect(line).width;
                let trimCount = 0;
                const maxTrimCount = line.length; // Prevent infinite loop

                while (testWidth > maxWidth && line.length > 0 && trimCount < maxTrimCount) {
                    line = line.slice(0, -1);
                    if (line.length === 0) break; // Safety check
                    testWidth = echarts.format.getTextRect(line).width;
                    trimCount++;
                }
            }

            if (line.length > 0) {
                lines.push(line);
            }

            let wrapped = '';
            let wrappedText = false;
            lines.forEach(l => {
                if (wrappedText)
                    return;

                let test = wrapped + l;
                if (echarts.format.getTextRect(test).height > maxHeight) {
                    wrappedText = true;
                    return;
                }

                wrapped += l + "\n";
            });

            if (wrappedText) {
                return wrapped.trim() + '...';
            }

            return lines.join("\n");
        }

        let maxXPositions = new Map();

        function renderItem(params, api) {
            // Safety checks to prevent crashes
            if (!params || !api) return null;

            try {
                var categoryIndex = api.value(0);
                var start = api.coord([api.value(1), categoryIndex]);
                var end = api.coord([api.value(2), categoryIndex]);
                var name = api.value(3);
                var type = api.value(4);
                let secondary_crop = api.value(5);
                let bHasSecondaryCrops = api.value(6);

                // Safety check for invalid coordinates
                if (!start || !end || start.length < 2 || end.length < 2) return null;
                if (isNaN(start[0]) || isNaN(start[1]) || isNaN(end[0]) || isNaN(end[1])) return null;

                const x = start[0];
                let y = start[1];

                const color = api.visual('color');
                const selected = data[params.dataIndex]?.selected === true;

                if (params.context.rendered == undefined) {
                    // Start of a new rendering round
                    maxXPositions = new Map();

                    for (let catIndex = 0; catIndex < 3; catIndex++) {
                        for (let track = 0; track < 3; track++) {
                            maxXPositions.set('track_left_' + catIndex + '_' + track, params.coordSys.width);
                        }
                    }
                }

                params.context.rendered = true;

                if (type == 'rotation_item') {

                    // start[0] // abscisse gauche de l'élément (après zoom)
                    // start[1] // ordonnée gauche de l'élément
                    // end[0] // abscisse droite de l'élément (après zoom)
                    // end[1] // ordonnée droite de l'élément
                    // height // Hauteur de l'élément

                    // params.coordSys.x // début du canva
                    // params.coordSys.y // début du canva
                    // params.coordSys.width, // largeur du canva
                    // params.coordSys.height // hauteur du canva

                    let height = self.barHeight - 20; // 20 px margin top and bottom
                    let top = y - height / 2;
                    let textXMargin = 2;
                    let textYMargin = 10;

                    if (bHasSecondaryCrops) {
                        height = self.barHeight - 40; // 20 px margin top and bottom
                        top = y - height / 2 - 15;
                        textXMargin = 2;
                        textYMargin = 10;
                    }

                    if (secondary_crop) {
                        // Move secondary crops a bit down and reduce their size
                        top = top + height + 5;
                        height = height / 3;
                        textXMargin = 5;
                        textYMargin = 5;
                    }

                    const arrowWidth = height / 3;
                    const border = 3;

                    var points = [
                        [x, top],
                        [end[0] - border, top],
                        [end[0] + arrowWidth - border, top + height / 2],
                        [end[0] - border, top + height],
                        [x, top + height],
                        [x + arrowWidth, top + height / 2],
                    ];

                    //const itemLabelWidth = echarts.format.getTextRect(name).width + textMargin * 2;
                    const itemWidth = end[0] - x;

                    // if (itemLabelWidth > itemWidth)
                    //     name = ''; // Hide the label as we won't have the room to show it

                    name = wrapText(echarts, name, itemWidth - arrowWidth, height);

                    // See this for clip regions : https://stackoverflow.com/questions/71735038/setting-border-and-label-in-custom-apache-echarts
                    // https://stackoverflow.com/questions/73653691/how-to-draw-a-custom-triangle-in-renderitem-in-apache-echarts

                    return (
                        {
                            type: 'polygon',
                            transition: ['shape'],
                            shape: {
                                points: points
                            },
                            style: selected ? {
                                fill: color,
                                opacity: 0.85,
                                stroke: '#1d3b1d',
                                lineWidth: 3,
                            } : {
                                fill: color,
                                opacity: 0.5,
                            },
                            emphasis: {
                                style: {
                                    shadowBlur: 4,
                                    shadowOffsetX: 1,
                                    shadowOffsetY: 2,
                                    shadowColor: 'rgba(0, 0, 0, 0.2)'
                                },
                            },
                            textConfig: {
                                position: [arrowWidth + textXMargin, textYMargin]
                            },
                            textContent: {
                                style: {
                                    text: name,
                                    fill: '#000',
                                    width: 80,
                                    fontWeight: 'bold'
                                }
                            }
                        }
                    );
                }

                if (type == 'intervention_bottom' || type == 'intervention_top') {

                    const height = 20;
                    const margin = 10;
                    const textMargin = 5;

                    // Maintain a list of max x for each row. If the max x is further right than the label we try to push,
                    // use another row. If for all rows the space is taken, just drop this item

                    let trackToUse = null;
                    const itemLabelWidth = echarts.format.getTextRect(name).width + textMargin * 2;

                    for (let track = 0; track < 3; track++) {
                        if (!maxXPositions.has('track_right_' + categoryIndex + '_' + track)) {
                            // Situation where the track is empty
                            trackToUse = track;
                            break;
                        }

                        let trackLeft = maxXPositions.get('track_left_' + categoryIndex + '_' + track);
                        if (trackLeft > (x + itemLabelWidth)) {
                            // Situation where the drawing has started right of the current element
                            trackToUse = track;
                            break;
                        }

                        let trackRight = maxXPositions.get('track_right_' + categoryIndex + '_' + track);
                        if (trackRight < x) {
                            // Situation where the last painted element is sufficiently far on the left
                            trackToUse = track;
                            break;
                        }
                    }

                    if (trackToUse == null)
                        return null;

                    let currentRight = maxXPositions.get('track_right_' + categoryIndex + '_' + trackToUse);
                    if (currentRight == undefined || currentRight < x + itemLabelWidth)
                        maxXPositions.set('track_right_' + categoryIndex + '_' + trackToUse, x + itemLabelWidth);

                    let currentLeft = maxXPositions.get('track_left_' + categoryIndex + '_' + trackToUse);
                    if (currentLeft > x)
                        maxXPositions.set('track_left_' + categoryIndex + '_' + trackToUse, x);

                    // A nicer solution could be to draw large items in a reduced format until there is enough space for
                    // drawing them fully. Unfortunately that would require a two pass drawing which does not exist with Echarts ?

                    const arrowWidth = 3;

                    let arrowTop = y + 55;
                    let arrowBottom = y - 55;

                    y = margin + y + trackToUse * (height + margin) - (self.barHeight / 2);

                    var points = [];
                    var textPosition = [];

                    if (type == 'intervention_top') {
                        textPosition = [textMargin, textMargin];
                        points = [
                            [x, y],
                            [x + itemLabelWidth, y],
                            [x + itemLabelWidth, y + height],
                            [x + arrowWidth, y + height],
                            [x, arrowTop]
                        ];
                    }
                    else {
                        textPosition = [textMargin, textMargin + y - arrowBottom];
                        points = [
                            [x, arrowBottom],
                            [x + arrowWidth, y],
                            [x + itemLabelWidth, y],
                            [x + itemLabelWidth, y + height],
                            [x, y + height]
                        ];
                    }

                    return ({
                        type: 'polygon',
                        transition: ['shape'],
                        shape: {
                            points: points
                        },
                        style: {
                            fill: color,
                            stroke: selected ? '#1d3b1d' : color,
                            lineWidth: selected ? 3 : 1,
                        },
                        emphasis: {
                            style: {
                                shadowBlur: 4,
                                shadowOffsetX: 1,
                                shadowOffsetY: 2,
                                shadowColor: 'rgba(0, 0, 0, 0.2)'
                            },
                        },
                        textConfig: {
                            position: textPosition
                        },
                        textContent: {
                            style: {
                                text: name,
                                fill: '#000',
                            }
                        }
                    }
                    );

                }
            } catch (error) {
                console.error('Error in renderItem:', error);
                return null;
            }
        }

        return [
            {
                type: 'custom',
                renderItem: renderItem,
                clip: true,
                itemStyle: {
                    opacity: 0.8
                },
                encode: {
                    x: [1, 2],
                    y: 0
                },
                data: data
            }
        ];
    }

    getCategoriesLabels() {
        let self = this;

        let categories = [self.chartOptions.title_bottom_interventions ?? '',
        self.chartOptions.title_steps ?? '',
        self.chartOptions.title_top_interventions ?? ''];

        // simulate some wrapping of the category labels
        categories = categories.map((item) => {
            return Array.from(item.matchAll(/(?=\S).{0,13}\S(?!\S)|\S{7}/gm), (m) => m[0]).join("\n");
        });

        return categories;
    }

    buildHTML() {
        let html = '';

        let self = this;

        self.data.steps.forEach((item, index) => {

            let start = item.startDate.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
            let end = item.endDate.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });

            let dates = '<b>' + item.duration + ' mois</b> (' + start + ' ➜ ' + end + ')';

            html += '<div class="Step_' + index + ' rotation_item text-start" style="border-color: ' + item.color + '"><div class="step-header">'
                + '<div class="step_dates">' + dates + '</div>'
                + '<h4 class="">' + item.name + '</h4>'
                + '</div><p class="step_description clearfix">' + self.getHTMLFormatedDescription(item.description) + '</p>'
                + '<div class="details">';

            if (item.interventions?.length > 0) {
                html += '<h5>Interventions</h5>';
                item.interventions.forEach((intervention, interventionIndex) => {
                    let intDate = new Date(item.startDate.valueOf() + intervention.day * 86400000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
                    let days = intervention.day;
                    if (days >= 0)
                        intDate += ' (J+' + (days == 0 ? '0' : days) + ')';
                    else
                        intDate += ' (J' + days + ')';

                    let title = intervention.name;

                    if (intervention.important === true)
                        title = title + '⚠️';

                    html += '<div class="Intervention_' + index + '_' + interventionIndex + ' intervention"><span class="intervention_title">' + title + '</span>'
                        + '<span class="intervention_date badge rounded-pill">' + intDate + '</span>'
                        + '<div class="intervention_description">' + intervention.description + '</div></div>';
                });
            }

            html += '</div></div>';
        });

        return '<div>' + html + '</div>';
    }

    getDonutOption() {
        let self = this;

        let option = self.getDefaultOption({
        });

        if (self.hasTimeline) {
            option.series = this.getDonutSeries(self.data[0].steps);
            option.options = [];
            self.data.forEach((item) => {
                option.options.series = this.getDonutSeries(item.steps);
            });
        }
        else {
            option.series = this.getDonutSeries(self.data.steps);
        }

        return option;
    }

    getDonutSeries(steps) {
        let series = [];
        let self = this;
        const DAY = 1000 * 60 * 60 * 24;

        const validSteps = (steps ?? [])
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => item.startDate instanceof Date && item.endDate instanceof Date
                && !isNaN(item.startDate.getTime()) && !isNaN(item.endDate.getTime())
                && item.endDate > item.startDate);

        const hasSecondaryCrops = validSteps.some(({ item }) => item.secondary_crop);

        // Rings, from the outside to the inside. The secondary crops get a thin
        // ring of their own (like their thin lane under the frise), so that
        // they no longer push the main crops along the circle.
        const radius = hasSecondaryCrops
            ? { crops: ['72%', '100%'], secondary: ['63%', '71%'], months: ['53%', '63%'], years: ['40%', '53%'] }
            : { crops: ['70%', '100%'], months: ['60%', '70%'], years: ['45%', '60%'] };

        // Build the crop ring
        let crops = {
            name: 'Rotation',
            type: 'pie',
            top: '40',
            radius: radius.crops,
            labelLine: {
                length: 30
            },
            label: {
                position: 'inner',
                fontWeight: 'bold'
            },
            data: []
        };

        // Safety check: nothing to draw a calendar for
        if (validSteps.length === 0) {
            series.push(crops);
            return series;
        }

        // Every ring spans the same period, in days, so that they all stay
        // aligned on the calendar
        const rangeStart = new Date(Math.min(...validSteps.map(({ item }) => item.startDate.valueOf())));
        const rangeEnd = new Date(Math.max(...validSteps.map(({ item }) => item.endDate.valueOf())));

        if ((rangeEnd - rangeStart) > (20 * 365 * DAY)) {
            series.push(crops);
            return series;
        }

        // An empty piece of a ring, for the days without any crop on it
        const gapItem = (start, end) => ({
            'name': '',
            'value': (end - start) / DAY,
            'divId': '',
            'type': 'rotation_item',
            'startDate': new Date(start.valueOf()),
            'endDate': new Date(end.valueOf()),
            'duration': Math.round((end - start) / DAY / 30),
            'description': '',
            'label': { 'show': false },
            'labelLine': { 'show': false },
            'emphasis': { 'disabled': true },
            'select': { 'disabled': true },
            'tooltip': { 'show': false },
            'itemStyle': {
                'color': '#FFFFFF'
            }
        });

        // Fills a ring with the given steps, in chronological order: gaps get an
        // empty piece and overlaps are cut, so that the ring stays proportional to time
        const fillRing = (ring, ringSteps) => {
            let cursor = rangeStart;

            ringSteps.forEach(({ item, index }) => {
                if (item.startDate > cursor)
                    ring.data.push(gapItem(cursor, item.startDate));

                const start = item.startDate > cursor ? item.startDate : cursor;
                if (item.endDate <= start)
                    return; // Entirely hidden by the previous step

                let pieItem = {
                    'name': item.name,
                    'value': (item.endDate - start) / DAY,
                    'divId': 'Step_' + index,
                    'type': 'rotation_item',
                    'startDate': new Date(item.startDate.valueOf()), // Date de début
                    'endDate': new Date(item.endDate.valueOf()), // Date de fin
                    'duration': item.duration,
                    'description': self.getHTMLFormatedDescription(item.description)
                };

                if (item.color && item.color.toLowerCase() != '#ffffff')
                    pieItem.itemStyle = { 'color': item.color };

                ring.data.push(pieItem);
                cursor = item.endDate;
            });

            if (rangeEnd > cursor)
                ring.data.push(gapItem(cursor, rangeEnd));
        };

        const byStartDate = (a, b) => a.item.startDate - b.item.startDate;

        fillRing(crops, validSteps.filter(({ item }) => !item.secondary_crop).sort(byStartDate));
        series.push(crops);

        if (hasSecondaryCrops) {
            let secondary = {
                name: 'Cultures secondaires',
                type: 'pie',
                top: '40',
                radius: radius.secondary,
                label: {
                    position: 'inside',
                    rotate: 'tangential',
                    fontSize: 10,
                    color: '#333',
                    // The ring is thin: cut the name to the length of its arc
                    formatter: (params) => {
                        const ringRadius = Math.min(self.chart.getWidth(), self.chart.getHeight() - 40) / 2 * 0.67;
                        const arcLength = params.percent / 100 * 2 * Math.PI * ringRadius;
                        const maxChars = Math.floor(arcLength / 5.5) - 1;
                        const name = String(params.name);

                        if (name.length <= maxChars)
                            return name;

                        return maxChars >= 3 ? name.slice(0, maxChars - 1).trim() + '…' : '';
                    }
                },
                emphasis: {
                    scaleSize: 3
                },
                data: []
            };

            fillRing(secondary, validSteps.filter(({ item }) => item.secondary_crop).sort(byStartDate));
            series.push(secondary);
        }

        // Create the calendar ring
        let months = {
            name: 'Months',
            type: 'pie',
            top: '40',
            radius: radius.months,
            label: {
                position: 'inner',
                rotate: 'tangential'
            },
            tooltip: {
                show: true,
                formatter: '{b}'
            },
            itemStyle: {
                borderColor: '#555',
                color: '#FFFFFF',
                borderWidth: 1
            },
            data: []
        };

        const monthsColorScale = [
            '#c7d2e3', // winter
            '#c7d2e3',
            '#bdd8c0', // spring
            '#bdd8c0',
            '#bdd8c0',
            '#ecebb3', // summer
            '#ecebb3',
            '#ecebb3',
            '#f8e0c5', // automn
            '#f8e0c5',
            '#f8e0c5',
            '#c7d2e3'
        ];

        let monthsPerYear = new Map();

        // Each month (cut to the rotation's period) weighs its number of days
        let month = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1);
        let loopCount = 0;
        const maxLoops = 241; // Max 20 years * 12 months

        while (month < rangeEnd && loopCount < maxLoops) {
            const nextMonth = new Date(month.getFullYear(), month.getMonth() + 1, 1);
            const start = month > rangeStart ? month : rangeStart;
            const end = nextMonth < rangeEnd ? nextMonth : rangeEnd;
            const days = (end - start) / DAY;
            const year = month.getFullYear();

            if (days > 0) {
                months.data.push({
                    'name': month.toLocaleDateString(undefined, { month: 'short' }),
                    'value': days,
                    'itemStyle': {
                        'color': monthsColorScale[month.getMonth()]
                    }
                });

                monthsPerYear.set(year, (monthsPerYear.get(year) ?? 0) + days);
            }

            month = nextMonth;
            loopCount++;
        }

        series.push(months);

        // Create the calendar years ring
        let years = {
            name: 'Years',
            type: 'pie',
            top: '40',
            radius: radius.years,
            label: {
                position: 'inner',
                rotate: 'tangential',
                fontWeight: 'bold'
            },
            emphasis: { disabled: true },
            tooltip: { show: false },
            itemStyle: {
                color: '#FFFFFF',
                borderWidth: 1
            },
            data: []
        };

        monthsPerYear.forEach((days, year) => {
            years.data.push({
                'name': year,
                'value': days
            });
        });

        series.push(years);

        return series;
    }

    getDefaultOption(option) {

        let self = this;

        option.title = {
            text: self.data.title,
            left: 'center',
            triggerEvent: !!self.editMode
        };

        // Editor: the chart is redrawn on every change, animating it is distracting
        if (self.editMode)
            option.animation = false;

        if (Array.isArray(self.data) && self.hasTimeline) {
            option.timeline = {
                axisType: 'category',
                // realtime: false,
                // loop: false,
                autoPlay: true,
                top: self.barHeight * 3 + 150,
                // currentIndex: 2,
                playInterval: 5000,
                replaceMerge: 'series',

                // controlStyle: {
                //     position: 'left'
                // },
                data: [],
            };

            self.data.forEach((item) => {
                option.timeline.data.push(item.timelineTitle ?? item.title);
            });
        }

        // On a narrow (mobile) display the full tooltip would cover the whole
        // chart: only show the name and dates (the description is in the
        // transcript) and keep the tooltip inside the chart (#45).
        const narrow = self.isNarrowViewport();

        option.tooltip = {
            transitionDuration: 0,
            hideDelay: self.editMode ? 100 : 1000,
            extraCssText: "text-wrap: wrap;",
            confine: narrow,
            position: function (pos, params, el, elRect, size) {
                if (narrow)
                    return { bottom: 10, left: 5 };

                var obj = { bottom: 10 };
                obj[['left', 'right'][+(pos[0] < size.viewSize[0] / 2)]] = 30;
                return obj;
            },
            className: "rotation-tooltip",
            formatter: function (params) {
                if (!params.data) return '';

                if (params.data.type == 'rotation_item') {
                    let start = params.data.startDate.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
                    let end = params.data.endDate.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
                    let duration = params.data.duration + ' mois';
                    if (params.data.duration >= 24)
                        duration = Math.floor(params.data.duration / 12) + ' ans' + ((params.data.duration % 12) > 0 ? ' et ' + (params.data.duration % 12) + ' mois' : '');

                    return params.marker + ' <b>' + params.name + '</b><div class="step_dates"><b>' + duration + '</b> (' + start + ' ➜ ' + end + ')</div><br style="clear:both">'
                        + (narrow ? '' : params.data.description.replace('’', '\''));
                }
                else {
                    let interventionDate = params.data.interventionDate;
                    const days = params.data.interventionDays;
                    let dateString = interventionDate.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

                    if (days >= 0)
                        dateString += ' (J+' + (days == 0 ? '0' : days) + ')';
                    else
                        dateString += ' (J' + days + ')';

                    return params.marker + ' <b>' + params.name + '</b> - ' + dateString
                        + (narrow ? '' : '<br>' + params.data.description.replace('’', '\''));
                }
            }
        };

        option.toolbox = {
            "itemSize": 20,
            "iconStyle": {
                "borderColor": "#AAA",
                "borderWidth": 1
            },
            "feature": {
                "myToolShowTranscription": {
                    "show": true,
                    "title": 'Afficher la transcription',
                    "icon": 'path://m5.57814,0c-3.07871,0 -5.57814,2.49943 -5.57814,5.57813l0,7.14003c0,3.07871 2.49943,5.57814 5.57814,5.57814l7.14002,0c3.07871,0 5.57814,-2.49943 5.57814,-5.57814l0,-7.14003c0,-3.07871 -2.49943,-5.57813 -5.57814,-5.57813l-7.14002,0zm0,1.33875l7.14002,0c2.3602,0 4.23939,1.87918 4.23939,4.23938l0,7.14003c0,2.3602 -1.87919,4.23939 -4.23939,4.23939l-7.14002,0c-2.3602,0 -4.23939,-1.87919 -4.23939,-4.23939l0,-7.14003c0,-2.3602 1.87919,-4.23938 4.23939,-4.23938l0,0zm-1.33875,3.57c-0.36969,0 -0.66938,0.29968 -0.66938,0.66938c0,0.36967 0.29969,0.66938 0.66938,0.66938l9.81752,0c0.36969,0 0.66938,-0.2997 0.66938,-0.66938c0,-0.3697 -0.29969,-0.66938 -0.66938,-0.66938l-9.81752,0zm0,3.57001c-0.36969,0 -0.66938,0.29969 -0.66938,0.66939c0,0.36967 0.29969,0.66938 0.66938,0.66938l9.81752,0c0.36969,0 0.66938,-0.2997 0.66938,-0.66938c0,-0.3697 -0.29969,-0.66939 -0.66938,-0.66939l-9.81752,0zm0,3.57002c-0.36969,0 -0.66938,0.29968 -0.66938,0.66938c0,0.36967 0.29969,0.66938 0.66938,0.66938l9.81752,0c0.36969,0 0.66938,-0.2997 0.66938,-0.66938c0,-0.3697 -0.29969,-0.66938 -0.66938,-0.66938l-9.81752,0z',
                    onclick: function () {
                        self.toggleTranscription();
                    }
                },
                'myToolShowClimate': {
                    'icon': 'path://M18.009 16.932c-1-4-4.8877-7.8876-8.0023-7.8876-3.1146 0-4.5035 1.2325-7.9977 7.8876M19.5893 21H.4107M14.7321 1V17.4286h3.5715V1H16.386ZM8.1964 4.9286v12.5h3.5715v-12.5H8.1964Zm-6.5 3.5357v8.9643H5.2679V8.4643H1.6964Z',
                    'title': 'Afficher le diagramme ombrothermique',
                    "show": false,
                    onclick: function () {
                        self.showClimateDiagram();
                    }
                },
                "myToolShowAsDonut": {
                    "show": true,
                    "title": 'Rotation',
                    "icon": 'path://M18.15,12.99c-.06-.07-.14-.13-.23-.17l-.38-.15c.33-.93.51-1.92.51-2.96,0-3-1.49-5.65-3.77-7.26l-3.03,2.72c1.72.79,2.91,2.53,2.91,4.54,0,.54-.09,1.07-.25,1.56l-.44-.17c-.3-.12-.64.03-.76.33-.04.1-.05.21-.03.31l.79,4.82c.06.32.36.53.68.47.1-.02.19-.06.27-.13l3.66-3.1c.25-.21.28-.58.07-.82ZM6.94,5.24c.46-.23.97-.39,1.5-.47l.13.59c.07.32.38.52.69.45.1-.02.2-.07.28-.14l3.59-3.31c.23-.22.24-.59.02-.83-.07-.07-.16-.13-.26-.16L8.3.02c-.31-.09-.63.09-.73.39-.03.09-.03.19-.01.29l.06.27c-1.12.2-2.16.6-3.1,1.17l2.41,3.09ZM5.88,5.96l-2.39-3.06c-.98.82-1.79,1.84-2.34,3.01l3.62,1.44c.29-.53.66-1,1.11-1.39ZM4.17,9.72c0-.41.05-.81.14-1.19l-3.63-1.44c-.18.57-.3,1.16-.35,1.77l3.84,1.1c0-.08,0-.16,0-.24ZM9.17,14.72c-1.59,0-3-.74-3.92-1.9l.42-.38c.24-.22.26-.59.04-.83-.07-.08-.16-.14-.26-.17l-4.66-1.47c-.31-.09-.64.08-.73.39-.03.1-.03.2,0,.3l1.12,4.66c.07.31.39.51.7.43.09-.02.18-.07.25-.13l.23-.21c1.63,1.94,4.07,3.18,6.8,3.18,1.3,0,2.54-.28,3.66-.79l-.8-3.99c-.81.56-1.79.9-2.86.9Z',
                    onclick: function () {
                        self.initialLayout = 'donut';
                        self.setContainerHeightForLayout();
                        self.renderChart();
                    }
                },
                "myToolShowAsFrise": {
                    "show": true,
                    "title": 'Frise',
                    "icon": 'path://M4.63,0H0v10.01h4.97c.07,0,.13-.05.19-.14l2.61-4.14c.17-.28.23-.89.12-1.35-.03-.15-.08-.27-.13-.35L5.16.12c-.05-.08-.11-.12-.17-.12h-.37ZM11.9,4.38c-.03-.15-.08-.27-.13-.35L9.17.12c-.05-.08-.11-.12-.17-.12h-.37s-2.26,0-2.26,0v.03s.06.05.08.09l2.6,3.9c.06.08.1.21.13.35.1.47.05,1.07-.12,1.35l-2.61,4.14s-.05.07-.08.09v.04h2.6c.07,0,.13-.05.19-.14l2.61-4.14c.17-.28.23-.89.12-1.35ZM18.28,4.38c-.03-.15-.08-.27-.13-.35L15.55.12c-.05-.08-.11-.12-.17-.12h-.37s-4.63,0-4.63,0v.03s.06.05.08.09l2.6,3.9c.06.08.1.21.13.35.1.47.05,1.07-.12,1.35l-2.61,4.14s-.05.07-.08.09v.04h4.97c.07,0,.13-.05.19-.14l2.61-4.14c.17-.28.23-.89.12-1.35Z',
                    onclick: function () {
                        self.initialLayout = 'horizontal';
                        self.setContainerHeightForLayout();
                        self.renderChart();
                    }
                },
                "saveAsImage": {
                    'excludeComponents': ["dataZoom", "toolbox"]
                }
            }
        };

        // On a narrow (mobile) display, only keep the transcription button so the
        // tools don't crowd the chart, but the transcript can still be toggled (#49).
        // Editor: no transcript and always a frise
        if (self.editMode) {
            ['myToolShowTranscription', 'myToolShowAsDonut', 'myToolShowAsFrise'].forEach((name) => {
                option.toolbox.feature[name].show = false;
            });
        }

        if (self.isNarrowViewport()) {
            Object.entries(option.toolbox.feature).forEach(([name, feature]) => {
                if (name !== 'myToolShowTranscription')
                    feature.show = false;
            });
        }

        return option;
    }

    /**
     * True when the chart is rendered in a narrow/mobile-sized area. Based on the
     * actual chart width (the renderer is embedded in third-party pages, so the
     * window size isn't reliable) with a fallback to the window width.
     */
    isNarrowViewport() {
        let width = 0;

        try {
            width = this.chart ? this.chart.getWidth() : 0;
        } catch (e) {
            width = 0;
        }

        if (!width)
            width = this.container.querySelector('.charts')?.clientWidth || window.innerWidth || 0;

        return width > 0 && width < 600;
    }

    getHTMLFormatedDescription(description) {

        if (description == undefined)
            return '';

        // If a line has a column in it, split the line in two and add bold to the first part:
        description = description.replace(/^([^:\n]+):/gm, "<b>$1:</b>");
        description = description.replace(/\n/g, '<br/>');

        return description;
    }

    monthDiff(date1, date2) {
        let anneeDiff = date2.getFullYear() - date1.getFullYear();
        let moisDiff = date2.getMonth() - date1.getMonth();

        return anneeDiff * 12 + moisDiff;
    }

    toggleTranscription() {
        this.container.querySelector('.mainITKContainer').classList.toggle('withTranscript');
        this.chart.resize();
    }

    setContainerHeightForLayout() {
        const main = this.container.querySelector('.mainITKContainer');
        main.classList.remove('view-horizontal', 'view-donut');
        main.classList.add('view-' + this.initialLayout);
        this.chart.resize();
    }

    showClimateDiagram() {
        let self = this;
        
        // Show the climate diagram series
        self.data.options.show_climate_diagram = !self.data.options.show_climate_diagram;
        
        let option;

        option = this.getStepsOption();

        self.chart.clear();
        self.chart.setOption(option, false);
    }
}

window.RotationRenderer = RotationRenderer;
