/* ─── ASAP Food Trucks — Admin Service Worker ─── */
/* Push notifications, app-icon badge and offline fallback for /admin */

const CACHE_NAME = 'asap-admin-v3';
const OFFLINE_URL = '/assets/offline.html';
const NOTIFICATION_SOUND_URL = '/assets/audio/notification.wav';
const PRECACHE = [
    OFFLINE_URL,
    '/assets/img/pwa/icon-192.png',
    '/assets/img/pwa/icon-512.png',
    '/assets/img/logo/favicon-32x32.png'
];

// Install — precache the offline shell. Never cache authenticated pages.
self.addEventListener('install', event => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache =>
            Promise.all(
                PRECACHE.map(url => cache.add(url).catch(() => {}))
            ).then(() => cache.add(NOTIFICATION_SOUND_URL).catch(() => {}))
        )
    );
});

// Activate — drop older caches and take control immediately.
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys.filter(k => k.startsWith('asap-admin-') && k !== CACHE_NAME).map(k => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

// Fetch — network-first for admin navigations, offline page when the network fails.
// Anything outside /admin (e.g. the public site) is left untouched.
self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;

    let url;
    try { url = new URL(request.url); } catch (e) { return; }
    if (url.origin !== self.location.origin) return;
    if (request.mode !== 'navigate') return;
    if (!url.pathname.startsWith('/admin')) return;

    event.respondWith(
        fetch(request).catch(() =>
            caches.match(OFFLINE_URL).then(cached => cached || Response.error())
        )
    );
});

// Push notification received
self.addEventListener('push', event => {
    let data = {
        title: 'New message — ASAP',
        body: 'You have a new message.',
        icon: '/assets/img/pwa/icon-192.png',
        badge: '/assets/img/logo/favicon-32x32.png',
        tag: 'asap-chat',
        url: '/admin/chat',
        channelId: '',
        unreadCount: null
    };

    try {
        if (event.data) {
            const payload = event.data.json();
            data = Object.assign(data, {
                title: payload.title || data.title,
                body: payload.body || data.body,
                icon: payload.icon || data.icon,
                badge: payload.badge || data.badge,
                tag: payload.tag || data.tag,
                url: payload.url || data.url,
                channelId: payload.channelId || '',
                unreadCount: typeof payload.unreadCount === 'number' ? payload.unreadCount : null
            });
        }
    } catch (e) {
        console.error('[SW] Push parse error:', e);
    }

    // Update the app-icon badge. Only touches it when the server sends a real count.
    if ('setAppBadge' in self && data.unreadCount !== null) {
        const promise = data.unreadCount > 0
            ? self.setAppBadge(data.unreadCount)
            : self.clearAppBadge();
        if (promise && promise.catch) promise.catch(() => {});
    }

    event.waitUntil(
        self.registration.showNotification(data.title, {
            body: data.body,
            icon: data.icon,
            badge: data.badge,
            tag: data.tag,
            renotify: false,
            data: { url: data.url, channelId: data.channelId },
            vibrate: [200, 100, 200],
            requireInteraction: true,
            actions: [
                { action: 'reply', title: '💬 Reply' },
                { action: 'dismiss', title: 'Dismiss' }
            ],
            silent: false
        })
    );
});

// Notification click — focus the admin app, open the target screen if needed.
self.addEventListener('notificationclick', event => {
    event.notification.close();

    if (event.action === 'dismiss') return;

    const targetUrl = (event.notification.data && event.notification.data.url) || '/admin/chat';

    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
            const adminClient = clients.find(c => c.url.indexOf('/admin') !== -1);
            if (adminClient) {
                return adminClient.focus().then(client => {
                    if (client.url.indexOf(targetUrl) === -1 && 'navigate' in client) {
                        return client.navigate(targetUrl).catch(() => client);
                    }
                    return client;
                });
            }
            return self.clients.openWindow(targetUrl);
        })
    );
});
