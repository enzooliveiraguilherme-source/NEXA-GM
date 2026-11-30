(() => {
    const mobile = matchMedia('(max-width: 820px)');
    const sidebar = document.getElementById('portal-sidebar');
    const main = document.querySelector('.map-area');
    const toggle = document.getElementById('mobile-menu-toggle');
    const close = document.getElementById('mobile-menu-close');
    const backdrop = document.getElementById('mobile-menu-backdrop');
    const filters = document.getElementById('mobile-filter-toggle');
    const filterBar = document.getElementById('calcario-filter-bar');
    const fields = document.getElementById('mobile-field-toggle');
    const harvestSection = document.getElementById('harvest-import-section');
    const filterPanel = document.getElementById('mobile-filter-panel');
    const farmFilters = document.getElementById('farm-filter-section');
    const harvestFilters = document.getElementById('harvest-field-filters');
    const aerialPanel = document.getElementById('aerial-panel');
    const aerialToolbar = document.querySelector('.aerial-toolbar');
    const resultsHint = document.getElementById('mobile-results-hint');
    const dashboardIds = ['aerial-scope', 'harvest-import-section', 'calcario-dashboard', 'spray-map-dashboard', 'spray-summary-dashboard', 'planting-map-summary', 'fertilizer-logistics-panel', 'info-panel'];
    const homes = new Map();
    const dashboardHomes = new Map();
    if (!sidebar || !toggle) return;
    function move(element, destination) {
        if (!element || !destination || element.parentElement === destination) return;
        if (!homes.has(element)) {
            const marker = document.createComment('Original position of ' + (element.id || element.className));
            element.parentNode.insertBefore(marker, element); homes.set(element, marker);
        }
        destination.append(element);
    }
    function restore(element) {
        const marker = homes.get(element);
        if (marker?.parentNode && element.previousSibling !== marker) marker.parentNode.insertBefore(element, marker.nextSibling);
    }
    const enabled = element => element && !element.hidden && !element.classList.contains('hidden') && getComputedStyle(element).display !== 'none';
    const visible = element => enabled(element) && element.getClientRects().length > 0;
    function setDashboardCollapsed(panel, collapsed) {
        panel.classList.toggle('collapsed', collapsed);
        const button = panel.querySelector('.btn-toggle-dash');
        if (button) {
            const label = collapsed ? 'Expandir indicadores' : 'Recolher indicadores';
            button.setAttribute('aria-expanded', String(!collapsed)); button.setAttribute('aria-label', label); button.title = label;
        }
    }
    function dashboards() {
        return dashboardIds.map(id => id === 'aerial-scope' ? document.querySelector('.aerial-scope') : document.getElementById(id)).filter(visible);
    }
    function syncDock() {
        if (!filterPanel) return;
        const aerial = aerialPanel && !aerialPanel.hidden;
        if (mobile.matches) {
            move(farmFilters, document.getElementById('mobile-location-filters'));
            move(filterBar, document.getElementById('mobile-operation-filters'));
            if (aerial) move(aerialToolbar, document.getElementById('mobile-aerial-filters'));
            else restore(aerialToolbar);
            if (enabled(harvestSection)) {
                move(harvestFilters, document.getElementById('mobile-harvest-filters'));
                move(harvestSection, document.getElementById('mobile-harvest-dashboard'));
            } else { restore(harvestSection); restore(harvestFilters); }
            const operationalDashboard = document.getElementById('calcario-dashboard');
            if (enabled(operationalDashboard) && !dashboardHomes.has(operationalDashboard)) {
                dashboardHomes.set(operationalDashboard, operationalDashboard.classList.contains('collapsed'));
                setDashboardCollapsed(operationalDashboard, false);
            }
        } else {
            restore(farmFilters); restore(filterBar); restore(aerialToolbar);
            restore(harvestSection); restore(harvestFilters);
            for (const [panel, collapsed] of dashboardHomes) setDashboardCollapsed(panel, collapsed);
            dashboardHomes.clear();
        }
        const hasResults = dashboards().length > 0;
        document.getElementById('map-container')?.classList.toggle('mobile-has-results', mobile.matches && hasResults);
        if (resultsHint) resultsHint.hidden = !mobile.matches || !hasResults || document.body.classList.contains('spray-table-view');
    }
    function openFilters() {
        setMenu(false, false); syncDock();
        document.body.classList.add('mobile-filters-open');
        if (filterPanel) filterPanel.hidden = false;
        filters.setAttribute('aria-expanded', 'true');
        document.getElementById('mobile-filter-close')?.focus({ preventScroll: true });
    }
    function setMenu(open, restoreFocus = true) {
        const active = mobile.matches && open;
        document.body.classList.toggle('mobile-menu-open', active);
        toggle.setAttribute('aria-expanded', String(active));
        toggle.setAttribute('aria-label', active ? 'Fechar menu' : 'Abrir menu');
        backdrop.hidden = !active;
        sidebar.inert = mobile.matches && !active;
        main.inert = active;
        if (active) close.focus({ preventScroll: true });
        else if (restoreFocus && mobile.matches) toggle.focus({ preventScroll: true });
    }
    toggle.addEventListener('click', () => {
        closeFilters();
        const scroll = sidebar.querySelector('.sidebar-content-scroll');
        if (scroll) scroll.scrollTop = 0;
        setMenu(true);
    });
    close.addEventListener('click', () => setMenu(false));
    backdrop.addEventListener('click', () => setMenu(false));
    fields?.addEventListener('click', () => {
        openFilters();
    });
    document.getElementById('harvest-field-select')?.addEventListener('change', () => {
        if (mobile.matches) { closeFilters(); filters.focus({ preventScroll: true }); }
    });
    document.getElementById('harvest-all')?.addEventListener('click', () => {
        if (mobile.matches) closeFilters();
    });
    document.getElementById('harvest-back')?.addEventListener('click', () => {
        if (mobile.matches) setMenu(false);
        const container = document.getElementById('map-container');
        if (container) { container.scrollTop = 0; container.scrollLeft = 0; }
    });
    sidebar.addEventListener('click', event => {
        const item = event.target.closest('.tab-btn, .sub-nav-item');
        if (mobile.matches && item && (!item.closest('.nav-group') || item.matches('.sub-nav-item') || !item.classList.contains('active'))) setMenu(false);
    }, true);
    function closeFilters() {
        document.body.classList.remove('mobile-filters-open');
        if (filterPanel) filterPanel.hidden = true;
        filters.setAttribute('aria-expanded', 'false');
    }
    window.addEventListener('geoportal:operation-change', () => {
        closeFilters();
        if (mobile.matches) setMenu(false);
        syncFilters();
    });
    filters.addEventListener('click', () => {
        if (document.body.classList.contains('mobile-filters-open')) closeFilters(); else openFilters();
    });
    document.getElementById('mobile-filter-close')?.addEventListener('click', () => { closeFilters(); filters.focus({ preventScroll: true }); });
    resultsHint?.addEventListener('click', () => {
        const target = dashboards()[0];
        if (target?.classList.contains('collapsed')) target.querySelector('.btn-toggle-dash')?.click();
        const container = document.getElementById('map-container');
        if (target && container) {
            const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12;
            container.scrollTop = Math.max(0, top);
        }
    });
    document.addEventListener('click', event => {
        if (filterPanel && !filterPanel.hidden && !filterPanel.contains(event.target) && !filters.contains(event.target)) closeFilters();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            if (document.body.classList.contains('mobile-menu-open')) setMenu(false);
            if (document.body.classList.contains('mobile-filters-open')) {
                closeFilters();
                filters.focus();
            }
        }
        if (event.key === 'Tab' && document.body.classList.contains('mobile-menu-open')) {
            const items = [...sidebar.querySelectorAll('button, select, input, a[href]')].filter(el => !el.disabled && el.getClientRects().length);
            const first = items[0], last = items.at(-1);
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });
    function syncFilters() {
        syncDock();
        const available = enabled(filterBar) || enabled(farmFilters) || enabled(harvestSection) || (aerialPanel && !aerialPanel.hidden);
        filters.hidden = !available;
        if (!available) closeFilters();
        if (fields) fields.hidden = true;
    }
    let frame;
    const observer = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(syncFilters); });
    for (const element of new Set([filterBar, farmFilters, harvestSection, aerialPanel, ...dashboardIds.map(id => document.getElementById(id))].filter(Boolean))) {
        observer.observe(element, { attributes: true, attributeFilter: ['class', 'hidden'] });
    }
    syncFilters();
    let viewportWasMobile = mobile.matches;
    function syncViewport() {
        if (mobile.matches === viewportWasMobile) return;
        viewportWasMobile = mobile.matches;
        setMenu(false, false);
        closeFilters();
        syncFilters();
        const container = document.getElementById('map-container');
        if (container) { container.scrollTop = 0; container.scrollLeft = 0; }
    }
    mobile.addEventListener('change', syncViewport);
    window.addEventListener('resize', syncViewport);
    setMenu(false, false);
    if (window.ResizeObserver && document.getElementById('map')) {
        new ResizeObserver(() => window.dispatchEvent(new Event('resize'))).observe(document.getElementById('map'));
    }
})();
