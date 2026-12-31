import { auth, db, googleProvider } from './firebase-client.js';
import { browserLocalPersistence, onAuthStateChanged, setPersistence, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { collection, doc, getDoc, getDocs, orderBy, query, serverTimestamp, setDoc } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { createTopicReport, hasPremiumReportAccess, previewTopicReport, renderTopicReport } from './topic-analysis.js';

const DASHBOARD_CACHE_VERSION = 1;
const signInButton = document.getElementById('dashboard-sign-in');
const signInView = document.getElementById('sign-in-view');
const signOutButton = document.getElementById('dashboard-sign-out');
const dashboardContent = document.getElementById('dashboard-content');
const premiumDashboardBanner = document.getElementById('premium-dashboard-banner');
const dashboardStatus = document.getElementById('dashboard-status');
const activityList = document.getElementById('activity-list');
const accountAvatar = document.getElementById('account-avatar');
const accountAvatarFallback = document.getElementById('account-avatar-fallback');
const dashboardFirstName = document.getElementById('dashboard-first-name');
const progressRing = document.getElementById('progress-ring');
const progressValue = document.getElementById('progress-value');
const progressMessage = document.getElementById('progress-message');
const historyFilter = document.getElementById('history-filter');
let authChangeVersion = 0;
let renderedActivities = [];

function setStatus(message = '', isError = false) {
    dashboardStatus.textContent = message;
    dashboardStatus.hidden = !message;
    dashboardStatus.classList.toggle('is-error', isError);
}

function formatDate(timestamp) {
    const date = typeof timestamp?.toDate === 'function'
        ? timestamp.toDate()
        : (Number.isFinite(timestamp) ? new Date(timestamp) : null);
    if (!date || Number.isNaN(date.getTime())) return 'Date unavailable';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function dashboardCacheKey(uid) {
    return `road-to-ca-dashboard:${uid}`;
}

function isValidTopicReport(report) {
    if (report === undefined) return true;
    if (!report || report.version !== 1 || !Array.isArray(report.topics)
        || report.topics.length < 1 || report.topics.length > 30) return false;
    if (Number.isInteger(report.score)
        && Number.isInteger(report.totalMarks)
        && Number.isInteger(report.percentage)
        && typeof report.passed === 'boolean'
        && Number.isInteger(report.questionCount)
        && Number.isInteger(report.correctCount)
        && report.marksPerQuestion === 2
        && typeof report.candidateName === 'string'
        && typeof report.candidatePhotoURL === 'string'
        && report.topics.every((topic) => topic
            && typeof topic.topic === 'string'
            && Number.isInteger(topic.correct)
            && Number.isInteger(topic.total)
            && Number.isInteger(topic.percentage))) return true;
    return typeof report.subjectId === 'string'
        && typeof report.chapterName === 'string'
        && Array.isArray(report.responses)
        && report.responses.length > 0
        && report.responses.length <= 100
        && report.responses.every((response) =>
            response
            && typeof response.question === 'string'
            && typeof response.correct === 'boolean'
            && Array.isArray(response.selectedAnswers)
            && Array.isArray(response.correctAnswers));
}

function getTopicReport(report) {
    if (!report) return null;
    if (isValidTopicReport(report) && Number.isInteger(report.score)) return report;
    try {
        return createTopicReport({
            subjectId: report.subjectId,
            chapterName: report.chapterName,
            responses: report.responses.map((response) => ({
                question: { q: response.question },
                isCorrect: response.correct,
                selectedAnswers: response.selectedAnswers,
                correctAnswers: response.correctAnswers
            }))
        });
    } catch (error) {
        console.warn('Unable to migrate a saved topic report to the current format.', error);
        return null;
    }
}

function readCachedActivities(uid) {
    try {
        const cached = JSON.parse(localStorage.getItem(dashboardCacheKey(uid)) || 'null');
        if (cached?.version !== DASHBOARD_CACHE_VERSION || !Array.isArray(cached.activities)) return null;
        if (!cached.activities.every(({ id, data }) =>
            typeof id === 'string'
            && data
            && typeof data.subjectName === 'string'
            && Number.isFinite(data.score)
            && Number.isFinite(data.totalQuestions)
            && data.totalQuestions > 0
            && isValidTopicReport(data.topicReport)
        )) return null;
        return cached.activities;
    } catch (error) {
        console.warn('Unable to read the cached student dashboard.', error);
        return null;
    }
}

function writeCachedActivities(uid, activities) {
    const cacheableActivities = activities.map(({ id, data }) => ({
        id,
        data: {
            subjectName: data.subjectName,
            testName: data.testName,
            activityName: data.activityName,
            score: data.score,
            totalQuestions: data.totalQuestions,
            ...(data.topicReport ? { topicReport: data.topicReport } : {}),
            completedAt: typeof data.completedAt?.toMillis === 'function'
                ? data.completedAt.toMillis()
                : data.completedAt
        }
    }));
    try {
        localStorage.setItem(dashboardCacheKey(uid), JSON.stringify({
            version: DASHBOARD_CACHE_VERSION,
            activities: cacheableActivities
        }));
    } catch (error) {
        console.warn('Unable to cache the student dashboard.', error);
    }
}

function renderAccount(user) {
    const accountName = document.getElementById('account-name');
    accountName.textContent = user.displayName || 'Student';
    if (hasPremiumReportAccess(user)) { const b=document.createElement('span'); b.className='premium-badge'; b.title='Premium member'; b.setAttribute('aria-label','Premium member'); b.textContent='PREMIUM'; accountName.appendChild(b); }
    document.getElementById('account-email').textContent = user.email || '';
    if (dashboardFirstName) dashboardFirstName.textContent = (user.displayName || 'student').trim().split(/\s+/)[0];
    if (user.photoURL) {
        accountAvatar.src = user.photoURL;
        accountAvatar.hidden = false;
        accountAvatarFallback.hidden = true;
    } else {
        accountAvatar.removeAttribute('src');
        accountAvatar.hidden = true;
        accountAvatarFallback.hidden = false;
    }
}


function renderDashboardExtras(activities) {
    const bestEl = document.getElementById('stat-best');
    const passEl = document.getElementById('stat-pass');
    const swotEl = document.getElementById('swot-summary');
    const subjectEl = document.getElementById('subject-progress');
    const historyEl = document.getElementById('score-history');
    const analyticsSub = document.getElementById('analytics-sub');
    if (!activities.length) {
        if (bestEl) bestEl.textContent = '—';
        if (passEl) passEl.textContent = '—';
        if (swotEl) swotEl.innerHTML = '<p class="dash-sub">Complete a chapter or mock test while signed in — your SWOT analysis will appear here.</p>';
        if (subjectEl) subjectEl.innerHTML = '<p class="dash-sub">No saved tests yet. Your subject progress will appear here.</p>';
        if (historyEl) historyEl.innerHTML = '<p class="dash-sub">No saved tests yet.</p>';
        return;
    }
    const pcts = activities.map(({ data }) => Math.round((data.score / data.totalQuestions) * 100));
    if (bestEl) bestEl.textContent = `${Math.max(...pcts)}%`;
    const passedCount = pcts.filter((p) => p >= 50).length;
    if (passEl) passEl.textContent = `${Math.round((passedCount / pcts.length) * 100)}%`;
    // SWOT prominent: latest saved topic report
    const latestReportActivity = activities.find(({ data }) => getTopicReport(data.topicReport));
    if (swotEl) {
        if (latestReportActivity) {
            const report = getTopicReport(latestReportActivity.data.topicReport);
            const groups = [
                ['💪 Strengths', report.topics.filter((t) => t.percentage >= 80)],
                ['🎯 Weaknesses', report.topics.filter((t) => t.percentage < 60)],
                ['🌱 Opportunities', report.topics.filter((t) => t.percentage >= 60 && t.percentage < 80)],
                ['⚠️ Risks to readiness', report.topics.filter((t) => t.percentage < 40)]
            ];
            swotEl.replaceChildren();
            const intro = document.createElement('p');
            intro.className = 'dash-sub';
            intro.textContent = `Latest SWOT from ${latestReportActivity.data.testName || latestReportActivity.data.activityName || 'your last test'} (${report.percentage}%). Full report is in Recent Exams below.`;
            const grid = document.createElement('div');
            grid.className = 'swot-grid';
            groups.forEach(([title, topics]) => {
                const box = document.createElement('div');
                box.className = 'swot-box';
                const h = document.createElement('h3');
                h.textContent = title;
                const body = document.createElement('p');
                body.textContent = topics.length
                    ? topics.slice(0, 4).map((t) => `${t.topic} (${t.percentage}%)`).join(' · ')
                    : 'None in your latest report.';
                box.append(h, body);
                grid.appendChild(box);
            });
            swotEl.append(intro, grid);
        } else {
            swotEl.innerHTML = '<p class="dash-sub">Your SWOT report is generated after a chapter or mock test. Complete one while signed in and it will appear here.</p>';
        }
    }
    // Subject progress
    if (subjectEl) {
        const bySubject = new Map();
        activities.forEach(({ data }) => {
            const list = bySubject.get(data.subjectName) || [];
            list.push((data.score / data.totalQuestions) * 100);
            bySubject.set(data.subjectName, list);
        });
        subjectEl.replaceChildren();
        [...bySubject.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([name, list]) => {
            const avg = Math.round(list.reduce((t, v) => t + v, 0) / list.length);
            const row = document.createElement('div');
            row.className = 'subject-row';
            const label = document.createElement('span');
            label.textContent = name;
            const bar = document.createElement('span');
            bar.className = 'subject-bar';
            const fill = document.createElement('i');
            fill.style.width = `${avg}%`;
            bar.appendChild(fill);
            const value = document.createElement('strong');
            value.textContent = `${avg}% · ${list.length} test(s)`;
            row.append(label, bar, value);
            subjectEl.appendChild(row);
        });
    }
    // Score history, latest 10, oldest to newest left to right
    if (historyEl) {
        const latest = pcts.slice(0, 10).reverse();
        if (analyticsSub) analyticsSub.textContent = `Your latest ${latest.length} test score(s) · ${passedCount} of ${pcts.length} passed (50% pass mark).`;
        historyEl.replaceChildren();
        const bars = document.createElement('div');
        bars.className = 'history-bars';
        latest.forEach((p) => {
            const col = document.createElement('div');
            col.className = 'hcol';
            const val = document.createElement('span');
            val.className = 'hval';
            val.textContent = `${p}%`;
            const bar = document.createElement('div');
            bar.className = 'hbar';
            bar.style.height = `${Math.max(4, p)}%`;
            col.append(val, bar);
            bars.appendChild(col);
        });
        historyEl.appendChild(bars);
    }
}

function renderActivities(activities) {
    renderedActivities = activities;
    renderDashboardExtras(activities);
    activityList.replaceChildren();
    document.getElementById('stat-attempts').textContent = String(activities.length);
    if (!activities.length) {
        document.getElementById('stat-average').textContent = '—';
        const empty = document.createElement('div');
        empty.className = 'empty-state rounded-xl border border-dashed border-slate-200';
        empty.innerHTML = '<i class="fa-regular fa-clipboard" aria-hidden="true"></i><strong>No quiz attempts yet</strong><p>Complete a quiz while signed in and your result will appear here.</p>';
        activityList.appendChild(empty);
        return;
    }

    const percentages = activities.map(({ data }) => (data.score / data.totalQuestions) * 100);
    const average = Math.round(percentages.reduce((total, percentage) => total + percentage, 0) / percentages.length);
    document.getElementById('stat-average').textContent = `${average}%`;
    progressRing?.style.setProperty('--progress', `${average}%`);
    if (progressValue) progressValue.textContent = `${average}%`;
    if (progressMessage) progressMessage.textContent = average >= 70 ? 'You are building strong exam momentum.' : 'Keep practising to reach the 70% pass target.';

    activities.forEach(({ data }) => {
        const item = document.createElement('article');
        item.className = 'activity-item';
        const icon = document.createElement('span');
        icon.className = 'activity-icon';
        icon.innerHTML = '<i class="fa-solid fa-clipboard-check" aria-hidden="true"></i>';
        const detail = document.createElement('div');
        detail.className = 'activity-detail';
        const title = document.createElement('h3');
        title.className = 'font-semibold text-slate-900';
        title.textContent = `${data.subjectName} · ${data.testName || data.activityName || 'Completed test'}`;
        const date = document.createElement('p');
        date.className = 'mt-1 text-sm text-slate-500';
        date.textContent = formatDate(data.completedAt);
        const score = document.createElement('strong');
        const percentage = (data.score / data.totalQuestions) * 100;
        const passed = percentage >= 70;
        score.className = `activity-score ${passed ? 'is-pass' : 'is-fail'}`;
        score.textContent = `${data.score}/${data.totalQuestions} · ${Math.round(percentage)}% · ${passed ? 'Pass' : 'Fail'}`;
        detail.append(title, date);
        item.append(icon, detail, score);
        const topicReport = getTopicReport(data.topicReport);
        if (topicReport) {
            const premiumAccess = hasPremiumReportAccess();
            const reportPreview = document.createElement('details');
            reportPreview.className = 'activity-report-preview';
            const reportSummary = document.createElement('summary');
            reportSummary.textContent = 'SWOT analysis · Premium';
            reportPreview.appendChild(reportSummary);
            renderTopicReport(reportPreview, topicReport, { locked: !premiumAccess });
            if (premiumAccess) {
                const reportButton = document.createElement('button');
                reportButton.className = 'activity-report-download';
                reportButton.type = 'button';
                reportButton.textContent = 'Preview / Download PDF';
                reportButton.addEventListener('click', () => {
                    try {
                        previewTopicReport(topicReport, data.testName || data.activityName || 'Chapter test', data.completedAt);
                    } catch (error) {
                        console.error('Unable to download the saved topic report.', error);
                        setStatus('This SWOT report could not be downloaded. Please refresh your dashboard and try again.', true);
                    }
                });
                reportPreview.appendChild(reportButton);
            }
            item.appendChild(reportPreview);
        }
        activityList.appendChild(item);
    });
}

function filterActivities(subject) {
    activityList.querySelectorAll('.activity-item').forEach((item, index) => {
        const matches = subject === 'all' || renderedActivities[index]?.data?.subjectName === subject;
        item.classList.toggle('is-hidden', !matches);
    });
}

historyFilter?.addEventListener('change', (event) => filterActivities(event.target.value));

async function updateUserProfile(user) {
    try {
        const userRef = doc(db, 'users', user.uid);
        const snapshot = await getDoc(userRef);
        if (snapshot.exists() && snapshot.data().status === 'blocked') return 'blocked';
        if (snapshot.exists() && snapshot.data().premium === true) {
            dashboardContent.classList.add('is-premium');
            premiumDashboardBanner.hidden = false;
            const accountName = document.getElementById('account-name');
            if (accountName && !accountName.querySelector('.premium-badge')) { const b=document.createElement('span'); b.className='premium-badge'; b.title='Premium member'; b.setAttribute('aria-label','Premium member'); b.textContent='PREMIUM'; accountName.appendChild(b); }
        }
        const profile = {
            displayName: user.displayName || '',
            email: user.email || '',
            photoURL: user.photoURL || '',
            updatedAt: serverTimestamp()
        };
        if (!snapshot.exists()) profile.createdAt = serverTimestamp();
        await setDoc(userRef, profile, { merge: true });
        return true;
    } catch (error) {
        console.error('Unable to update the student profile.', error);
        return false;
    }
}

async function loadDashboard(user, version) {
    const profileResult = await updateUserProfile(user);
    if (version !== authChangeVersion || auth.currentUser?.uid !== user.uid) return;
    if (profileResult === 'blocked') {
        document.getElementById('stat-attempts').textContent = '—';
        document.getElementById('stat-average').textContent = '—';
        activityList.replaceChildren();
        const restricted = document.createElement('p');
        restricted.className = 'empty-state';
        restricted.textContent = 'Your account has been restricted by the site owner. Test saving, feedback and your dashboard are unavailable. If you think this is a mistake, contact Road to CA.';
        activityList.appendChild(restricted);
        setStatus('Your account is restricted. Please contact Road to CA if you think this is a mistake.', true);
        return;
    }
    const profileUpdate = Promise.resolve(profileResult);
    try {
        const [resultsSnapshot, legacySnapshot] = await Promise.all([
            getDocs(query(
                collection(db, 'users', user.uid, 'testResults'),
                orderBy('completedAt', 'desc')
            )),
            getDocs(query(
                collection(db, 'users', user.uid, 'activities'),
                orderBy('completedAt', 'desc')
            ))
        ]);
        if (version !== authChangeVersion || auth.currentUser?.uid !== user.uid) return;
        const activities = [
            ...resultsSnapshot.docs.map((item) => ({ id: item.id, data: item.data() })),
            ...legacySnapshot.docs.map((item) => ({ id: item.id, data: item.data() }))
        ].sort((left, right) => (right.data.completedAt?.toMillis?.() || 0) - (left.data.completedAt?.toMillis?.() || 0));
        if (version !== authChangeVersion || auth.currentUser?.uid !== user.uid) return;
        writeCachedActivities(user.uid, activities);
        renderActivities(activities);
        setStatus();
        const profileUpdated = await profileUpdate;
        if (!profileUpdated && version === authChangeVersion && auth.currentUser?.uid === user.uid) {
            setStatus('Your dashboard loaded, but your profile could not be updated. Check your connection and Firestore rules.', true);
        }
    } catch (error) {
        console.error('Unable to load the student dashboard.', error);
        if (version !== authChangeVersion || auth.currentUser?.uid !== user.uid) return;
        document.getElementById('stat-attempts').textContent = '—';
        document.getElementById('stat-average').textContent = '—';
            activityList.replaceChildren();
        const unavailable = document.createElement('p');
        unavailable.className = 'empty-state';
        unavailable.textContent = 'Test history is unavailable until your profile and Firestore rules are configured.';
        activityList.appendChild(unavailable);
        const message = error.code === 'permission-denied'
            ? 'Test history could not be refreshed. Check that the Firestore security rules are published.'
            : 'Test history could not be refreshed. Check your connection and try again.';
        setStatus(readCachedActivities(user.uid) !== null
            ? `Showing your saved dashboard. ${message}`
            : message, true);
        await profileUpdate;
    }
}

signInButton.addEventListener('click', async () => {
    signInButton.disabled = true;
    setStatus('Signing in with Google…');
    try {
        await setPersistence(auth, browserLocalPersistence);
        await signInWithPopup(auth, googleProvider);
    } catch (error) {
        console.error('Unable to sign in to the student dashboard.', error);
        const message = error.code === 'auth/unauthorized-domain'
            ? 'This domain is not authorized for Google sign-in. Add it in Firebase Authentication settings.'
            : (error.code === 'auth/popup-blocked'
                ? 'Your browser blocked the Google sign-in window. Allow pop-ups and try again.'
                : (error.code === 'auth/operation-not-allowed'
                    ? 'Google sign-in is not enabled for this Firebase project.'
                    : (error.code === 'auth/popup-closed-by-user'
                        ? 'Google sign-in was cancelled.'
                        : 'Google sign-in failed. Please try again.')));
        setStatus(message, true);
    } finally {
        signInButton.disabled = false;
    }
});

signOutButton.addEventListener('click', async () => {
    signOutButton.disabled = true;
    try {
        await signOut(auth);
        setStatus('You are signed out.');
    } catch (error) {
        console.error('Unable to sign out of the student dashboard.', error);
        setStatus('Could not sign out. Please try again.', true);
    } finally {
        signOutButton.disabled = false;
    }
});

onAuthStateChanged(auth, (user) => {
    const version = ++authChangeVersion;
    if (user) {
        signInButton.hidden = true;
        signInView.hidden = true;
        const premiumAccess = hasPremiumReportAccess(user);
        dashboardContent.classList.toggle('is-premium', premiumAccess);
        premiumDashboardBanner.hidden = !premiumAccess;
        renderAccount(user);
        dashboardContent.hidden = false;
        const cachedActivities = readCachedActivities(user.uid);
        if (cachedActivities) {
            renderActivities(cachedActivities);
            setStatus();
        } else {
            document.getElementById('stat-attempts').textContent = '—';
            document.getElementById('stat-average').textContent = '—';
                    activityList.replaceChildren();
            setStatus('Loading your dashboard…');
        }
        void loadDashboard(user, version);
    } else {
        dashboardContent.hidden = true;
        dashboardContent.classList.remove('is-premium');
        premiumDashboardBanner.hidden = true;
        signInView.hidden = false;
        signInButton.hidden = false;
        activityList.replaceChildren();
        setStatus('Sign in with Google to view and save your quiz activity.');
    }
});
