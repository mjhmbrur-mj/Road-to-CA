// Road To CA lite first-party analytics (owner-only statistics).
// Counts sessions, page views and visible stay time. IP city is opt-in:
// only city/region/country from ipwho.is are stored, never the IP address.
// All writes fail silently until the updated Firestore rules are published.
import { auth, db } from './firebase-client.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { doc, increment, serverTimestamp, setDoc } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const CONSENT_KEY = 'rtc-city-consent'; // 'yes' | 'no'
const SESSION_KEY = 'rtc-analytics-session';
const SESSION_IDLE_MS = 30 * 60 * 1000;
const HEARTBEAT_MS = 60 * 1000;

if (navigator.doNotTrack === '1' || window.doNotTrack === '1') {
    // Respect Do Not Track: no counting at all.
} else {
    startAnalytics();
}

function pageName() {
    const file = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    const map = {
        '': 'Home', 'index.html': 'Home', 'courses.html': 'Courses',
        'course-chapters.html': 'Chapter Test', 'assurance.html': 'Assurance',
        'mock-test.html': 'Mock Test', 'assurance-mock-test.html': 'Mock Test',
        'resources.html': 'Resources', 'syllabus.html': 'Syllabus',
        'book-bazaar.html': 'Buy/Sell', 'profile.html': 'Dashboard'
    };
    return map[file] || 'Other';
}

export function parseDevice(ua = navigator.userAgent, modelHint = '') {
    const s = `${ua} ${modelHint}`;
    let deviceType = 'desktop';
    if (/iPad|Tablet|PlayBook|Silk/i.test(s) || (/Android/i.test(s) && !/Mobile/i.test(s))) deviceType = 'tablet';
    else if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(s)) deviceType = 'mobile';
    let brand = 'Other';
    if (/iPhone|iPod/i.test(s)) brand = 'iPhone';
    else if (/iPad/i.test(s)) brand = 'iPad';
    else if (/SM-|SAMSUNG|Galaxy/i.test(s)) brand = 'Samsung';
    else if (/Xiaomi|Redmi|POCO|Mi \d|M2\d{3}/i.test(s)) brand = 'Xiaomi';
    else if (/OPPO|CPH\d/i.test(s)) brand = 'Oppo';
    else if (/vivo|V2\d{3}/i.test(s)) brand = 'Vivo';
    else if (/realme|RMX\d/i.test(s)) brand = 'Realme';
    else if (/OnePlus|CPH2|IN20/i.test(s)) brand = 'OnePlus';
    else if (/Pixel/i.test(s)) brand = 'Google Pixel';
    else if (/HUAWEI|HONOR/i.test(s)) brand = 'Huawei/Honor';
    else if (/TECNO/i.test(s)) brand = 'Tecno';
    else if (/Infinix/i.test(s)) brand = 'Infinix';
    else if (/Macintosh|Mac OS X/i.test(s)) brand = 'Mac';
    else if (/Windows/i.test(s)) brand = 'Windows PC';
    else if (/Android/i.test(s)) brand = 'Other Android';
    else if (/Linux/i.test(s)) brand = 'Linux PC';
    const os = /Android/i.test(s) ? 'Android'
        : /iPhone|iPad|iPod/i.test(s) ? 'iOS'
        : /Macintosh|Mac OS X/i.test(s) ? 'macOS'
        : /Windows/i.test(s) ? 'Windows' : 'Other';
    return { deviceType, brand, os };
}

function startAnalytics() {
    const page = pageName();
    let session = null;
    try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { session = null; }
    const now = Date.now();
    if (!session || !session.id || now - (session.last || 0) > SESSION_IDLE_MS) {
        session = {
            id: (crypto.randomUUID ? crypto.randomUUID() : `s${now}${Math.random().toString(36).slice(2, 10)}`).replace(/[^A-Za-z0-9_-]/g, ''),
            started: now, last: now, cityDone: false
        };
    }
    session.last = now;
    const saveSession = () => { try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* private mode */ } };
    saveSession();

    const ref = doc(db, 'analyticsSessions', session.id);
    let signedIn = false;
    let uid = '';
    let created = false;
    let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
    let pendingSeconds = 0;

    const device = parseDevice();
    // Chromium/Android model hint improves brand; never store the model itself.
    if (navigator.userAgentData?.getHighEntropyValues) {
        navigator.userAgentData.getHighEntropyValues(['model']).then((v) => {
            const better = parseDevice(navigator.userAgent, v.model || '');
            if (better.brand !== device.brand) { device.brand = better.brand; write({ brand: device.brand }); }
        }).catch(() => {});
    }

    // Writes are serialized so a later partial write can never land before
    // the first page-view write and overwrite signed-in state.
    // NOTE: page counters must be NESTED maps (pages: { Home: increment(1) }).
    // A dotted key like 'pages.Home' in setDoc creates a literal field named
    // "pages.Home", which the Firestore rules whitelist rejects — that bug
    // silently denied every analytics write.
    let writeQueue = Promise.resolve();
    function write(fields) {
        writeQueue = writeQueue.then(() => setDoc(ref, fields, { merge: true }))
            .then(() => { created = true; })
            .catch((err) => { console.warn('[RoadToCA analytics] write failed:', err?.code || err); });
        return writeQueue;
    }

    function pageView() {
        write({
            startedAtMs: session.started,
            lastSeenAt: serverTimestamp(),
            lastSeenAtMs: Date.now(),
            pageViews: increment(1),
            pages: { [page]: increment(1) },
            deviceType: device.deviceType,
            brand: device.brand,
            os: device.os,
            signedIn, uid,
            city: session.city || '', region: session.region || '', country: session.country || ''
        });
    }
    // First page view waits for auth state, so signed-in visitors are
    // recorded as signed in (not overwritten by a guest page view).
    let pageViewSent = false;
    const sendPageViewOnce = () => { if (!pageViewSent) { pageViewSent = true; pageView(); } };
    setTimeout(sendPageViewOnce, 3000); // guest fallback if auth is slow
    onAuthStateChanged(auth, (user) => {
        signedIn = Boolean(user);
        uid = user ? user.uid : '';
        if (!pageViewSent) sendPageViewOnce();
        else write({ signedIn, uid, lastSeenAt: serverTimestamp(), lastSeenAtMs: Date.now() });
    });

    function collectSeconds() {
        if (visibleSince) {
            pendingSeconds += Math.min(3600, Math.round((Date.now() - visibleSince) / 1000));
            visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
        }
    }
    function flush() {
        collectSeconds();
        session.last = Date.now(); saveSession();
        if (pendingSeconds > 0) {
            const secs = pendingSeconds; pendingSeconds = 0;
            write({
                totalSeconds: increment(secs),
                pageSeconds: { [page]: increment(secs) },
                lastSeenAt: serverTimestamp(), lastSeenAtMs: Date.now()
            });
        } else {
            write({ lastSeenAt: serverTimestamp(), lastSeenAtMs: Date.now() });
        }
    }
    setInterval(() => { if (document.visibilityState === 'visible') flush(); }, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush();
        else visibleSince = Date.now();
    });
    window.addEventListener('pagehide', flush);

    // ---- IP city, opt-in only ----
    async function fetchCity() {
        if (session.cityDone) return;
        session.cityDone = true; saveSession();
        try {
            const res = await fetch('https://ipwho.is/', { referrerPolicy: 'no-referrer' });
            const data = await res.json();
            if (data && data.success !== false && data.city) {
                session.city = String(data.city).slice(0, 60);
                session.region = String(data.region || '').slice(0, 60);
                session.country = String(data.country || '').slice(0, 60);
                saveSession();
                write({ city: session.city, region: session.region, country: session.country });
            }
        } catch { /* offline / rate limit: city stays Unknown */ }
    }

    let consent = null;
    try { consent = localStorage.getItem(CONSENT_KEY); } catch { consent = null; }
    if (consent === 'yes') fetchCity();
    else if (consent !== 'no') showConsentBanner();

    function showConsentBanner() {
        const bar = document.createElement('div');
        bar.setAttribute('role', 'region');
        bar.setAttribute('aria-label', 'Privacy choice');
        bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:76px;z-index:9998;max-width:560px;margin:auto;background:#4A000E;color:#fff;border:1px solid #C9A227;border-radius:14px;padding:14px 16px;font:500 14px/1.5 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35)';
        bar.innerHTML = '<strong style="color:#F3D27A">Privacy:</strong> We count visits (pages, time, device type) to improve Road To CA. ' +
            'May we also detect your approximate city from your internet connection? Your IP address is never stored. Only the owner sees statistics.' +
            '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">' +
            '<button type="button" data-city="yes" style="flex:1;min-height:42px;border:0;border-radius:9px;background:linear-gradient(135deg,#F3D27A,#D6A73A);color:#5C0A14;font-weight:800;cursor:pointer">Allow city</button>' +
            '<button type="button" data-city="no" style="flex:1;min-height:42px;border:1px solid #C9A227;border-radius:9px;background:transparent;color:#fff;font-weight:700;cursor:pointer">No thanks</button></div>';
        bar.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-city]');
            if (!btn) return;
            try { localStorage.setItem(CONSENT_KEY, btn.dataset.city); } catch { /* ignore */ }
            bar.remove();
            if (btn.dataset.city === 'yes') fetchCity();
        });
        document.body.appendChild(bar);
    }

    // Privacy note in footer / dashboard — not on test/exam pages
    const examPages = ['assurance.html', 'assurance-mock-test.html', 'course-chapters.html', 'mock-test.html'];
    const currentFile = (location.pathname.split('/').pop() || '').toLowerCase();
    const footer = examPages.includes(currentFile) ? null : document.querySelector('footer');
    if (footer && !footer.querySelector('.privacy-note')) {
        const note = document.createElement('p');
        note.className = 'privacy-note';
        note.style.cssText = 'font-size:.78rem;opacity:.85;margin:.6rem 0';
        note.textContent = 'Privacy: we count visits (pages, time, device type) to improve Road To CA. We do not store your IP address. City is approximate and only with your permission. Only the owner sees statistics.';
        footer.appendChild(note);
    }
}
