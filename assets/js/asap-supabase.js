/* ============================================================
   ASAP Food Trucks — Supabase public helper (static site)
   - lazy-loads supabase-js (keeps PageSpeed / LCP fast)
   - analytics tracking, lead submission, edge function calls
   ============================================================ */
window.ASAP = (function () {
    'use strict';

    var sb = null;
    var sbPromise = null;

    function cfg() { return window.ASAP_CONFIG || {}; }

    function loadScript(src) {
        return new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = resolve;
            s.onerror = function () { reject(new Error('Failed to load ' + src)); };
            document.head.appendChild(s);
        });
    }

    function ensureSupabase() {
        if (sb) return Promise.resolve(sb);
        if (!sbPromise) {
            sbPromise = (async function () {
                if (!window.supabase || !window.supabase.createClient) {
                    await loadScript('/assets/js/vendor/supabase.min.js');
                }
                var c = cfg();
                if (!c.supabaseUrl || !c.supabaseAnonKey) {
                    throw new Error('Supabase non configuré');
                }
                sb = window.supabase.createClient(c.supabaseUrl, c.supabaseAnonKey, {
                    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
                });
                return sb;
            })().catch(function (err) {
                sbPromise = null;
                throw err;
            });
        }
        return sbPromise;
    }

    async function callFunction(name, body, accessToken) {
        var c = cfg();
        var headers = {
            'Content-Type': 'application/json',
            'apikey': c.supabaseAnonKey
        };
        headers['Authorization'] = 'Bearer ' + (accessToken || c.supabaseAnonKey);
        var res = await fetch((c.functionsUrl || (c.supabaseUrl + '/functions/v1')) + '/' + name, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(body || {})
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok && data.ok !== false) {
            throw new Error(data.error || data.reason || ('HTTP ' + res.status));
        }
        return data;
    }

    /* ── Analytics ─────────────────────────────────────────── */
    var trackedPageView = false;

    async function track(eventType, data) {
        try {
            var client = await ensureSupabase();
            var payload = Object.assign({}, data || {});
            await client.rpc('track_event', {
                p_event_type: eventType || '',
                p_page: location.pathname,
                p_data: payload
            });
        } catch (e) { /* analytics must never break the page */ }
    }

    function detectSource() {
        var ref = '';
        try { ref = document.referrer || ''; } catch (e) { }
        if (!ref) return 'direct';
        var low = ref.toLowerCase();
        if (low.indexOf('google.') !== -1) return 'google';
        if (low.indexOf('facebook.') !== -1) return 'facebook';
        return 'referral';
    }

    function trackPageView() {
        if (trackedPageView) return;
        if (location.pathname.indexOf('/admin') === 0) return;
        trackedPageView = true;
        var isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '');
        track('page_view', {
            page_path: location.pathname,
            device_type: isMobile ? 'mobile' : 'desktop',
            source: detectSource(),
            location_city: (cfg().business && cfg().business.city) || 'Houston'
        });
    }

    if (typeof window !== 'undefined') {
        window.asapTrack = function (eventType, data) {
            track(eventType || 'click', Object.assign({ page_path: location.pathname }, data || {}));
        };
        // Defer tracking until the page is idle so it never competes with LCP.
        window.addEventListener('load', function () {
            var run = function () { setTimeout(trackPageView, 600); };
            if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 3000 });
            else run();
        });
    }

    /* ── Leads ─────────────────────────────────────────────── */
    function uuid() {
        if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0;
            var v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    async function submitLead(form) {
        var fd = new FormData(form);
        var g = function (k) { return String(fd.get(k) || '').trim(); };
        var name = g('customer_name') || g('name');
        var email = g('email');
        var leadId = uuid();

        if (!name) throw new Error('Merci d’indiquer votre nom.');
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
            throw new Error('Merci d’indiquer un email valide.');
        }

        var client = await ensureSupabase();
        var res = await client.rpc('submit_lead', {
            p_name: name,
            p_email: email,
            p_phone: g('phone'),
            p_truck_id: g('truck_id'),
            p_message: g('message'),
            p_source: g('source') || 'website',
            p_interest: g('interest'),
            p_lead_id: leadId
        });
        if (res.error) {
            var msg = String(res.error.message || '');
            if (msg.indexOf('rate_limited') !== -1) {
                throw new Error('Trop de demandes envoyées. Merci de réessayer dans quelques minutes.');
            }
            if (msg.indexOf('invalid_email') !== -1) throw new Error('Email invalide.');
            throw new Error('Impossible d’envoyer votre demande pour le moment.');
        }
        var id = (res.data && res.data.id) || leadId;

        // Notify admin devices (best effort, never blocks the form).
        callFunction('push-notify', { lead_id: id }).catch(function () { });
        return { ok: true, id: id };
    }

    return {
        cfg: cfg,
        ensureSupabase: ensureSupabase,
        callFunction: callFunction,
        track: track,
        trackPageView: trackPageView,
        submitLead: submitLead,
        uuid: uuid
    };
})();
