/* ============================================================
   ASAP Food Trucks — public interactions
   Vanilla JS, no dependencies. Safe on every page.
   ============================================================ */
(function () {
    'use strict';

    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function $(sel, root) { return (root || document).querySelector(sel); }
    function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

    /* ── Sticky header shadow ─────────────────────────────── */
    var header = $('#siteHeader');
    if (header) {
        var onScroll = function () {
            header.classList.toggle('is-scrolled', window.scrollY > 8);
        };
        onScroll();
        window.addEventListener('scroll', onScroll, { passive: true });
    }

    /* ── Mobile menu ──────────────────────────────────────── */
    var menu = $('#mobileMenu');
    var burger = $('#burger');
    var scrim = $('#menuScrim');
    var menuClose = $('#menuClose');

    function openMenu() {
        if (!menu) return;
        menu.classList.add('is-open');
        menu.setAttribute('aria-hidden', 'false');
        menu.removeAttribute('inert');
        if (scrim) scrim.hidden = false;
        if (burger) burger.setAttribute('aria-expanded', 'true');
        document.body.classList.add('menu-open');
        var first = $('a, button', menu);
        if (first) setTimeout(function () { first.focus(); }, 120);
    }

    function closeMenu() {
        if (!menu) return;
        menu.classList.remove('is-open');
        menu.setAttribute('aria-hidden', 'true');
        menu.setAttribute('inert', '');
        if (scrim) scrim.hidden = true;
        if (burger) {
            burger.setAttribute('aria-expanded', 'false');
            burger.focus();
        }
        document.body.classList.remove('menu-open');
    }

    if (burger) burger.addEventListener('click', openMenu);
    if (menuClose) menuClose.addEventListener('click', closeMenu);
    if (scrim) scrim.addEventListener('click', closeMenu);
    $$('a', menu || document.createElement('div')).forEach(function (link) {
        link.addEventListener('click', closeMenu);
    });

    /* ── Filters drawer (catalog mobile) ──────────────────── */
    var filters = $('#filtersPanel');
    var filtersToggle = $('[data-filters-toggle]');
    var filtersClose = $('[data-filters-close]');
    var filtersScrim = $('#filtersScrim');

    function openFilters() {
        if (!filters) return;
        filters.classList.add('is-open');
        if (filtersScrim) filtersScrim.hidden = false;
        document.body.classList.add('menu-open');
        if (filtersToggle) filtersToggle.setAttribute('aria-expanded', 'true');
        var first = $('input, select, button', filters);
        if (first) setTimeout(function () { first.focus(); }, 120);
    }

    function closeFilters() {
        if (!filters) return;
        filters.classList.remove('is-open');
        if (filtersScrim) filtersScrim.hidden = true;
        document.body.classList.remove('menu-open');
        if (filtersToggle) {
            filtersToggle.setAttribute('aria-expanded', 'false');
            filtersToggle.focus();
        }
    }

    if (filtersToggle) filtersToggle.addEventListener('click', openFilters);
    if (filtersClose) filtersClose.addEventListener('click', closeFilters);
    if (filtersScrim) filtersScrim.addEventListener('click', closeFilters);
    if (filters) {
        $$('input[type="radio"], input[type="checkbox"]', filters).forEach(function (input) {
            input.addEventListener('change', function () {
                var form = input.form;
                if (!form) return;
                if (form.requestSubmit) form.requestSubmit();
                else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            });
        });
    }

    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        if (menu && menu.classList.contains('is-open')) closeMenu();
        if (filters && filters.classList.contains('is-open')) closeFilters();
        if (lightbox && lightbox.classList.contains('is-open')) closeLightbox();
    });

    /* ── Hero slider ──────────────────────────────────────── */
    var slider = $('.hero-slider');
    if (slider) {
        var slides = $$('.hero-slide', slider);
        var dots = $$('[data-slide-to]', slider);
        var current = Math.max(0, slides.findIndex(function (s) { return s.classList.contains('is-active'); }));
        var timer = null;
        var interval = 6000;

        function goTo(index) {
            if (!slides.length) return;
            current = (index + slides.length) % slides.length;
            slides.forEach(function (slide, i) {
                slide.classList.toggle('is-active', i === current);
                slide.setAttribute('aria-hidden', i === current ? 'false' : 'true');
            });
            dots.forEach(function (dot, i) {
                dot.classList.toggle('is-active', i === current);
                dot.setAttribute('aria-selected', i === current ? 'true' : 'false');
            });
        }

        function start() {
            if (reduceMotion || slides.length < 2) return;
            stop();
            timer = setInterval(function () { goTo(current + 1); }, interval);
        }

        function stop() {
            if (timer) { clearInterval(timer); timer = null; }
        }

        dots.forEach(function (dot, i) {
            dot.addEventListener('click', function () { goTo(i); start(); });
        });

        slider.addEventListener('mouseenter', stop);
        slider.addEventListener('mouseleave', start);
        slider.addEventListener('focusin', stop);
        slider.addEventListener('focusout', start);
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) stop(); else start();
        });

        goTo(current);
        start();
    }

    /* ── Reveal on scroll ─────────────────────────────────── */
    var revealItems = $$('[data-reveal]');
    if (revealItems.length) {
        if (reduceMotion || !('IntersectionObserver' in window)) {
            revealItems.forEach(function (el) { el.classList.add('is-visible'); });
        } else {
            var observer = new IntersectionObserver(function (entries) {
                entries.forEach(function (entry) {
                    if (entry.isIntersecting) {
                        entry.target.classList.add('is-visible');
                        observer.unobserve(entry.target);
                    }
                });
            }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
            revealItems.forEach(function (el) { observer.observe(el); });
        }
    }

    /* ── Gallery thumbs (detail page) ─────────────────────── */
    var galleryMain = $('#galleryMain');
    if (galleryMain) {
        $$('[data-gallery-src]').forEach(function (thumb) {
            thumb.addEventListener('click', function () {
                var src = thumb.getAttribute('data-gallery-src');
                if (!src) return;
                galleryMain.src = src;
                galleryMain.removeAttribute('srcset');
                $$('[data-gallery-src]').forEach(function (t) {
                    t.classList.toggle('is-active', t === thumb);
                    t.setAttribute('aria-current', t === thumb ? 'true' : 'false');
                });
            });
        });
    }

    /* ── Lightbox (testimonials) ──────────────────────────── */
    var lightbox = null;
    var lightboxImg = null;

    function buildLightbox() {
        lightbox = document.createElement('div');
        lightbox.className = 'lightbox';
        lightbox.setAttribute('role', 'dialog');
        lightbox.setAttribute('aria-modal', 'true');
        lightbox.setAttribute('aria-label', 'Image preview');
        lightbox.innerHTML =
            '<button class="lightbox__close" type="button" aria-label="Close preview">' +
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>' +
            '</button><img alt="">';
        document.body.appendChild(lightbox);
        lightboxImg = $('img', lightbox);

        lightbox.addEventListener('click', function (e) {
            if (e.target === lightbox) closeLightbox();
        });
        $('.lightbox__close', lightbox).addEventListener('click', closeLightbox);
    }

    function openLightbox(src, alt) {
        if (!src) return;
        if (!lightbox) buildLightbox();
        lightboxImg.src = src;
        lightboxImg.alt = alt || 'Customer photo';
        lightbox.classList.add('is-open');
        document.body.style.overflow = 'hidden';
        $('.lightbox__close', lightbox).focus();
    }

    function closeLightbox() {
        if (!lightbox) return;
        lightbox.classList.remove('is-open');
        lightboxImg.src = '';
        document.body.style.overflow = '';
    }

    $$('[data-lightbox], .masonry__item[href]').forEach(function (link) {
        link.addEventListener('click', function (e) {
            var img = $('img', link);
            var src = link.getAttribute('data-lightbox') || (img && (img.currentSrc || img.src)) || link.getAttribute('href');
            if (!src) return;
            e.preventDefault();
            openLightbox(src, img ? img.alt : '');
        });
    });

    /* ── Quote modal ──────────────────────────────────────── */
    var quoteModal = $('#quoteModal');
    var lastFocused = null;

    function openQuote(trigger) {
        if (!quoteModal) return;
        lastFocused = trigger || document.activeElement;
        var title = trigger && trigger.getAttribute('data-truck-title');
        var id = trigger && trigger.getAttribute('data-truck-id');
        var heading = $('[data-quote-truck]', quoteModal);
        var hidden = $('input[name="truck_id"]', quoteModal);
        var message = $('textarea[name="message"]', quoteModal);
        if (heading) heading.textContent = title ? 'Ask about ' + title : '';
        if (hidden) hidden.value = id || '';
        if (message && !message.value && title) {
            message.value = 'Hi, I would like more information about ' + title + '.';
        }
        if (typeof quoteModal.showModal === 'function') quoteModal.showModal();
        else quoteModal.setAttribute('open', '');
        document.body.style.overflow = 'hidden';
        var first = $('input:not([type="hidden"]), select, textarea', quoteModal);
        if (first) setTimeout(function () { first.focus(); }, 60);
    }

    function closeQuote() {
        if (!quoteModal) return;
        if (typeof quoteModal.close === 'function') quoteModal.close();
        else quoteModal.removeAttribute('open');
        document.body.style.overflow = '';
        if (lastFocused && lastFocused.focus) lastFocused.focus();
    }

    $$('[data-open-quote]').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
            if (!quoteModal) return;
            e.preventDefault();
            openQuote(btn);
        });
    });

    if (quoteModal) {
        $$('[data-close-quote]', quoteModal).forEach(function (btn) {
            btn.addEventListener('click', closeQuote);
        });
        quoteModal.addEventListener('click', function (e) {
            if (e.target === quoteModal) closeQuote();
        });
        quoteModal.addEventListener('close', function () {
            document.body.style.overflow = '';
        });
    }

    /* ── Lead forms (modal + contact page) ────────────────── */
    function setStatus(form, message, type) {
        var box = $('.form-status', form);
        if (!box) return;
        box.textContent = message;
        box.classList.remove('is-success', 'is-error');
        if (type) box.classList.add('is-' + type);
    }

    $$('form[data-lead-form]').forEach(function (form) {
        form.addEventListener('submit', function (e) {
            e.preventDefault();
            var submit = $('[type="submit"]', form);
            var original = submit ? submit.innerHTML : '';
            if (submit) {
                submit.disabled = true;
                submit.innerHTML = '<span>Sending…</span>';
            }
            setStatus(form, '', null);

            window.ASAP.submitLead(form).then(function () {
                setStatus(form, 'Thanks — your request is in. We reply within one business day.', 'success');
                if (window.asapTrack) window.asapTrack('lead_submit', { source: form.getAttribute('data-source') || 'website' });
                form.reset();
                if (form.closest('dialog')) {
                    setTimeout(closeQuote, 1800);
                }
            }).catch(function (err) {
                setStatus(form, (err && err.message) ? err.message : 'Something went wrong. Call us or email directly — we are on it.', 'error');
            }).finally(function () {
                if (submit) {
                    submit.disabled = false;
                    submit.innerHTML = original;
                }
            });
        });
    });

    /* ── Copy link ────────────────────────────────────────── */
    $$('[data-copy-link]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            var url = window.location.href.split('#')[0];
            var done = function () {
                var label = btn.getAttribute('data-copy-label') || 'Link copied';
                btn.setAttribute('aria-label', label);
                btn.classList.add('is-copied');
                if (btn.hasAttribute('data-copy-text')) btn.textContent = label;
                setTimeout(function () {
                    btn.classList.remove('is-copied');
                    if (btn.hasAttribute('data-copy-text')) btn.textContent = 'Share';
                }, 1800);
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(done).catch(function () {});
            } else {
                var input = document.createElement('input');
                input.value = url;
                document.body.appendChild(input);
                input.select();
                try { document.execCommand('copy'); done(); } catch (err) {}
                document.body.removeChild(input);
            }
        });
    });

    /* ── Track outbound clicks ────────────────────────────── */
    $$('[data-track]').forEach(function (el) {
        el.addEventListener('click', function () {
            if (window.asapTrack) window.asapTrack('click', { label: el.getAttribute('data-track') });
        });
    });

    /* ── Increment vehicle views (detail page) ────────────── */
    var viewEl = document.querySelector('[data-truck-view-id]');
    if (viewEl && window.ASAP) {
        var truckId = viewEl.getAttribute('data-truck-view-id');
        window.ASAP.ensureSupabase().then(function (sb) {
            return sb.rpc('increment_truck_views', { p_truck_id: truckId });
        }).catch(function () { });
    }
})();
