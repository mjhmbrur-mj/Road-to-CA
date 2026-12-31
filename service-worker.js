const CACHE_NAME = 'road-to-ca-site-shell-v33';
const APP_SHELL = [
    'index.html',
    'assurance.html',
    'assurance-mock-test.html',
    'course-chapters.html',
    'courses.html',
    'mock-test.html',
    'profile.html',
    'book-bazaar.html',
    'resources.html',
    'syllabus.html',
    'admin.html',
    'feedback-inbox.html',
    'manifest.webmanifest',
    'nav.css',
    'exam.css',
    'js/exam-engine.js',
    'nav.js',
    'js/pwa-install.js',
    'js/mock-test.js',
    'js/assurance-mock-tests.js',
    'js/assurance-mock-test.js',
    'js/profile.js',
    'js/book-bazaar.js',
    'js/book-bazaar-logic.js',
    'js/topic-analysis.js',
    'js/activity-tracker.js',
    'js/firebase-client.js',
    'js/feedback.js',
    'js/analytics.js',
    'js/admin.js',
    'js/feedback-inbox.js',
    'js/dashboard-charts.js',
    'js/btf-mock-tests.js',
    'js/btf-chapter3-question-bank.js',
    'js/btf-chapter5-question-bank.js',
    'js/btf-chapter12-question-bank.js',
    'jsbtf-question-bank.js',
    'logo.png',
    'icons/road-to-ca-180.png',
    'icons/road-to-ca-192.png',
    'icons/road-to-ca-512.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(APP_SHELL.map((path) => new URL(path, self.registration.scope).href)))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((cacheNames) => Promise.all(
                cacheNames
                    .filter((cacheName) => cacheName.startsWith('road-to-ca-site-') && cacheName !== CACHE_NAME)
                    .map((cacheName) => caches.delete(cacheName))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    const requestUrl = new URL(request.url);
    if (request.method !== 'GET' || requestUrl.origin !== self.location.origin) return;
    if (request.headers.has('range') || /\.(mp4|webm|ogg)$/i.test(requestUrl.pathname)) return;

    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request)
                .then((response) => {
                    if (response.ok) {
                        const copy = response.clone();
                        return caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).then(() => response);
                    }
                    return response;
                })
                .catch(async () => (await caches.match(request, { ignoreSearch: true })) || caches.match(new URL('index.html', self.registration.scope).href))
        );
        return;
    }

    event.respondWith(
        fetch(request)
            .then((response) => {
                if (response.ok) {
                    const copy = response.clone();
                    return caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).then(() => response);
                }
                return response;
            })
            .catch(async () => caches.match(request, { ignoreSearch: true }))
    );
});
