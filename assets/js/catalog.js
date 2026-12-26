/* ============================================================
   ASAP Food Trucks — client-side catalog filtering (static site)
   The page is pre-rendered with all matching vehicles; filters
   and search are applied instantly in the browser.
   ============================================================ */
(function () {
    'use strict';

    var form = document.getElementById('filtersForm');
    var results = document.getElementById('catalogResults');
    if (!form || !results) return;

    var all = Array.isArray(window.CATALOG_TRUCKS) ? window.CATALOG_TRUCKS : [];
    var baseCategory = results.getAttribute('data-category') || '';

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function money(v) { return '$' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
    function opt(url) {
        if (window.ASAPCloudinary && url) return window.ASAPCloudinary.optimize(url, 640);
        return url || '/assets/img/hero/truck1.webp';
    }
    function titleCase(s) {
        s = String(s || '');
        return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
    }
    function condLabel(v) {
        if (v === 'new') return 'New build';
        if (v === 'used') return 'Pre-owned';
        if (v === 'custom') return 'Custom';
        return titleCase(v);
    }
    function usageLabel(v) { return v === 'rent' ? 'For rent' : 'For sale'; }
    function statusLabel(v) {
        if (v === 'available') return 'Available';
        if (v === 'rented') return 'Rented';
        if (v === 'sold') return 'Sold';
        return titleCase(v);
    }

    function cardHtml(t, priority) {
        var img = opt((t.images && t.images.length) ? t.images[0] : '');
        var href = '/' + t.category + '/' + t.slug;
        var specs = t.specs || {};
        var meta = '<span>' + esc(condLabel(t.condition)) + '</span><span>' + esc(usageLabel(t.usage)) + '</span>' +
            (specs.length ? '<span>' + esc(specs.length) + '</span>' : '');
        var specsLine = '';
        if (specs.width || specs.height) {
            specsLine = '<p class="truck-card__specs">' +
                (specs.width ? esc(specs.width) + ' wide' : '') +
                (specs.width && specs.height ? ' · ' : '') +
                (specs.height ? esc(specs.height) + ' high' : '') + '</p>';
        } else if (t.description) {
            var d = String(t.description).replace(/<[^>]*>/g, '');
            specsLine = '<p class="truck-card__specs">' + esc(d.length > 70 ? d.slice(0, 67) + '…' : d) + '</p>';
        }
        return '<article class="truck-card">' +
            '<a class="truck-card__media" href="' + esc(href) + '">' +
            '<img src="' + esc(img) + '" alt="' + esc(t.title) + '" width="640" height="480" ' +
            (priority ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"') + ' decoding="async">' +
            '<span class="truck-card__badge' + (t.status === 'available' ? ' truck-card__badge--available' : '') + '">' + esc(statusLabel(t.status)) + '</span>' +
            '<span class="truck-card__cat">' + (t.category === 'trailer' ? 'Food trailer' : 'Food truck') + '</span>' +
            '</a>' +
            '<div class="truck-card__body">' +
            '<div class="truck-card__meta">' + meta + '</div>' +
            '<h3 class="truck-card__title"><a href="' + esc(href) + '">' + esc(t.title) + '</a></h3>' +
            specsLine +
            '<div class="truck-card__foot">' +
            '<span class="truck-card__price">' + esc(money(t.price)) + (t.usage === 'rent' ? ' <small>/ month</small>' : '') + '</span>' +
            '<span class="truck-card__arrow" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6" /></svg></span>' +
            '</div></div></article>';
    }

    function fieldValue(name) {
        var els = form.querySelectorAll('[name="' + name + '"]');
        if (!els.length) return '';
        if (els[0].type === 'radio') {
            var checked = form.querySelector('[name="' + name + '"]:checked');
            return checked ? checked.value : '';
        }
        return String(els[0].value || '').trim();
    }

    function getFilters() {
        var f = {};
        var cat = baseCategory || fieldValue('category');
        if (cat) f.category = cat;
        var cond = fieldValue('condition');
        if (cond) f.condition = cond;
        var usage = fieldValue('usage');
        if (usage) f.usage = usage;
        var min = fieldValue('min_price');
        if (min) f.min_price = min;
        var max = fieldValue('max_price');
        if (max) f.max_price = max;
        var search = fieldValue('search');
        if (search) f.search = search;
        return f;
    }

    function matches(t, f) {
        if (f.category && t.category !== f.category) return false;
        if (f.condition && t.condition !== f.condition) return false;
        if (f.usage && t.usage !== f.usage) return false;
        if (f.min_price && Number(t.price || 0) < Number(f.min_price)) return false;
        if (f.max_price && Number(t.price || 0) > Number(f.max_price)) return false;
        if (f.search) {
            var q = f.search.toLowerCase();
            var hay = ((t.title || '') + ' ' + (t.description || '')).toLowerCase();
            if (hay.indexOf(q) === -1) return false;
        }
        return true;
    }

    function activeFiltersHtml(f) {
        var parts = [];
        if (f.category) parts.push('<span class="active-filter">' + (f.category === 'truck' ? 'Food trucks' : 'Food trailers') + '</span>');
        if (f.condition) parts.push('<span class="active-filter">' + esc(titleCase(f.condition)) + '</span>');
        if (f.usage) parts.push('<span class="active-filter">' + (f.usage === 'rent' ? 'For rent' : 'For sale') + '</span>');
        if (f.min_price) parts.push('<span class="active-filter">Min ' + esc(money(f.min_price)) + '</span>');
        if (f.max_price) parts.push('<span class="active-filter">Max ' + esc(money(f.max_price)) + '</span>');
        if (f.search) parts.push('<span class="active-filter">“' + esc(f.search) + '”</span>');
        if (!parts.length) return '';
        parts.push('<a class="active-filter" href="' + esc(location.pathname) + '">Clear all ×</a>');
        return '<div class="active-filters">' + parts.join('') + '</div>';
    }

    function render(f, pushUrl) {
        var list = all.filter(function (t) { return matches(t, f); });

        // Counters
        document.querySelectorAll('.catalog-count').forEach(function (el) {
            el.innerHTML = '<strong>' + list.length + '</strong> ' + (list.length === 1 ? 'unit' : 'units') + ' found';
        });
        var heroCount = document.querySelector('.page-hero__count');
        if (heroCount) heroCount.textContent = String(list.length);

        // Active filter chips
        var oldChips = results.querySelector('.active-filters');
        if (oldChips) oldChips.remove();
        var chips = activeFiltersHtml(f);
        if (chips) {
            var toolbar = results.querySelector('.catalog-toolbar');
            if (toolbar) toolbar.insertAdjacentHTML('afterend', chips);
        }

        // Grid
        var grid = results.querySelector('.truck-grid');
        if (list.length) {
            if (!grid) {
                grid = document.createElement('div');
                grid.className = 'truck-grid';
                results.appendChild(grid);
            }
            grid.innerHTML = list.map(function (t, i) { return cardHtml(t, i === 0); }).join('');
            var empty = results.querySelector('#catalogEmpty');
            if (empty) empty.remove();
        } else {
            if (grid) grid.innerHTML = '';
            if (!results.querySelector('#catalogEmpty')) {
                var div = document.createElement('div');
                div.className = 'empty-state';
                div.id = 'catalogEmpty';
                div.innerHTML = '<h2>Nothing matches those filters</h2>' +
                    '<p>Try widening the budget or clearing a filter. New units are added weekly.</p>' +
                    '<a class="btn btn--primary" href="' + esc(location.pathname) + '"><span>Clear filters</span>' +
                    '<span class="btn__icon" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6" /></svg></span></a>';
                results.appendChild(div);
            }
        }

        if (pushUrl) {
            var qs = new URLSearchParams();
            Object.keys(f).forEach(function (k) { qs.set(k, f[k]); });
            var q = qs.toString();
            try { history.replaceState(null, '', location.pathname + (q ? '?' + q : '')); } catch (e) { }
        }

        // Close mobile filters drawer
        var panel = document.getElementById('filtersPanel');
        if (panel && panel.classList.contains('is-open')) {
            panel.classList.remove('is-open');
            var scrim = document.getElementById('filtersScrim');
            if (scrim) scrim.hidden = true;
            document.body.classList.remove('menu-open');
            var toggle = document.querySelector('[data-filters-toggle]');
            if (toggle) toggle.setAttribute('aria-expanded', 'false');
        }
    }

    form.addEventListener('submit', function (e) {
        e.preventDefault();
        render(getFilters(), true);
    });

    // Apply filters already present in the URL (shared links, back/forward)
    var params = new URLSearchParams(location.search);
    var keys = ['category', 'condition', 'usage', 'min_price', 'max_price', 'search'];
    var hasAny = keys.some(function (k) { return params.get(k); });
    if (hasAny) {
        var f = {};
        keys.forEach(function (k) { if (params.get(k)) f[k] = params.get(k); });
        if (baseCategory) f.category = baseCategory;
        render(f, false);
    }
})();
