import { auth, db, googleProvider } from './firebase-client.js';
import { browserLocalPersistence, onAuthStateChanged, setPersistence, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { collection, collectionGroup, doc, getDocs, limit, orderBy, query, serverTimestamp, updateDoc } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const ADMIN_EMAIL = 'mjhmbrur@gmail.com';

const gate = document.getElementById('gate');
const gateTitle = document.getElementById('gate-title');
const gateText = document.getElementById('gate-text');
const signInButton = document.getElementById('admin-sign-in');
const gateSignOutButton = document.getElementById('gate-sign-out');
const panel = document.getElementById('panel');
const statusBox = document.getElementById('admin-status');
const rangeSelect = document.getElementById('range-select');
const userSearch = document.getElementById('user-search');
const userFilter = document.getElementById('user-filter');

let users = [];
let results = [];
let feedback = [];
let authVersion = 0;

function setStatus(message = '', kind = '') {
    statusBox.textContent = message;
    statusBox.hidden = !message;
    statusBox.className = `status${kind ? ` is-${kind}` : ''}`;
}

function toDate(value) {
    if (typeof value?.toDate === 'function') return value.toDate();
    if (Number.isFinite(value)) return new Date(value);
    return null;
}

function dateLabel(value) {
    const date = toDate(value);
    if (!date || Number.isNaN(date.getTime())) return 'Date unavailable';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function dayLabel(date) {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(date);
}

function percent(result) {
    return result.totalQuestions > 0 ? (result.score / result.totalQuestions) * 100 : 0;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function emptyBox(text) {
    return el('div', 'empty', text);
}

function rangeStart() {
    const days = Number(rangeSelect.value);
    return days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : 0;
}

function inRange(value) {
    const date = toDate(value);
    return date && date.getTime() >= rangeStart();
}

function renderStats() {
    const rangedResults = results.filter((r) => inRange(r.completedAt));
    const rangedFeedback = feedback.filter((f) => inRange(f.createdAt));
    const activeUsers = users.filter((u) => inRange(u.updatedAt)).length;
    const blocked = users.filter((u) => u.status === 'blocked').length;
    const avg = rangedResults.length
        ? Math.round(rangedResults.reduce((sum, r) => sum + percent(r), 0) / rangedResults.length)
        : null;
    const newFeedback = feedback.filter((f) => f.status === 'new').length;
    const period = rangeSelect.value === '0' ? 'all time' : `last ${rangeSelect.value} days`;

    const cards = [
        ['fa-users', 'Registered users', String(users.length), `${activeUsers} active in ${period}`],
        ['fa-clipboard-check', 'Test attempts', String(rangedResults.length), `in ${period}`],
        ['fa-chart-line', 'Average score', avg === null ? '—' : `${avg}%`, `across attempts in ${period}`],
        ['fa-inbox', 'Feedback', String(rangedFeedback.length), `${newFeedback} new, waiting for review`],
        ['fa-ban', 'Blocked users', String(blocked), blocked ? 'account features restricted' : 'nobody is blocked']
    ];

    const box = document.getElementById('stats');
    box.replaceChildren(...cards.map(([icon, label, value, sub]) => {
        const card = el('article', 'stat');
        const labelNode = el('span', 'label');
        const iconNode = el('i', `fa-solid ${icon}`);
        iconNode.setAttribute('aria-hidden', 'true');
        labelNode.append(iconNode, document.createTextNode(label));
        card.append(labelNode, el('div', 'value', value), el('div', 'sub', sub));
        return card;
    }));
}

function renderDayChart() {
    const box = document.getElementById('chart-days');
    const days = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = 13; i >= 0; i -= 1) {
        const day = new Date(today.getTime() - i * 24 * 60 * 60 * 1000);
        days.push({ day, count: 0 });
    }
    results.forEach((r) => {
        const date = toDate(r.completedAt);
        if (!date) return;
        const start = new Date(date);
        start.setHours(0, 0, 0, 0);
        const match = days.find((d) => d.day.getTime() === start.getTime());
        if (match) match.count += 1;
    });
    if (!days.some((d) => d.count > 0)) {
        box.replaceChildren(emptyBox('No test attempts in the last 14 days yet.'));
        return;
    }
    const max = Math.max(...days.map((d) => d.count));
    const columns = el('div', 'columns');
    const labels = el('div', 'col-labels');
    days.forEach(({ day, count }) => {
        const col = el('div', 'col');
        col.title = `${dayLabel(day)}: ${count} attempt${count === 1 ? '' : 's'}`;
        const bar = el('div', 'bar');
        bar.style.height = `${Math.max(2, (count / max) * 100)}%`;
        col.append(el('span', 'n', count ? String(count) : ''), bar);
        columns.append(col);
        labels.append(el('span', '', dayLabel(day).split(' ')[0]));
    });
    box.replaceChildren(columns, labels);
}

function horizontalBars(boxId, rows, emptyText) {
    const box = document.getElementById(boxId);
    if (!rows.length) {
        box.replaceChildren(emptyBox(emptyText));
        return;
    }
    const max = Math.max(...rows.map((r) => r.value), 1);
    box.replaceChildren(...rows.map((row) => {
        const wrap = el('div', 'hrow');
        const track = el('div', 'track');
        const fill = el('div', 'fill');
        fill.style.width = `${(row.value / max) * 100}%`;
        track.append(fill);
        wrap.append(el('span', 'name', row.name), el('span', 'nums', row.nums), track);
        return wrap;
    }));
}

function subjectStats() {
    const map = new Map();
    results.filter((r) => inRange(r.completedAt)).forEach((r) => {
        const name = r.subjectName || r.subjectId || 'Unknown subject';
        const entry = map.get(name) || { name, attempts: 0, totalPercent: 0 };
        entry.attempts += 1;
        entry.totalPercent += percent(r);
        map.set(name, entry);
    });
    return [...map.values()].sort((a, b) => b.attempts - a.attempts);
}

function renderCharts() {
    renderDayChart();
    const subjects = subjectStats();
    horizontalBars('chart-subjects',
        subjects.map((s) => ({ name: s.name, value: s.attempts, nums: `${s.attempts} attempt${s.attempts === 1 ? '' : 's'}` })),
        'No test attempts in this period yet.');
    horizontalBars('chart-scores',
        subjects.map((s) => {
            const avg = Math.round(s.totalPercent / s.attempts);
            return { name: s.name, value: avg, nums: `${avg}% average` };
        }).sort((a, b) => b.value - a.value),
        'No scores in this period yet.');

    const buckets = [
        ['Below 40%', 0, 40], ['40–49%', 40, 50], ['50–59%', 50, 60],
        ['60–79%', 60, 80], ['80–100%', 80, 101]
    ].map(([name, low, high]) => ({
        name,
        value: results.filter((r) => inRange(r.completedAt) && percent(r) >= low && percent(r) < high).length
    }));
    horizontalBars('chart-distribution',
        buckets.filter((b) => b.value > 0).map((b) => ({ ...b, nums: `${b.value} attempt${b.value === 1 ? '' : 's'}` })),
        'No scores in this period yet.');

    const categories = new Map();
    feedback.filter((f) => inRange(f.createdAt)).forEach((f) => {
        const name = f.category || 'Other feedback';
        categories.set(name, (categories.get(name) || 0) + 1);
    });
    horizontalBars('chart-feedback',
        [...categories.entries()].sort((a, b) => b[1] - a[1])
            .map(([name, count]) => ({ name, value: count, nums: `${count} message${count === 1 ? '' : 's'}` })),
        'No feedback in this period yet.');
}

function userName(uid) {
    const user = users.find((u) => u.id === uid);
    return user ? (user.displayName || user.email || 'Student') : 'Student';
}

function renderRecent() {
    const box = document.getElementById('recent-activity');
    const recent = [...results]
        .sort((a, b) => (toDate(b.completedAt)?.getTime() || 0) - (toDate(a.completedAt)?.getTime() || 0))
        .slice(0, 12);
    if (!recent.length) {
        box.replaceChildren(emptyBox('No test activity yet.'));
        return;
    }
    box.replaceChildren(...recent.map((r) => {
        const item = el('div', 'item');
        const main = el('div');
        main.append(
            el('div', '', `${userName(r.uid)} — ${r.testName || r.activityName || 'Test'}`),
            el('div', 'meta', `${r.subjectName || ''} · ${dateLabel(r.completedAt)}`)
        );
        item.append(main, el('span', 'score', `${r.score}/${r.totalQuestions} (${Math.round(percent(r))}%)`));
        return item;
    }));
}

function renderUsers() {
    const box = document.getElementById('users');
    const term = userSearch.value.trim().toLowerCase();
    const filter = userFilter.value;
    const byUser = new Map();
    results.forEach((r) => {
        const entry = byUser.get(r.uid) || { attempts: 0, totalPercent: 0 };
        entry.attempts += 1;
        entry.totalPercent += percent(r);
        byUser.set(r.uid, entry);
    });

    const visible = users.filter((u) => {
        const blocked = u.status === 'blocked';
        if (filter === 'blocked' && !blocked) return false;
        if (filter === 'active' && blocked) return false;
        if (term && !`${u.displayName || ''} ${u.email || ''}`.toLowerCase().includes(term)) return false;
        return true;
    });

    if (!visible.length) {
        box.replaceChildren(emptyBox(users.length
            ? 'No users match this search or filter.'
            : 'No registered users yet. Students appear here after they sign in on the Profile page.'));
        return;
    }

    box.replaceChildren(...visible.map((u) => {
        const blocked = u.status === 'blocked';
        const stats = byUser.get(u.id) || { attempts: 0, totalPercent: 0 };
        const card = el('article', `user${blocked ? ' is-blocked' : ''}`);

        let avatar;
        if (u.photoURL) {
            avatar = el('img', 'avatar');
            avatar.src = u.photoURL;
            avatar.alt = '';
            avatar.referrerPolicy = 'no-referrer';
        } else {
            avatar = el('div', 'avatar', (u.displayName || u.email || '?').trim().charAt(0).toUpperCase() || '?');
        }

        const main = el('div', 'user-main');
        const nameLine = el('div', 'name', u.displayName || 'Google user');
        if (u.premium === true || (u.email || '').toLowerCase() === ADMIN_EMAIL) { const b = el('span', 'premium-badge', 'PREMIUM'); b.title = 'Premium member'; b.setAttribute('aria-label', 'Premium member'); nameLine.append(b); }
        nameLine.append(el('span', `pill${blocked ? ' blocked' : ''}`, blocked ? 'Blocked' : 'Active'));
        if (u.premium === true) nameLine.append(el('span', 'pill', 'Premium'));
        const metaParts = [u.email || 'No email saved', `Last active: ${dateLabel(u.updatedAt)}`];
        if (u.createdAt) metaParts.push(`Joined: ${dateLabel(u.createdAt)}`);
        if (blocked && u.blockReason) metaParts.push(`Reason: ${u.blockReason}`);
        main.append(nameLine, el('div', 'meta', metaParts.join(' · ')));

        const statBox = el('div', 'user-stats');
        const attemptsBox = el('div');
        attemptsBox.append(el('b', '', String(stats.attempts)), el('span', '', 'Attempts'));
        const avgBox = el('div');
        avgBox.append(
            el('b', '', stats.attempts ? `${Math.round(stats.totalPercent / stats.attempts)}%` : '—'),
            el('span', '', 'Avg score')
        );
        statBox.append(attemptsBox, avgBox);

        card.append(avatar, main, statBox);

        if ((u.email || '').toLowerCase() === ADMIN_EMAIL) {
            card.append(el('span', 'meta', 'Owner account'));
        } else {
            const premiumButton = el('button', 'btn small light', u.premium === true ? 'Remove Premium' : 'Make Premium');
            premiumButton.type = 'button';
            premiumButton.addEventListener('click', () => togglePremium(u, premiumButton));
            card.append(premiumButton);
            const button = el('button', `btn small ${blocked ? 'light' : 'danger'}`,
                blocked ? 'Unblock user' : 'Block user');
            button.type = 'button';
            button.addEventListener('click', () => toggleBlock(u, button));
            card.append(button);
        }
        return card;
    }));
}

async function togglePremium(user, button) {
    const makePremium = user.premium !== true;
    const name = user.displayName || user.email || 'this user';
    if (!window.confirm(makePremium ? `Make ${name} a Premium member? They will get the gold PREMIUM pill.` : `Remove Premium from ${name}?`)) return;
    button.disabled = true;
    try {
        await updateDoc(doc(db, 'users', user.id), { premium: makePremium });
        user.premium = makePremium;
        renderUsers();
        setStatus(makePremium ? `${name} is now a Premium member with the gold PREMIUM pill.` : `Premium removed from ${name}.`);
    } catch (error) {
        console.error('Unable to update premium status.', error);
        button.disabled = false;
        setStatus(error.code === 'permission-denied'
            ? 'Could not update Premium. Publish the latest Firestore security rules first.'
            : 'Could not update Premium. Check your connection and try again.', 'error');
    }
}

async function toggleBlock(user, button) {
    const blocked = user.status === 'blocked';
    const name = user.displayName || user.email || 'this user';
    let reason = '';
    if (!blocked) {
        if (!window.confirm(`Block ${name}? They will not be able to save test results, send feedback, or open their dashboard. You can unblock them anytime.`)) return;
        reason = window.prompt('Reason for blocking (optional, only you see this):', '') || '';
    } else if (!window.confirm(`Unblock ${name}? Their account features will work again.`)) {
        return;
    }

    button.disabled = true;
    try {
        await updateDoc(doc(db, 'users', user.id), blocked
            ? { status: 'active', blockedAt: null, blockReason: '' }
            : { status: 'blocked', blockedAt: serverTimestamp(), blockReason: reason.trim().slice(0, 200) });
        user.status = blocked ? 'active' : 'blocked';
        user.blockReason = blocked ? '' : reason.trim();
        renderStats();
        renderUsers();
        setStatus(blocked ? `${name} has been unblocked.` : `${name} has been blocked. Their account features are now restricted.`);
    } catch (error) {
        console.error('Unable to update user status.', error);
        button.disabled = false;
        setStatus(error.code === 'permission-denied'
            ? 'Could not update this user. The updated Firestore security rules may not be published yet.'
            : 'Could not update this user. Check your connection and try again.', 'error');
    }
}


// ---- Buy/Sell moderation ----
let bookListings = [];
let bookReports = [];
let bookSales = [];
let bookContactAttempts = [];

function bookRow(listing) {
    const row = el('article', 'book-row');
    if (listing.photoData) {
        const img = el('img');
        img.src = listing.photoData;
        img.alt = '';
        row.append(img);
    }
    const main = el('div', 'main');
    const title = el('div', 'title', listing.title || 'Untitled book');
    const pillClass = listing.status === 'pending' ? 'pill pending'
        : listing.status === 'sold' ? 'pill sold' : 'pill';
    title.append(el('span', pillClass, listing.status || ''));
    if (listing.featured) title.append(el('span', 'pill pending', 'Featured'));
    const meta = [
        listing.subject, listing.condition, listing.district,
        `BDT ${Number(listing.price || 0).toLocaleString('en-IN')}${listing.negotiable ? ' (negotiable)' : ''}`,
        `Seller: ${listing.sellerName || 'Student'}`,
        listing.imageCount ? `${listing.imageCount} photos` : '1 photo (old post)',
        listing.videoUrl ? 'Video ✓' : 'No video (old post)',
        `${listing.reactionCount || 0} reactions`,
        dateLabel(listing.createdAt)
    ].filter(Boolean).join(' · ');
    main.append(title, el('div', 'meta', meta));
    if (listing.description) main.append(el('div', 'meta', listing.description));
    if (listing.videoUrl) {
        const v = el('a', 'meta', '▶ Check seller verification video');
        v.href = listing.videoUrl; v.target = '_blank'; v.rel = 'noopener';
        main.append(v);
    } else if (listing.status === 'pending') {
        main.append(el('div', 'meta', '⚠ No verification video on this post.'));
    }
    row.append(main);

    const actions = el('div', 'actions');
    const addBtn = (label, cls, fn) => {
        const b = el('button', `btn small ${cls}`, label);
        b.type = 'button';
        b.addEventListener('click', () => fn(b));
        actions.append(b);
    };
    if (listing.status === 'pending') {
        addBtn('Approve', '', (b) => setListingStatus(listing, 'approved', b));
        addBtn('Reject', 'danger', (b) => setListingStatus(listing, 'rejected', b));
    }
    if (listing.status === 'approved') {
        addBtn('Take down', 'danger', (b) => setListingStatus(listing, 'rejected', b));
    }
    if (listing.status === 'rejected') {
        addBtn('Approve', '', (b) => setListingStatus(listing, 'approved', b));
    }
    addBtn('Remove', 'danger', (b) => removeListing(listing, b));
    row.append(actions);
    return row;
}

async function setListingStatus(listing, status, button) {
    const verb = status === 'approved' ? 'Approve' : 'Reject/take down';
    if (!window.confirm(`${verb} "${listing.title}"?`)) return;
    button.disabled = true;
    try {
        await updateDoc(doc(db, 'bookListings', listing.id), { status, updatedAt: serverTimestamp() });
        listing.status = status;
        renderBooks();
        setStatus(status === 'approved'
            ? `"${listing.title}" is now live in Buy/Sell.`
            : `"${listing.title}" is no longer visible to students.`);
    } catch (error) {
        console.error('Unable to update listing.', error);
        button.disabled = false;
        setStatus(error.code === 'permission-denied'
            ? 'Could not update this listing. The updated Firestore security rules may not be published yet.'
            : 'Could not update this listing. Check your connection and try again.', 'error');
    }
}

async function removeListing(listing, button) {
    if (!window.confirm(`Remove "${listing.title}" permanently?`)) return;
    button.disabled = true;
    try {
        const { deleteDoc, writeBatch } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js');
        const batch = writeBatch(db);
        batch.delete(doc(db, 'bookListings', listing.id));
        batch.delete(doc(db, 'bookContacts', listing.id));
        for (let i = 0; i < 6; i += 1) batch.delete(doc(db, 'bookListings', listing.id, 'images', String(i)));
        await batch.commit();
        bookListings = bookListings.filter((l) => l.id !== listing.id);
        renderBooks();
        setStatus(`"${listing.title}" has been removed.`);
    } catch (error) {
        console.error('Unable to remove listing.', error);
        button.disabled = false;
        setStatus('Could not remove this listing. Check your connection and try again.', 'error');
    }
}

function renderBooks() {
    const byNewest = (a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0);
    const pending = bookListings.filter((l) => l.status === 'pending').sort(byNewest);
    const live = bookListings.filter((l) => l.status !== 'pending').sort(byNewest);
    const counts = ['pending', 'approved', 'sold', 'rejected']
        .map((s) => `${bookListings.filter((l) => l.status === s).length} ${s}`).join(' · ');
    document.getElementById('book-counts').textContent =
        `${counts} · ${bookReports.filter((r) => r.status === 'new').length} new report(s)`;

    const pendingBox = document.getElementById('book-pending');
    pendingBox.replaceChildren(...(pending.length
        ? pending.map(bookRow)
        : [emptyBox('No listings waiting for approval.')]));
    const liveBox = document.getElementById('book-live');
    liveBox.replaceChildren(...(live.length
        ? live.map(bookRow)
        : [emptyBox('No live or sold listings yet.')]));

    const salesBox = document.getElementById('book-sales');
    if (salesBox) {
        const sales = [...bookSales].sort((a, b) => (toDate(b.soldAt)?.getTime() || 0) - (toDate(a.soldAt)?.getTime() || 0));
        salesBox.replaceChildren(...(sales.length
            ? sales.map((sale) => {
                const item = el('div', 'item');
                const main = el('div');
                main.append(
                    el('div', '', `✅ ${sale.title || 'Book'} — BDT ${sale.price || 0}`),
                    el('div', 'meta', `Seller: ${sale.sellerName || 'Student'} · Buyer: ${sale.buyerName || 'Student'} · ${dateLabel(sale.soldAt)}`)
                );
                item.append(main);
                return item;
            })
            : [emptyBox('No successful sells yet. When buyer and seller both mark Deal Done, the sale is recorded here.')]));
    }

    const reportsBox = document.getElementById('book-reports');
    const titleOf = (id) => bookListings.find((l) => l.id === id)?.title || 'Removed listing';
    reportsBox.replaceChildren(...(bookReports.length
        ? [...bookReports].sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0))
            .map((r) => {
                const item = el('div', 'item');
                const main = el('div');
                main.append(
                    el('div', '', `[${r.type || 'post'}] ${titleOf(r.listingId)} — ${r.reason || ''}`),
                    el('div', 'meta', `${r.status || 'new'} · ${dateLabel(r.createdAt)}`)
                );
                item.append(main);
                if (r.status === 'new') {
                    const b = el('button', 'btn small light', 'Mark reviewed');
                    b.type = 'button';
                    b.addEventListener('click', async () => {
                        b.disabled = true;
                        try {
                            await updateDoc(doc(db, 'bookReports', r.id), { status: 'reviewed' });
                            r.status = 'reviewed';
                            renderBooks();
                        } catch (error) {
                            console.error('Unable to review report.', error);
                            b.disabled = false;
                            setStatus('Could not update this report. Try again.', 'error');
                        }
                    });
                    item.append(b);
                }
                return item;
            })
        : [emptyBox('No listing reports. Good — students have not reported any book listing.')]));

    const flagsBox = document.getElementById('book-contact-flags');
    if (flagsBox) {
        const byUser = new Map();
        bookContactAttempts.forEach((a) => {
            const entry = byUser.get(a.uid) || { name: a.name || 'Student', count: 0, types: new Set(), contexts: new Set(), latest: null };
            entry.count += 1;
            (a.types || []).forEach((t) => entry.types.add(t));
            if (a.context) entry.contexts.add(a.context);
            const when = toDate(a.createdAt);
            if (when && (!entry.latest || when > entry.latest)) entry.latest = when;
            byUser.set(a.uid, entry);
        });
        const flagged = [...byUser.values()].sort((a, b) => b.count - a.count);
        flagsBox.replaceChildren(...(flagged.length
            ? flagged.map((f) => {
                const item = el('div', 'item');
                const main = el('div');
                main.append(
                    el('div', '', `${f.count >= 3 ? '🚩 ' : ''}${f.name} — ${f.count} blocked attempt${f.count === 1 ? '' : 's'}${f.count >= 3 ? ' (flagged)' : ''}`),
                    el('div', 'meta', `Tried: ${[...f.types].join(', ') || 'contact sharing'} · in ${[...f.contexts].join(', ') || 'chat'}${f.latest ? ` · latest ${f.latest.toLocaleDateString()}` : ''}`)
                );
                item.append(main);
                return item;
            })
            : [emptyBox('No contact-sharing attempts. Students are keeping chat inside Road To CA.')]));
    }
}

function renderAll() {
    renderStats();
    renderCharts();
    renderRecent();
    renderBooks();
    renderUsers();
}

async function loadData(version) {
    setStatus('Loading site data…');
    const [usersResult, resultsResult, activitiesResult, feedbackResult, listingsResult, reportsResult, attemptsResult, salesResult] = await Promise.allSettled([
        getDocs(query(collection(db, 'users'), orderBy('updatedAt', 'desc'), limit(1000))),
        getDocs(query(collectionGroup(db, 'testResults'), limit(2000))),
        getDocs(query(collectionGroup(db, 'activities'), limit(2000))),
        getDocs(query(collection(db, 'feedback'), orderBy('createdAt', 'desc'), limit(500))),
        getDocs(query(collection(db, 'bookListings'), limit(500))),
        getDocs(query(collection(db, 'bookReports'), limit(200))),
        getDocs(query(collection(db, 'bookContactAttempts'), limit(500))),
        getDocs(query(collection(db, 'bookSales'), limit(500)))
    ]);
    if (version !== authVersion) return;

    const failed = [];
    if (usersResult.status === 'fulfilled') {
        users = usersResult.value.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else { users = []; failed.push('users'); }

    const collect = (settled, label) => {
        if (settled.status !== 'fulfilled') { failed.push(label); return []; }
        return settled.value.docs.map((d) => ({ id: d.id, uid: d.ref.parent.parent.id, ...d.data() }));
    };
    results = [...collect(resultsResult, 'test results'), ...collect(activitiesResult, 'activities')];
    if (feedbackResult.status === 'fulfilled') {
        feedback = feedbackResult.value.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else { feedback = []; failed.push('feedback'); }

    if (listingsResult.status === 'fulfilled') {
        bookListings = listingsResult.value.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else { bookListings = []; failed.push('book listings'); }
    if (reportsResult.status === 'fulfilled') {
        bookReports = reportsResult.value.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else { bookReports = []; failed.push('book reports'); }
    if (attemptsResult.status === 'fulfilled') {
        bookContactAttempts = attemptsResult.value.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else { bookContactAttempts = []; failed.push('contact-sharing flags'); }
    if (salesResult.status === 'fulfilled') {
        bookSales = salesResult.value.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else { bookSales = []; failed.push('successful sells'); }

    renderAll();
    if (failed.length) {
        setStatus(`Some data could not be loaded (${failed.join(', ')}). This usually means the updated Firestore security rules have not been published yet in Firebase. Publish the latest firestore.rules, then press Refresh data.`, 'warn');
    } else {
        setStatus(`Data loaded. Showing ${users.length} user${users.length === 1 ? '' : 's'}, ${results.length} test attempt${results.length === 1 ? '' : 's'} and ${feedback.length} feedback message${feedback.length === 1 ? '' : 's'}.`);
    }
}

signInButton.addEventListener('click', async () => {
    signInButton.disabled = true;
    setStatus('Signing in with Google…');
    try {
        await setPersistence(auth, browserLocalPersistence);
        await signInWithPopup(auth, googleProvider);
    } catch (error) {
        console.error('Admin sign-in failed.', error);
        setStatus(error.code === 'auth/popup-closed-by-user'
            ? 'Google sign-in was cancelled.'
            : 'Google sign-in failed. Please try again.', 'error');
    } finally {
        signInButton.disabled = false;
    }
});

async function doSignOut() {
    try { await signOut(auth); } catch (error) { console.error('Sign-out failed.', error); }
}
gateSignOutButton.addEventListener('click', doSignOut);
document.getElementById('admin-sign-out').addEventListener('click', doSignOut);
document.getElementById('refresh').addEventListener('click', () => loadData(authVersion));
rangeSelect.addEventListener('change', renderAll);
userSearch.addEventListener('input', renderUsers);
userFilter.addEventListener('change', renderUsers);

onAuthStateChanged(auth, (user) => {
    const version = ++authVersion;
    users = []; results = []; feedback = []; bookListings = []; bookReports = [];
    if (!user) {
        gate.hidden = false;
        panel.hidden = true;
        gateTitle.textContent = 'Admin sign-in';
        gateText.textContent = 'Sign in with Google using the owner account to open the admin panel. Other accounts cannot see any admin data.';
        signInButton.hidden = false;
        gateSignOutButton.hidden = true;
        setStatus();
        return;
    }
    const isAdmin = (user.email || '').toLowerCase() === ADMIN_EMAIL && user.emailVerified;
    if (!isAdmin) {
        gate.hidden = false;
        panel.hidden = true;
        gateTitle.textContent = 'Access denied';
        gateText.textContent = `You are signed in as ${user.email || 'a Google account'}, which is not the owner account. No admin data has been loaded. Sign out and sign in with the owner account.`;
        signInButton.hidden = true;
        gateSignOutButton.hidden = false;
        setStatus();
        return;
    }
    gate.hidden = true;
    panel.hidden = false;
    loadData(version);
});
