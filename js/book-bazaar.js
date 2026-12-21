import { auth, db, googleProvider } from './firebase-client.js';
import { browserLocalPersistence, onAuthStateChanged, setPersistence, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
    addDoc, collection, deleteDoc, doc, getDoc, getDocs, limit, query,
    serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { CONDITIONS, SUBJECTS, filterSortListings, normaliseWhatsApp, ratingLabel, sellerRatings } from './book-bazaar-logic.js';

const $ = (id) => document.getElementById(id);
const statusBox = $('bazaar-status');

let currentUser = null;
let approvedListings = [];
let soldListings = [];
let myListings = [];
let ratingsBySeller = {};
let myRatings = new Set();
let photoData = '';

function setStatus(message = '', kind = '') {
    statusBox.textContent = message;
    statusBox.hidden = !message;
    statusBox.className = `status${kind ? ` is-${kind}` : ''}`;
    if (message) statusBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function starsNode(entry) {
    const wrap = el('span', 'meta');
    if (!entry || !entry.count) {
        wrap.textContent = 'Seller: No rating yet';
        return wrap;
    }
    const full = Math.round(entry.avg);
    const stars = el('span', 'stars');
    stars.setAttribute('aria-hidden', 'true');
    for (let i = 1; i <= 5; i += 1) {
        stars.append(el('span', i <= full ? '' : 'off', '★'));
    }
    wrap.append(document.createTextNode('Seller: '), stars,
        document.createTextNode(` ${ratingLabel(entry)}`));
    return wrap;
}

function isExpired(listing) {
    // Listings older than 60 days are hidden from buyers until renewed.
    const created = listing.createdAt?.toDate ? listing.createdAt.toDate().getTime() : 0;
    return created > 0 && Date.now() - created > 60 * 24 * 60 * 60 * 1000;
}

function bookCard(listing, mode) {
    const card = el('article', 'book');
    if (listing.photoData) {
        const img = el('img', 'photo');
        img.src = listing.photoData;
        img.alt = `Photo of ${listing.title || 'book'}`;
        img.loading = 'lazy';
        card.append(img);
    } else {
        const noPhoto = el('div', 'no-photo');
        const icon = el('i', 'fa-solid fa-book');
        icon.setAttribute('aria-hidden', 'true');
        noPhoto.append(icon);
        card.append(noPhoto);
    }

    const body = el('div', 'body');
    const tags = el('div', 'tags');
    if (listing.featured) tags.append(el('span', 'tag featured', 'Featured'));
    tags.append(el('span', 'tag', listing.subject || 'Book'));
    tags.append(el('span', 'tag', listing.condition || ''));
    if (mode === 'sold') tags.append(el('span', 'tag sold', 'Sold'));
    if (mode === 'mine') {
        const label = { pending: 'Waiting for approval', approved: 'Live', rejected: 'Not approved', sold: 'Sold' }[listing.status] || listing.status;
        tags.append(el('span', `tag ${listing.status === 'approved' ? 'approved' : listing.status === 'pending' ? 'pending' : 'sold'}`, label));
    }
    body.append(tags, el('h3', '', listing.title || 'Untitled book'));

    const metaParts = [listing.author, listing.edition, listing.district].filter(Boolean);
    if (metaParts.length) body.append(el('p', 'meta', metaParts.join(' · ')));
    body.append(el('p', 'meta', `Seller: ${listing.sellerName || 'CA student'}`));
    body.append(starsNode(ratingsBySeller[listing.sellerUid]));

    const price = el('p', 'price', `BDT ${Number(listing.price || 0).toLocaleString('en-IN')}`);
    if (listing.negotiable) price.append(el('small', '', '  (negotiable)'));
    body.append(price);

    const actions = el('div', 'actions');
    if (mode === 'browse') {
        const contact = el('button', 'btn small', currentUser ? 'Contact on WhatsApp' : 'Sign in to contact');
        contact.type = 'button';
        contact.addEventListener('click', () => contactSeller(listing, contact));
        const report = el('button', 'btn small light', 'Report');
        report.type = 'button';
        report.addEventListener('click', () => reportListing(listing, report));
        actions.append(contact, report);
    } else if (mode === 'sold') {
        actions.append(rateControls(listing));
    } else if (mode === 'mine') {
        if (listing.status === 'approved') {
            const soldBtn = el('button', 'btn small', 'Mark as sold');
            soldBtn.type = 'button';
            soldBtn.addEventListener('click', () => markSold(listing, soldBtn));
            actions.append(soldBtn);
        }
        if (listing.status === 'approved' || listing.status === 'pending') {
            const priceBtn = el('button', 'btn small light', 'Edit price');
            priceBtn.type = 'button';
            priceBtn.addEventListener('click', () => editPrice(listing, priceBtn));
            actions.append(priceBtn);
        }
        const del = el('button', 'btn small danger', 'Delete');
        del.type = 'button';
        del.addEventListener('click', () => deleteListing(listing, del));
        actions.append(del);
    }
    body.append(actions);
    card.append(body);
    return card;
}

function rateControls(listing) {
    const wrap = el('div');
    if (!currentUser) {
        wrap.append(el('span', 'meta', 'Sign in to rate this seller.'));
        return wrap;
    }
    if (listing.sellerUid === currentUser.uid) {
        wrap.append(el('span', 'meta', 'Your book — buyers can rate you here.'));
        return wrap;
    }
    if (myRatings.has(listing.id)) {
        wrap.append(el('span', 'meta', 'You rated this seller. Thank you!'));
        return wrap;
    }
    wrap.append(el('span', 'meta', 'Rate seller: '));
    const row = el('span', 'rate-row');
    const buttons = [];
    for (let star = 1; star <= 5; star += 1) {
        const btn = el('button', '', '★');
        btn.type = 'button';
        btn.setAttribute('aria-label', `Rate seller ${star} star${star === 1 ? '' : 's'}`);
        btn.addEventListener('mouseenter', () => buttons.forEach((b, i) => b.classList.toggle('on', i < star)));
        btn.addEventListener('mouseleave', () => buttons.forEach((b) => b.classList.remove('on')));
        btn.addEventListener('click', () => rateSeller(listing, star, buttons));
        buttons.push(btn);
        row.append(btn);
    }
    wrap.append(row);
    return wrap;
}

async function rateSeller(listing, stars, buttons) {
    if (!window.confirm(`Rate this seller ${stars} star${stars === 1 ? '' : 's'}? You can rate each sold book only once.`)) return;
    buttons.forEach((b) => { b.disabled = true; });
    try {
        await setDoc(doc(db, 'bookRatings', `${listing.id}_${currentUser.uid}`), {
            listingId: listing.id,
            sellerUid: listing.sellerUid,
            buyerUid: currentUser.uid,
            stars,
            createdAt: serverTimestamp()
        });
        myRatings.add(listing.id);
        await loadRatings();
        renderAll();
        setStatus('Thank you! Your rating helps other students buy with confidence.');
    } catch (error) {
        console.error('Unable to save rating.', error);
        buttons.forEach((b) => { b.disabled = false; });
        setStatus(error.code === 'permission-denied'
            ? 'Rating could not be saved. You may be restricted, or the updated security rules are not published yet.'
            : 'Rating could not be saved. Check your connection and try again.', 'error');
    }
}

async function contactSeller(listing, button) {
    if (!currentUser) {
        await signIn();
        return;
    }
    if (listing.sellerUid === currentUser.uid) {
        setStatus('This is your own listing.', 'warn');
        return;
    }
    button.disabled = true;
    try {
        const snap = await getDoc(doc(db, 'bookContacts', listing.id));
        const whatsapp = snap.exists() ? normaliseWhatsApp(snap.data().whatsapp) : '';
        if (!whatsapp) {
            setStatus('Seller contact is unavailable for this listing.', 'warn');
            return;
        }
        const text = encodeURIComponent(
            `Hello! I saw your book "${listing.title}" (BDT ${listing.price}) on Road to CA Buy/Sell. Is it still available?`);
        window.open(`https://wa.me/${whatsapp}?text=${text}`, '_blank', 'noopener');
    } catch (error) {
        console.error('Unable to load seller contact.', error);
        setStatus(error.code === 'permission-denied'
            ? 'Contact could not be loaded. You may be restricted, or the updated security rules are not published yet.'
            : 'Contact could not be loaded. Check your connection and try again.', 'error');
    } finally {
        button.disabled = false;
    }
}

async function reportListing(listing, button) {
    if (!currentUser) {
        await signIn();
        return;
    }
    const reason = window.prompt('Why are you reporting this listing? (e.g. wrong price, fake book, bad behaviour)', '');
    if (reason === null) return;
    if (!reason.trim()) {
        setStatus('Please write a short reason so the owner can check.', 'warn');
        return;
    }
    button.disabled = true;
    try {
        await addDoc(collection(db, 'bookReports'), {
            listingId: listing.id,
            reporterUid: currentUser.uid,
            reason: reason.trim().slice(0, 500),
            status: 'new',
            createdAt: serverTimestamp()
        });
        setStatus('Thank you. The Road to CA owner will check this listing.');
    } catch (error) {
        console.error('Unable to report listing.', error);
        setStatus('Report could not be sent. Check your connection and try again.', 'error');
    } finally {
        button.disabled = false;
    }
}

async function markSold(listing, button) {
    if (!window.confirm('Mark this book as sold? It will move to "Recently sold" and the buyer can rate you.')) return;
    button.disabled = true;
    try {
        await updateDoc(doc(db, 'bookListings', listing.id), {
            status: 'sold', updatedAt: serverTimestamp()
        });
        setStatus('Marked as sold. Congratulations on your sale!');
        await loadListings();
        await loadMine();
        renderAll();
    } catch (error) {
        console.error('Unable to mark sold.', error);
        button.disabled = false;
        setStatus('Could not mark as sold. Check your connection and try again.', 'error');
    }
}

async function editPrice(listing, button) {
    const raw = window.prompt('New price in BDT:', String(listing.price));
    if (raw === null) return;
    const price = Math.round(Number(raw));
    if (!Number.isFinite(price) || price < 1 || price > 100000) {
        setStatus('Please enter a valid price between BDT 1 and BDT 100,000.', 'warn');
        return;
    }
    button.disabled = true;
    try {
        await updateDoc(doc(db, 'bookListings', listing.id), { price, updatedAt: serverTimestamp() });
        setStatus('Price updated.');
        await loadListings();
        await loadMine();
        renderAll();
    } catch (error) {
        console.error('Unable to edit price.', error);
        button.disabled = false;
        setStatus('Price could not be updated. Check your connection and try again.', 'error');
    }
}

async function deleteListing(listing, button) {
    if (!window.confirm('Delete this listing permanently?')) return;
    button.disabled = true;
    try {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'bookListings', listing.id));
        batch.delete(doc(db, 'bookContacts', listing.id));
        await batch.commit();
        setStatus('Listing deleted.');
        await loadListings();
        await loadMine();
        renderAll();
    } catch (error) {
        console.error('Unable to delete listing.', error);
        button.disabled = false;
        setStatus('Listing could not be deleted. Check your connection and try again.', 'error');
    }
}

function currentFilters() {
    return {
        search: $('filter-search').value,
        subject: $('filter-subject').value,
        district: $('filter-district').value,
        condition: $('filter-condition').value,
        sort: $('filter-sort').value
    };
}

function renderAll() {
    const visible = filterSortListings(
        approvedListings.filter((l) => !isExpired(l)), ratingsBySeller, currentFilters());
    $('listing-grid').replaceChildren(...visible.map((l) => bookCard(l, 'browse')));
    $('listing-empty').hidden = visible.length > 0;
    $('listing-count').textContent = visible.length
        ? `${visible.length} book${visible.length === 1 ? '' : 's'} available`
        : '';

    const sold = [...soldListings]
        .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0))
        .slice(0, 12);
    $('sold-head').hidden = sold.length === 0;
    $('sold-grid').replaceChildren(...sold.map((l) => bookCard(l, 'sold')));

    $('my-head').hidden = !currentUser;
    $('my-grid').replaceChildren(...(currentUser ? myListings.map((l) => bookCard(l, 'mine')) : []));
}

function fillDistrictOptions() {
    const districts = [...new Set(approvedListings.map((l) => (l.district || '').trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b));
    const select = $('filter-district');
    const current = select.value;
    select.replaceChildren(el('option', '', 'All districts'),
        ...districts.map((d) => { const o = el('option', '', d); o.value = d; return o; }));
    select.value = districts.includes(current) ? current : '';
    const datalist = $('district-list');
    datalist.replaceChildren(...districts.map((d) => { const o = el('option'); o.value = d; return o; }));
}

async function loadListings() {
    const [approvedSnap, soldSnap] = await Promise.all([
        getDocs(query(collection(db, 'bookListings'), where('status', '==', 'approved'), limit(300))),
        getDocs(query(collection(db, 'bookListings'), where('status', '==', 'sold'), limit(100)))
    ]);
    approvedListings = approvedSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    soldListings = soldSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    fillDistrictOptions();
}

async function loadRatings() {
    const snap = await getDocs(query(collection(db, 'bookRatings'), limit(2000)));
    const ratings = snap.docs.map((d) => d.data());
    ratingsBySeller = sellerRatings(ratings);
    myRatings = new Set(currentUser
        ? ratings.filter((r) => r.buyerUid === currentUser.uid).map((r) => r.listingId)
        : []);
}

async function loadMine() {
    if (!currentUser) { myListings = []; return; }
    const snap = await getDocs(query(
        collection(db, 'bookListings'), where('sellerUid', '==', currentUser.uid), limit(100)));
    myListings = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
}

async function refresh() {
    try {
        await Promise.all([loadListings(), loadRatings(), loadMine()]);
        renderAll();
    } catch (error) {
        console.error('Unable to load Buy/Sell.', error);
        approvedListings = []; soldListings = [];
        renderAll();
        setStatus(error.code === 'permission-denied'
            ? 'Books could not be loaded. The updated Firestore security rules may not be published yet in Firebase.'
            : 'Books could not be loaded. Check your connection and refresh the page.', 'warn');
    }
}

// Compress the chosen photo in the browser so listings stay small and free.
function compressPhoto(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const maxSide = 800;
            const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            let quality = 0.72;
            let data = canvas.toDataURL('image/jpeg', quality);
            while (data.length > 170000 && quality > 0.35) {
                quality -= 0.12;
                data = canvas.toDataURL('image/jpeg', quality);
            }
            resolve(data.length <= 180000 ? data : '');
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad-image')); };
        img.src = url;
    });
}

async function submitListing(event) {
    event.preventDefault();
    if (!currentUser) { await signIn(); return; }
    const whatsapp = normaliseWhatsApp($('sell-whatsapp').value);
    if (!whatsapp) {
        setStatus('Please enter a valid Bangladeshi WhatsApp number, like 01XXXXXXXXX.', 'warn');
        return;
    }
    const price = Math.round(Number($('sell-price').value));
    if (!Number.isFinite(price) || price < 1 || price > 100000) {
        setStatus('Please enter a valid price between BDT 1 and BDT 100,000.', 'warn');
        return;
    }
    const submit = $('sell-submit');
    submit.disabled = true;
    try {
        const listingRef = doc(collection(db, 'bookListings'));
        const batch = writeBatch(db);
        batch.set(listingRef, {
            title: $('sell-title').value.trim().slice(0, 140),
            subject: $('sell-subject').value,
            author: $('sell-author').value.trim().slice(0, 100),
            edition: $('sell-edition').value.trim().slice(0, 60),
            condition: $('sell-condition').value,
            price,
            negotiable: $('sell-negotiable').checked,
            district: $('sell-district').value.trim().slice(0, 60),
            photoData,
            sellerUid: currentUser.uid,
            sellerName: (currentUser.displayName || 'CA student').slice(0, 120),
            status: 'pending',
            featured: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        // Contact number lives in its own collection so it is never public.
        batch.set(doc(db, 'bookContacts', listingRef.id), {
            sellerUid: currentUser.uid,
            whatsapp,
            updatedAt: serverTimestamp()
        });
        await batch.commit();
        event.target.reset();
        photoData = '';
        $('photo-preview').hidden = true;
        setStatus('Listing submitted! It will appear in Buy/Sell after the owner approves it. You can see it under "My listings" below.');
        await loadMine();
        renderAll();
    } catch (error) {
        console.error('Unable to submit listing.', error);
        setStatus(error.code === 'permission-denied'
            ? 'Listing could not be submitted. You may be restricted, or the updated security rules are not published yet.'
            : 'Listing could not be submitted. Check your connection and try again.', 'error');
    } finally {
        submit.disabled = false;
    }
}

async function signIn() {
    try {
        await setPersistence(auth, browserLocalPersistence);
        await signInWithPopup(auth, googleProvider);
    } catch (error) {
        console.error('Sign-in failed.', error);
        setStatus(error.code === 'auth/popup-closed-by-user'
            ? 'Google sign-in was cancelled.'
            : 'Google sign-in failed. Please try again.', 'error');
    }
}

function initFormOptions() {
    const subjectFilter = $('filter-subject');
    const sellSubject = $('sell-subject');
    SUBJECTS.forEach((s) => {
        const a = el('option', '', s); a.value = s; subjectFilter.append(a);
        const b = el('option', '', s); b.value = s; sellSubject.append(b);
    });
    const conditionFilter = $('filter-condition');
    const sellCondition = $('sell-condition');
    CONDITIONS.forEach((c) => {
        const a = el('option', '', c); a.value = c; conditionFilter.append(a);
        const b = el('option', '', c); b.value = c; sellCondition.append(b);
    });
}

initFormOptions();
['filter-search', 'filter-subject', 'filter-district', 'filter-condition', 'filter-sort']
    .forEach((id) => $(id).addEventListener('input', renderAll));
$('filters').addEventListener('submit', (e) => e.preventDefault());
$('sell-form').addEventListener('submit', submitListing);
$('sell-scroll').addEventListener('click', () => $('sell').scrollIntoView({ behavior: 'smooth' }));
$('sell-sign-in').addEventListener('click', signIn);
$('auth-button').addEventListener('click', async () => {
    if (currentUser) {
        try { await signOut(auth); } catch (error) { console.error('Sign-out failed.', error); }
    } else {
        await signIn();
    }
});
$('sell-photo').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    photoData = '';
    $('photo-preview').hidden = true;
    if (!file) return;
    try {
        photoData = await compressPhoto(file);
        if (!photoData) {
            setStatus('That photo is too large even after compression. Please choose a smaller photo, or submit without a photo.', 'warn');
            event.target.value = '';
            return;
        }
        const preview = $('photo-preview');
        preview.src = photoData;
        preview.hidden = false;
    } catch (error) {
        console.error('Unable to read photo.', error);
        setStatus('That photo could not be read. Please choose another image.', 'warn');
        event.target.value = '';
    }
});

onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    $('auth-label').textContent = user ? `Sign out (${user.displayName || user.email || 'student'})` : 'Sign in with Google';
    $('auth-note').textContent = user
        ? 'You are signed in. You can sell books, contact sellers and rate sellers.'
        : 'Sign in to sell a book, contact sellers and rate sellers. Browsing is open to everyone.';
    $('sell-signed-out').hidden = Boolean(user);
    $('sell-form').hidden = !user;
    await refresh();
});
