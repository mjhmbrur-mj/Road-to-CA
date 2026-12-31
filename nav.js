const drawer = document.getElementById('site-drawer');
const drawerToggle = document.querySelector('.menu-toggle');
const drawerClose = document.querySelector('.drawer-close');
const drawerOverlay = document.querySelector('.drawer-overlay');
const bottomNav = document.querySelector('.bottom-nav');
const tickerTrack = document.getElementById('announcementTrack');
const tickerViewport = document.querySelector('.ticker-viewport');
const siteSearch = document.querySelector('.site-search');
const welcomeStorageKey = 'roadToCaWelcomeDismissed';
const announcements = [
    { text: 'Next Certificate Level exam: May 2027. View the exam routine.', href: 'index.html#exam-routine' },
    { text: 'New chapter quizzes are now available for Assurance.', href: 'assurance.html' },
    { text: 'Download the latest Certificate Level syllabus.', href: 'syllabus.html' },
    { text: 'Explore subject-wise Certificate Level mock tests.', href: 'mock-test.html' },
    { text: 'New: Buy/Sell — buy and sell old CA books with other students.', href: 'book-bazaar.html' }
];

function showFirstVisitWelcome() {
    let hasVisited = false;
    try {
        hasVisited = window.localStorage.getItem(welcomeStorageKey) === 'true';
    } catch (error) {
        console.warn('Unable to check whether the welcome message was previously dismissed.', error);
    }

    if (hasVisited || typeof HTMLDialogElement === 'undefined') return;

    const welcomeDialog = document.createElement('dialog');
    welcomeDialog.className = 'welcome-dialog';
    welcomeDialog.setAttribute('aria-labelledby', 'welcome-title');
    welcomeDialog.setAttribute('aria-describedby', 'welcome-message');
    welcomeDialog.innerHTML = `
        <div class="welcome-sparkle" aria-hidden="true">✨</div>
        <p class="welcome-eyebrow">WELCOME TO ROAD TO CA</p>
        <h2 id="welcome-title">Hey, Future Chartered Accountant!</h2>
        <p class="welcome-message" id="welcome-message">Your ultimate partner in the CA journey is here! 🚀</p>
        <form method="dialog" class="welcome-actions">
            <button type="submit" class="welcome-action">Let’s get started <span aria-hidden="true">→</span></button>
        </form>
        <button type="button" class="welcome-close" aria-label="Close welcome message">&times;</button>
    `;

    welcomeDialog.querySelector('.welcome-close').addEventListener('click', () => welcomeDialog.close());
    welcomeDialog.addEventListener('close', () => {
        try {
            window.localStorage.setItem(welcomeStorageKey, 'true');
        } catch (error) {
            console.warn('Unable to remember that the welcome message was dismissed.', error);
        }
        welcomeDialog.remove();
    }, { once: true });

    document.body.appendChild(welcomeDialog);
    welcomeDialog.showModal();
    welcomeDialog.querySelector('.welcome-action').focus();
}

showFirstVisitWelcome();

function renderAnnouncements() {
    if (!tickerTrack) return;

    const items = announcements.map(({ text, href }) => {
        const item = document.createElement('span');
        item.className = 'ticker-item';
        const link = document.createElement('a');
        link.className = 'ticker-link';
        link.href = href;
        link.textContent = text;
        item.appendChild(link);
        return item;
    });

    items.forEach((item) => tickerTrack.appendChild(item));
    items.forEach((item) => {
        const clone = item.cloneNode(true);
        clone.setAttribute('aria-hidden', 'true');
        clone.querySelector('a').tabIndex = -1;
        tickerTrack.appendChild(clone);
    });
}

renderAnnouncements();

function addMobileAppQuickLinks() {
    document.querySelectorAll('.footer-links').forEach((list) => {
        const heading = list.parentElement?.querySelector('.footer-title');
        if (!heading || !/quick links/i.test(heading.textContent)) return;
        if (list.querySelector('[data-mobile-app]')) return;

        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = '#mobile-app';
        link.dataset.mobileApp = '';
        link.textContent = 'Get Mobile App';
        item.appendChild(link);
        list.appendChild(item);
    });
}

addMobileAppQuickLinks();

document.addEventListener('click', (event) => {
    const mobileAppLink = event.target.closest('[data-mobile-app]');
    if (!mobileAppLink) return;
    event.preventDefault();
    if (typeof showInstallDialog === 'function') showInstallDialog();
});

function removeLegacyInstallLauncher() {
    document.querySelectorAll('.pwa-install-launcher').forEach((launcher) => launcher.remove());
}

removeLegacyInstallLauncher();
new MutationObserver(removeLegacyInstallLauncher).observe(document.body, { childList: true });

// Mobile: Feedback lives in the footer, not as a floating button
// covering content / the bottom bar. Reuses the existing feedback dialog.
(function addFooterFeedback() {
    let footer = document.querySelector('footer');
    if (!footer) {
        footer = document.createElement('footer');
        footer.className = 'site-footer-feedback';
        document.body.appendChild(footer);
    }
    if (footer.querySelector('.footer-feedback-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'footer-feedback-btn';
    btn.innerHTML = '<i class="fa-solid fa-comment-dots" aria-hidden="true"></i><span>Feedback</span>';
    btn.addEventListener('click', () => {
        const launcher = document.getElementById('feedback-launcher');
        if (launcher) launcher.click();
    });
    footer.appendChild(btn);
})();

import('./js/feedback.js').catch((error) => {
    console.error('Unable to load the feedback form.', error);
    const unavailableNotice = document.createElement('div');
    unavailableNotice.className = 'feedback-launcher feedback-unavailable';
    unavailableNotice.setAttribute('role', 'status');
    unavailableNotice.textContent = 'Feedback is temporarily unavailable';
    document.body.appendChild(unavailableNotice);
});

document.addEventListener('click', (event) => {
    const feedbackLink = event.target.closest('[data-feedback-open]');
    if (feedbackLink) {
        event.preventDefault();
        const launcher = document.getElementById('feedback-launcher');
        if (launcher) launcher.click();
        return;
    }
    const upcomingLink = event.target.closest('[data-upcoming]');
    if (!upcomingLink) return;
    event.preventDefault();
    window.alert('Only BTF and Assurance are available right now, Others are upcoming');
});

if (tickerViewport) {
    let pauseTimeout;
    tickerViewport.addEventListener('pointerdown', () => {
        tickerViewport.classList.add('is-paused');
        clearTimeout(pauseTimeout);
        pauseTimeout = setTimeout(() => tickerViewport.classList.remove('is-paused'), 2500);
    });
}

if (siteSearch) {
    const searchPages = [
        { href: 'resources.html', terms: ['resource', 'firm', 'question', 'bank', 'routine', 'download'] },
        { href: 'courses.html', terms: ['course', 'courses', 'accounting', 'assurance', 'tax', 'business', 'technology', 'finance', 'management', 'information', 'law'] },
        { href: 'syllabus.html', terms: ['syllabus', 'curriculum', 'icab', 'subject'] },
        { href: 'mock-test.html', terms: ['mock', 'exam', 'test', 'practice', 'simulation'] },
        { href: 'book-bazaar.html', terms: ['book', 'bazaar', 'buy', 'sell', 'old book', 'used book'] },
    ];

    siteSearch.addEventListener('submit', (event) => {
        event.preventDefault();
        const query = siteSearch.querySelector('input').value.trim().toLowerCase();
        if (!query) return;
        const match = searchPages.find(({ terms }) => terms.some((term) => query.includes(term)));
        window.location.href = match ? match.href : 'courses.html';
    });
}

function setDrawerOpen(isOpen) {
    drawer.classList.toggle('is-open', isOpen);
    drawerOverlay.classList.toggle('is-visible', isOpen);
    drawer.setAttribute('aria-hidden', String(!isOpen));
    drawerToggle.setAttribute('aria-expanded', String(isOpen));
    drawerToggle.setAttribute('aria-label', isOpen ? 'Close menu' : 'Open menu');
    if (bottomNav) bottomNav.classList.toggle('is-hidden', isOpen);
}

drawerToggle.addEventListener('click', () => setDrawerOpen(!drawer.classList.contains('is-open')));
drawerClose.addEventListener('click', () => setDrawerOpen(false));
drawerOverlay.addEventListener('click', () => setDrawerOpen(false));
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setDrawerOpen(false);
});

const currentFile = window.location.pathname.split('/').pop() || 'index.html';
const pageAliases = {
    'index.html': 'home',
    'assurance.html': 'courses',
    'assurance-mock-test.html': 'mock-test',
    'syllabus.html': 'courses',
    'mock-exams.html': 'mock-test'
};
const activePage = pageAliases[currentFile] || currentFile.replace('.html', '');
document.querySelectorAll('[data-page]').forEach((link) => {
    const isActive = link.dataset.page === activePage;
    link.classList.toggle('active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
});


// One profile entry only: remove any legacy header/floating profile icon
// (profile access is the drawer avatar/name and the mobile bottom bar).
document.querySelectorAll('header .profile-link, header .auth-buttons a[href="profile.html"], .floating-profile, .home-profile-link').forEach((el) => el.remove());

// Profile menu drawer header + auth button (maroon/gold profile style)
(function initDrawerProfile() {
    if (!drawer || drawer.querySelector('.drawer-profile')) return;
    const profile = document.createElement('a');
    profile.href = 'profile.html';
    profile.setAttribute('aria-label', 'Open your dashboard');
    profile.className = 'drawer-profile';
    profile.innerHTML = `
        <span class="drawer-profile-avatar drawer-profile-initial" data-drawer-initial aria-hidden="true"><i class="fa-solid fa-user" aria-hidden="true"></i></span>
        <img class="drawer-profile-avatar" data-drawer-photo alt="" referrerpolicy="no-referrer" hidden>
        <div>
            <div class="drawer-profile-name" data-drawer-name>Welcome, Student</div>
            <div class="drawer-profile-meta" data-drawer-meta>Sign in to track your progress</div>
        </div>`;
    const links = drawer.querySelector('.drawer-links');
    if (links && !links.querySelector('a[href="profile.html"]')) { const dash=document.createElement('a'); dash.href='profile.html'; dash.dataset.page='profile'; dash.innerHTML='<i class="fa-solid fa-gauge-high" aria-hidden="true"></i>Dashboard'; if (activePage==='profile') { dash.classList.add('active'); dash.setAttribute('aria-current','page'); } links.appendChild(dash); }
    drawer.insertBefore(profile, links);

    const authWrap = document.createElement('div');
    authWrap.className = 'drawer-auth';
    authWrap.innerHTML = `<a class="drawer-auth-btn" data-drawer-auth href="profile.html"><i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i><span>Sign in</span></a>`;
    drawer.appendChild(authWrap);

    const nameEl = profile.querySelector('[data-drawer-name]');
    const metaEl = profile.querySelector('[data-drawer-meta]');
    const photoEl = profile.querySelector('[data-drawer-photo]');
    const initialEl = profile.querySelector('[data-drawer-initial]');
    const authBtn = authWrap.querySelector('[data-drawer-auth]');

    function showGuest() {
        nameEl.textContent = 'Welcome, Student';
        metaEl.textContent = 'Sign in to track your progress';
        photoEl.hidden = true;
        initialEl.hidden = false;
        initialEl.innerHTML = '<i class="fa-solid fa-user" aria-hidden="true"></i>';
        authBtn.href = 'profile.html';
        authBtn.innerHTML = '<i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i><span>Sign in</span>';
        authBtn.onclick = null;
    }

    function showUser(user, signOutFn, auth) {
        const name = user.displayName || 'Student';
        nameEl.textContent = name;
        const addBadge = () => { if (!nameEl.querySelector('.premium-badge')) { const b=document.createElement('span'); b.className='premium-badge'; b.title='Premium member'; b.setAttribute('aria-label','Premium member'); b.textContent='PREMIUM'; nameEl.appendChild(b); } };
        if ((user.email || '').toLowerCase() === 'mjhmbrur@gmail.com') addBadge();
        else { Promise.all([import('./js/firebase-client.js'), import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js')]).then(([{db},{doc,getDoc}]) => getDoc(doc(db,'users',user.uid))).then((snap) => { if (snap.exists() && snap.data().premium === true) addBadge(); }).catch(() => {}); }
        const last = user.metadata && user.metadata.lastSignInTime ? new Date(user.metadata.lastSignInTime) : null;
        metaEl.textContent = last && !Number.isNaN(last.getTime())
            ? 'Last login ' + last.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
            : (user.email || 'Signed in');
        const initial = name.trim().charAt(0).toUpperCase() || 'S';
        initialEl.textContent = initial;
        initialEl.hidden = false;
        photoEl.hidden = true;
        photoEl.removeAttribute('src');
        if (user.photoURL) {
            const photoURL = user.photoURL;
            photoEl.onload = () => {
                if (photoEl.src !== photoURL) return;
                photoEl.hidden = false;
                initialEl.hidden = true;
            };
            photoEl.onerror = () => {
                if (photoEl.src !== photoURL) return;
                photoEl.hidden = true;
                photoEl.removeAttribute('src');
                initialEl.textContent = initial;
                initialEl.hidden = false;
            };
            photoEl.referrerPolicy = 'no-referrer';
            photoEl.src = photoURL;
        } else {
            photoEl.onload = null;
            photoEl.onerror = null;
        }
        authBtn.removeAttribute('href');
        authBtn.innerHTML = '<i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i><span>Logout</span>';
        authBtn.onclick = async (event) => {
            event.preventDefault();
            try { await signOutFn(auth); } catch (error) { console.error('Sign out failed.', error); }
        };
    }

    Promise.all([
        import('./js/firebase-client.js'),
        import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js')
    ]).then(([{ auth }, { onAuthStateChanged, signOut }]) => {
        onAuthStateChanged(auth, (user) => {
            if (user) showUser(user, signOut, auth);
            else showGuest();
        });
    }).catch((error) => {
        console.warn('Drawer profile sign-in state unavailable.', error);
        showGuest();
    });
})();

// Lite site analytics (owner-only statistics; IP city opt-in, IP never stored)
import('./js/analytics.js?v=32').catch(() => {});
