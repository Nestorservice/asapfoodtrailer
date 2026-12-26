/* ═══════════════════════════════════════════════════════════════
   ASAP FOOD TRUCKS — ADMIN GLOBAL (GitHub Pages + Supabase)
   Auth guard, App Badging, Web Push, Sound Notifications, Unread poll
   ═══════════════════════════════════════════════════════════════ */

window.AdminGlobal = (function () {
    let sb = null;
    let currentUnread = 0;
    let audioCtx = null;
    let notifSound = null;
    let isMuted = false;
    let pollTimer = null;

    let _resolveReady, _rejectReady;
    const ready = new Promise(function (resolve, reject) {
        _resolveReady = resolve;
        _rejectReady = reject;
    });

    const cfg = function () { return window.ASAP_CONFIG || {}; };

    try {
        notifSound = new Audio('/assets/audio/notification.wav');
        notifSound.preload = 'auto';
    } catch (e) { }

    /* ─── Sound ─────────────────────────────────────────────── */

    function unlockAudio() {
        if (notifSound) {
            notifSound.play().then(function () {
                notifSound.pause();
                notifSound.currentTime = 0;
            }).catch(function () { });
        }
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (AC && !audioCtx) {
                audioCtx = new AC();
                if (audioCtx.state === 'suspended') audioCtx.resume();
            }
        } catch (e) { }
        document.removeEventListener('click', unlockAudio);
        document.removeEventListener('touchstart', unlockAudio);
    }
    document.addEventListener('click', unlockAudio, { once: true });
    document.addEventListener('touchstart', unlockAudio, { once: true });

    function toggleMute() {
        isMuted = !isMuted;
        return isMuted;
    }

    function playSound() {
        if (isMuted) return;
        if (notifSound) {
            notifSound.currentTime = 0;
            const p = notifSound.play();
            if (p && typeof p.then === 'function') {
                p.catch(function () { playSynthesizedChime(); });
                return;
            }
        }
        playSynthesizedChime();
    }

    function playSynthesizedChime() {
        if (isMuted) return;
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            const ctx = audioCtx || new AC();
            if (ctx.state === 'suspended') ctx.resume();
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(587.33, now);
            osc.frequency.setValueAtTime(880.00, now + 0.12);
            gain.gain.setValueAtTime(0, now);
            gain.gain.linearRampToValueAtTime(0.35, now + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.5);
        } catch (e) { }
    }

    /* ─── Toast ─────────────────────────────────────────────── */

    function showToast(msg, type) {
        type = type || 'info';
        let toast = document.getElementById('asapToast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'asapToast';
            toast.className = 'asap-toast';
            document.body.appendChild(toast);
        }
        toast.textContent = msg;
        toast.className = 'asap-toast show' + (type === 'success' ? ' success' : type === 'error' ? ' error' : '');
        setTimeout(function () { toast.classList.remove('show'); }, 3500);
    }

    /* ─── App icon badge + nav badge + title ────────────────── */

    function updateBadge(count) {
        currentUnread = Math.max(0, Number(count) || 0);

        if ('setAppBadge' in navigator) {
            if (currentUnread > 0) navigator.setAppBadge(currentUnread).catch(function () { });
            else navigator.clearAppBadge().catch(function () { });
        } else if ('setExperimentalAppBadge' in navigator) {
            if (currentUnread > 0) navigator.setExperimentalAppBadge(currentUnread).catch(function () { });
            else navigator.clearExperimentalAppBadge().catch(function () { });
        }

        document.querySelectorAll('#mobileNavChatBadge, .mobile-nav-badge').forEach(function (b) {
            if (currentUnread > 0) {
                b.textContent = currentUnread > 99 ? '99+' : currentUnread;
                b.style.display = 'inline-flex';
            } else {
                b.style.display = 'none';
            }
        });

        const cleanTitle = document.title.replace(/^\(\d+\)\s*/, '');
        document.title = currentUnread > 0 ? `(${currentUnread}) ${cleanTitle}` : cleanTitle;
    }

    /* ─── Supabase helpers ──────────────────────────────────── */

    async function getAccessToken() {
        if (!sb) return null;
        try {
            const s = await sb.auth.getSession();
            return s && s.data && s.data.session ? s.data.session.access_token : null;
        } catch (e) { return null; }
    }

    async function callAdminFunction(name, body) {
        const token = await getAccessToken();
        if (!token) throw new Error('not_authenticated');
        return window.ASAP.callFunction(name, body || {}, token);
    }

    async function triggerRebuild() {
        try {
            const token = await getAccessToken();
            if (!token) return { ok: false };
            return await window.ASAP.callFunction('rebuild-site', {}, token);
        } catch (e) {
            return { ok: false, reason: e && e.message ? e.message : 'error' };
        }
    }

    async function signOut() {
        try { if (sb) await sb.auth.signOut(); } catch (e) { }
        window.location.replace('/admin');
    }

    /* ─── Web Push ──────────────────────────────────────────── */

    function pushSupported() {
        return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
    }

    function urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - base64String.length % 4) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const rawData = atob(base64);
        const output = new Uint8Array(rawData.length);
        for (let i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i);
        return output;
    }

    async function getPushState() {
        if (!pushSupported()) return 'unsupported';
        if (Notification.permission === 'denied') return 'denied';
        try {
            const reg = await navigator.serviceWorker.getRegistration('/');
            const sub = reg ? await reg.pushManager.getSubscription() : null;
            if (sub) return 'subscribed';
        } catch (e) { }
        return Notification.permission === 'granted' ? 'granted' : 'default';
    }

    async function enablePush() {
        if (!pushSupported()) return { ok: false, reason: 'unsupported' };
        try {
            let permission = Notification.permission;
            if (permission === 'default') permission = await Notification.requestPermission();
            if (permission !== 'granted') return { ok: false, reason: permission };

            const reg = await navigator.serviceWorker.ready;
            const publicKey = cfg().vapidPublicKey;
            if (!publicKey) return { ok: false, reason: 'vapid_unavailable' };
            const appKey = urlBase64ToUint8Array(publicKey);

            let sub = await reg.pushManager.getSubscription();
            if (sub) {
                try {
                    const existingKey = sub.options && sub.options.applicationServerKey
                        ? new Uint8Array(sub.options.applicationServerKey) : null;
                    let same = !!existingKey && existingKey.length === appKey.length;
                    if (same) {
                        for (let i = 0; i < appKey.length; i++) {
                            if (existingKey[i] !== appKey[i]) { same = false; break; }
                        }
                    }
                    if (!same) {
                        await sub.unsubscribe();
                        sub = null;
                    }
                } catch (e) {
                    try { await sub.unsubscribe(); } catch (e2) { }
                    sub = null;
                }
            }

            if (!sub) {
                sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
            }

            const json = sub.toJSON();
            const keys = json.keys || {};
            if (!sb) sb = await window.ASAP.ensureSupabase();
            const res = await sb.from('push_subscriptions').upsert({
                endpoint: json.endpoint,
                p256dh: keys.p256dh,
                auth: keys.auth,
                user_type: 'admin'
            }, { onConflict: 'endpoint' });
            if (res.error) {
                console.error('[PWA] Push save failed:', res.error);
                return { ok: false, reason: 'save_failed' };
            }
            hidePrompt();
            return { ok: true };
        } catch (e) {
            console.error('[PWA] Push setup failed:', e);
            return { ok: false, reason: e && e.name ? e.name : 'error' };
        }
    }

    async function disablePush() {
        try {
            const reg = await navigator.serviceWorker.getRegistration('/');
            const sub = reg ? await reg.pushManager.getSubscription() : null;
            if (!sub) return { ok: true };
            const endpoint = sub.endpoint;
            await sub.unsubscribe();
            if (!sb) sb = await window.ASAP.ensureSupabase();
            await sb.from('push_subscriptions').delete().eq('endpoint', endpoint);
            return { ok: true };
        } catch (e) {
            return { ok: false, reason: 'error' };
        }
    }

    async function testPush() {
        try {
            return await callAdminFunction('push-notify', { test: true });
        } catch (e) {
            return { ok: false, reason: e && e.message ? e.message : 'network' };
        }
    }

    async function syncPush() {
        if (!pushSupported() || Notification.permission !== 'granted') return;
        const state = await getPushState();
        if (state === 'granted') await enablePush();
    }

    /* ─── "Enable notifications" prompt ─────────────────────── */

    const PROMPT_KEY = 'asap_notif_prompt_dismissed_at';
    const PROMPT_COOLDOWN = 7 * 24 * 60 * 60 * 1000;

    function promptDismissed() {
        try {
            const at = Number(localStorage.getItem(PROMPT_KEY) || 0);
            return at && (Date.now() - at) < PROMPT_COOLDOWN;
        } catch (e) { return false; }
    }

    function hidePrompt() {
        const el = document.getElementById('asapNotifPrompt');
        if (el) el.remove();
    }

    function dismissPrompt() {
        try { localStorage.setItem(PROMPT_KEY, String(Date.now())); } catch (e) { }
        hidePrompt();
    }

    function ensurePromptStyles() {
        if (document.getElementById('asapNotifPromptStyles')) return;
        const style = document.createElement('style');
        style.id = 'asapNotifPromptStyles';
        style.textContent = `
            #asapNotifPrompt{position:fixed;z-index:100000;left:50%;transform:translateX(-50%) translateY(120%);
                bottom:calc(92px + env(safe-area-inset-bottom,0px));width:min(420px,calc(100vw - 24px));
                display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:18px;
                background:rgba(12,12,14,.94);color:#fff;border:1px solid rgba(255,255,255,.12);
                box-shadow:0 18px 50px rgba(0,0,0,.45);backdrop-filter:blur(20px) saturate(160%);
                font-family:'Inter',system-ui,sans-serif;transition:transform .35s cubic-bezier(.2,.8,.2,1),opacity .35s;
                opacity:0}
            #asapNotifPrompt.show{transform:translateX(-50%) translateY(0);opacity:1}
            #asapNotifPrompt .anp-icon{width:36px;height:36px;border-radius:11px;flex:0 0 auto;
                background:rgba(255,106,0,.16);color:#ff8a3d;display:grid;place-items:center;font-size:1.1rem}
            #asapNotifPrompt .anp-text{flex:1;min-width:0;font-size:.78rem;line-height:1.35;
                color:rgba(255,255,255,.72)}
            #asapNotifPrompt .anp-text strong{display:block;color:#fff;font-size:.84rem;margin-bottom:2px}
            #asapNotifPrompt button{border:0;cursor:pointer;font-family:inherit;font-weight:700}
            #asapNotifPrompt .anp-enable{background:#ff6a00;color:#0c0c0e;border-radius:999px;
                padding:8px 14px;font-size:.76rem;white-space:nowrap}
            #asapNotifPrompt .anp-later{background:transparent;color:rgba(255,255,255,.5);
                padding:8px 4px;font-size:.72rem}
            @media(min-width:992px){#asapNotifPrompt{bottom:22px}}
            @media(prefers-reduced-motion:reduce){#asapNotifPrompt{transition:none}}
        `;
        document.head.appendChild(style);
    }

    function showPrompt() {
        if (document.getElementById('asapNotifPrompt')) return;
        ensurePromptStyles();
        const el = document.createElement('div');
        el.id = 'asapNotifPrompt';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-label', 'Enable push notifications');
        el.innerHTML = `
            <span class="anp-icon" aria-hidden="true">🔔</span>
            <span class="anp-text"><strong>Notifications</strong>Get alerts for new messages and quote requests, even when the app is closed.</span>
            <button type="button" class="anp-enable">Enable</button>
            <button type="button" class="anp-later" aria-label="Not now">Later</button>
        `;
        document.body.appendChild(el);
        requestAnimationFrame(function () { el.classList.add('show'); });

        el.querySelector('.anp-enable').addEventListener('click', async function () {
            const btn = el.querySelector('.anp-enable');
            btn.disabled = true;
            btn.textContent = '…';
            const result = await enablePush();
            if (result.ok) {
                showToast('Notifications enabled.', 'success');
            } else if (result.reason === 'denied') {
                showToast('Notifications are blocked in your browser settings.', 'error');
                dismissPrompt();
            } else {
                btn.disabled = false;
                btn.textContent = 'Enable';
                showToast('Could not enable notifications. Try again.', 'error');
            }
        });
        el.querySelector('.anp-later').addEventListener('click', dismissPrompt);
    }

    async function maybeShowPrompt() {
        if (!pushSupported() || promptDismissed()) return;
        if (Notification.permission !== 'default') return;
        const state = await getPushState();
        if (state === 'default') showPrompt();
    }

    /* ─── Service worker registration ───────────────────────── */

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('/sw.js').then(function (reg) {
                reg.update();
                syncPush();
                maybeShowPrompt();
            }).catch(function (err) {
                console.log('[PWA] Service worker registration error:', err);
            });
        });
    }

    /* ─── Unread polling ────────────────────────────────────── */

    async function pollUnread() {
        if (!sb) return;
        try {
            const res = await sb.from('chat_messages')
                .select('id', { count: 'exact', head: true })
                .eq('sender', 'visitor')
                .eq('read_by_admin', false)
                .is('deleted_at', null);
            if (res && typeof res.count === 'number') updateBadge(res.count);
        } catch (e) { }
    }

    function schedulePoll() {
        clearTimeout(pollTimer);
        const delay = document.hidden ? 30000 : 10000;
        pollTimer = setTimeout(async function () {
            await pollUnread();
            schedulePoll();
        }, delay);
    }

    /* ─── Auth guard & init ─────────────────────────────────── */

    function setupLogoutLinks() {
        document.addEventListener('click', function (e) {
            const link = e.target && e.target.closest ? e.target.closest('a[href="/admin/logout"]') : null;
            if (link) {
                e.preventDefault();
                signOut();
            }
        });
    }

    (async function init() {
        try {
            sb = await window.ASAP.ensureSupabase();
            window.AdminGlobal.sb = sb;
            setupLogoutLinks();

            if (cfg().adminPublic) {
                _resolveReady(null);
                return;
            }

            const s = await sb.auth.getSession();
            const session = s && s.data ? s.data.session : null;
            if (!session) {
                window.location.replace('/admin');
                _rejectReady(new Error('not_authenticated'));
                return;
            }
            const adm = await sb.from('admins').select('user_id').eq('user_id', session.user.id).maybeSingle();
            if (!adm || !adm.data) {
                await sb.auth.signOut();
                window.location.replace('/admin');
                _rejectReady(new Error('forbidden'));
                return;
            }
            window.AdminGlobal.user = session.user;
            _resolveReady(session.user);
            pollUnread().then(schedulePoll);
            document.addEventListener('visibilitychange', function () {
                if (!document.hidden) pollUnread();
                schedulePoll();
            });
        } catch (e) {
            console.error('[AdminGlobal] init error', e);
            _rejectReady(e);
            showToast('Unable to initialise admin session.', 'error');
        }
    })();

    return {
        ready: ready,
        sb: null,
        user: null,
        updateBadge: updateBadge,
        playSound: playSound,
        playChime: playSynthesizedChime,
        showToast: showToast,
        toggleMute: toggleMute,
        enablePush: enablePush,
        disablePush: disablePush,
        getPushState: getPushState,
        testPush: testPush,
        showNotifPrompt: showPrompt,
        hideNotifPrompt: dismissPrompt,
        getAccessToken: getAccessToken,
        callAdminFunction: callAdminFunction,
        triggerRebuild: triggerRebuild,
        signOut: signOut,
        pollUnread: pollUnread
    };
})();
