import { auth, db, googleProvider } from './firebase-client.js';
import { browserLocalPersistence, onAuthStateChanged, setPersistence, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
    addDoc, collection, deleteDoc, doc, getDoc, getDocs, increment, limit,
    onSnapshot, query, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
    CONDITIONS, MAX_POSTS_PER_MONTH, REACTIONS, REACTION_EMOJI, REACTION_LABELS, SUBJECTS,
    canPostThisMonth, chatIdFor, dealState, contactAttemptState, detectContactSharing,
    filterSortListings, monthParts, nextReaction, parseVideoLink, postCounterId,
    postsLeftThisMonth, ratingLabel, sellerRatings, validMessage, validateImages,
    validateNoContact
} from './book-bazaar-logic.js';

const $ = (id) => document.getElementById(id);
const statusBox = $('bazaar-status');
const BATCH = 10;

let currentUser = null;
let myPremium = false;
function premiumBadge() { const b = el('span', 'premium-badge', 'PREMIUM'); b.title = 'Premium member'; b.setAttribute('aria-label', 'Premium member'); return b; }
async function refreshMyPremium(user) { myPremium = Boolean(user && (user.email || '').toLowerCase() === 'mjhmbrur@gmail.com'); if (user && !myPremium) { try { const snap = await getDoc(doc(db, 'users', user.uid)); myPremium = snap.exists() && snap.data().premium === true; } catch (e) { /* badge only */ } } }
let approvedListings = [];
let soldListings = [];
let myListings = [];
let ratingsBySeller = {};
let myRatings = new Set();
let myReactions = new Map(); // listingId -> type
let photosData = [];
let visibleCount = BATCH;
let postCount = 0;
let detailsListing = null;
let currentChat = null; // {id, listingId, buyerUid, sellerUid, title}
let unsubMessages = null;
let unsubInbox = null;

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
function btn(label, cls, fn) {
    const b = el('button', cls, label); b.type = 'button';
    b.addEventListener('click', () => fn(b)); return b;
}
function starsText(entry) {
    return entry && entry.count ? `Seller ★${entry.avg.toFixed(1)}` : 'Seller: no rating yet';
}
function isExpired(l) {
    const c = l.createdAt?.toDate ? l.createdAt.toDate().getTime() : 0;
    return c > 0 && Date.now() - c > 60 * 24 * 60 * 60 * 1000;
}
function findListing(id) {
    return [...approvedListings, ...soldListings, ...myListings].find((l) => l.id === id);
}
/* ---------- chat identity (Messenger-style names) ---------- */
function cleanName(name, fallback = 'CA student') {
    const n = String(name || '').trim().slice(0, 120);
    return n || fallback;
}
function nameInitial(name) {
    const n = cleanName(name, 'S');
    return (n.match(/[\p{L}\p{N}]/u) || ['S'])[0].toUpperCase();
}
function avatarEl(name, photo, small = false) {
    const a = el('span', `avatar${small ? ' small' : ''}`, nameInitial(name));
    a.setAttribute('aria-hidden', 'true');
    if (photo) {
        const img = document.createElement('img');
        img.src = photo; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.loading = 'lazy';
        img.addEventListener('error', () => img.remove());
        a.replaceChildren(img);
    }
    return a;
}
function setAvatar(node, name, photo) {
    if (!node) return;
    node.replaceChildren(...avatarEl(name, photo).childNodes);
    if (!node.childNodes.length) node.textContent = nameInitial(name);
}
// Who is on the other side of this chat, from the names stored on the
// chat document. Fallbacks: the listing's seller name, then a plain
// role label. (Other students' profile documents are private in the
// rules, so names/photos are stored on the chat itself at creation.)
function otherParty(chat) {
    if (!chat || !currentUser) return { name: 'CA student', photo: '', role: 'Student' };
    const iAmBuyer = currentUser.uid === chat.buyerUid;
    const listing = chat.listingId ? findListing(chat.listingId) : null;
    const name = iAmBuyer
        ? cleanName(chat.sellerName || listing?.sellerName, 'Seller')
        : cleanName(chat.buyerName, 'Buyer');
    return {
        name,
        photo: (iAmBuyer ? chat.sellerPhoto : chat.buyerPhoto) || '',
        premium: iAmBuyer ? (chat.sellerPremium === true || listing?.sellerPremium === true) : chat.buyerPremium === true,
        role: iAmBuyer ? 'Seller' : 'Buyer'
    };
}
function myChatName() { return cleanName(currentUser?.displayName); }
function renderChatHeader(chat) {
    if (!chat) return;
    const other = otherParty(chat);
    const chatTitle = $('chat-title'); chatTitle.textContent = other.name; if (other.premium) chatTitle.appendChild(premiumBadge());
    const price = Number(chat.listingPrice) > 0 ? ` · BDT ${Number(chat.listingPrice).toLocaleString('en-IN')}` : '';
    $('chat-subtitle').textContent = `${other.role} · ${chat.listingTitle || chat.title || 'Book'}${price}`;
    setAvatar($('chat-avatar'), other.name, other.photo);
}


/* ---------- seller profile (Facebook-style post header) ---------- */
function timeAgo(listing) {
    const t = listing.createdAt?.toDate ? listing.createdAt.toDate().getTime() : 0;
    if (!t) return '';
    const mins = Math.max(1, Math.round((Date.now() - t) / 60000));
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.round(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function ratingText(sellerUid) {
    const r = ratingsBySeller[sellerUid];
    return r && r.count ? `★ ${r.avg.toFixed(1)} (${r.count})` : 'No rating yet';
}
function sellerWho(listing, metaText) {
    const who = el('span', 'who');
    const sellerNameEl = el('span', 'seller-name', cleanName(listing.sellerName)); if (listing.sellerPremium === true) sellerNameEl.appendChild(premiumBadge()); who.append(sellerNameEl);
    const meta = el('span', 'seller-meta');
    const rate = el('span', 'rate', ratingText(listing.sellerUid));
    meta.append(document.createTextNode(metaText ? `${metaText} · ` : ''), rate);
    who.append(meta);
    return who;
}
function sellerHeader(listing) {
    const head = el('button', 'seller-head');
    head.type = 'button';
    head.setAttribute('aria-label', `View seller profile of ${cleanName(listing.sellerName)}`);
    const meta = [timeAgo(listing), listing.district].filter(Boolean).join(' · ');
    head.append(avatarEl(listing.sellerName, listing.sellerPhoto),
        sellerWho(listing, meta), el('span', 'chev', '›'));
    head.addEventListener('click', () => openSellerProfile(listing));
    return head;
}
function sellerPosts(sellerUid) {
    const seen = new Set(); const posts = [];
    [...approvedListings, ...soldListings, ...myListings].forEach((l) => {
        if (l.sellerUid !== sellerUid || seen.has(l.id)) return;
        if (!['approved', 'sold'].includes(l.status) && !(currentUser && currentUser.uid === sellerUid)) return;
        seen.add(l.id); posts.push(l);
    });
    return posts.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
}
function openSellerProfile(listing) {
    const name = cleanName(listing.sellerName);
    const posts = sellerPosts(listing.sellerUid);
    const live = posts.filter((l) => l.status === 'approved');
    const soldCount = posts.filter((l) => l.status === 'sold').length;
    const r = ratingsBySeller[listing.sellerUid];
    const body = $('seller-body');
    const hero = el('div', 'profile-hero');
    const av = avatarEl(name, listing.sellerPhoto); av.classList.add('large');
    const heroName = el('h3', '', name); if (listing.sellerPremium === true) heroName.appendChild(premiumBadge()); hero.append(av, heroName,
        el('p', 'meta', r && r.count
            ? `★ ${r.avg.toFixed(1)} average · ${r.count} buyer rating${r.count === 1 ? '' : 's'}`
            : 'No buyer rating yet'));
    const stats = el('div', 'profile-stats');
    stats.append(el('span', '', `${live.length} book${live.length === 1 ? '' : 's'} for sale`),
        el('span', '', `${soldCount} sold`));
    if (listing.district) stats.append(el('span', '', `📍 ${listing.district}`));
    hero.append(stats);
    body.replaceChildren(hero, el('h3', '', 'Posts by this seller'));
    if (!posts.length) body.append(el('p', 'meta', 'No posts to show right now.'));
    posts.forEach((post) => {
        const row = el('button', 'profile-post'); row.type = 'button';
        if (post.photoData) {
            const img = el('img'); img.src = post.photoData; img.alt = ''; img.loading = 'lazy';
            row.append(img);
        }
        const who = el('span', 'who');
        who.append(el('span', 't', post.title || 'Untitled book'),
            el('span', 'meta', `BDT ${Number(post.price || 0).toLocaleString('en-IN')} · ${post.status === 'sold' ? 'Sold' : post.status === 'approved' ? 'For sale' : post.status} · ${timeAgo(post)}`));
        row.append(who, el('span', 'chev', '›'));
        row.addEventListener('click', () => { $('seller-overlay').hidden = true; openDetails(post); });
        body.append(row);
    });
    body.append(el('p', 'meta', 'To message this seller, open a book post above and tap Message. Chat stays inside Road To CA.'));
    $('seller-overlay').hidden = false;
}

/* ---------- tabs ---------- */
function showTab(which) {
    const buy = which === 'buy';
    $('panel-buy').hidden = !buy;
    $('panel-sell').hidden = buy;
    $('tab-buy').classList.toggle('active', buy);
    $('tab-sell').classList.toggle('active', !buy);
    $('main-tabs').classList.toggle('sell', !buy);
    $('tab-buy').setAttribute('aria-selected', String(buy));
    $('tab-sell').setAttribute('aria-selected', String(!buy));
}

/* ---------- cards ---------- */
function actionBar(listing) {
    const bar = el('div', 'post-actions');
    bar.append(btn('📖 Details', '', () => openDetails(listing)));
    bar.append(btn('💬 Message', '', () => openChatForListing(listing)));
    bar.append(reactionWrap(listing));
    return bar;
}
function reactionWrap(listing) {
    const wrap = el('div', 'react-wrap');
    const mineType = myReactions.get(listing.id);
    const label = mineType ? REACTION_LABELS[mineType].split(' ')[1] : 'Like';
    const button = el('button', `react-btn${mineType ? ` r-${mineType}` : ''}`);
    button.type = 'button';
    const icon = el('span', 'ric', mineType ? REACTION_EMOJI[mineType] : '👍');
    button.append(icon, document.createTextNode(` ${label} ${listing.reactionCount || 0}`));
    button.setAttribute('aria-label', 'React to this post. Hover or long-press for more reactions.');
    const picker = el('div', 'reaction-picker');
    REACTIONS.forEach((type) => {
        const b = el('button', '', REACTION_EMOJI[type]);
        b.type = 'button';
        b.dataset.l = REACTION_LABELS[type].split(' ')[1];
        b.title = b.dataset.l;
        b.setAttribute('aria-label', `React ${b.dataset.l}`);
        b.addEventListener('click', async (event) => {
            event.stopPropagation();
            wrap.classList.remove('open');
            wrap.classList.add('pop');
            await setReaction(listing, type);
        });
        picker.append(b);
    });
    wrap.append(button, picker);
    // Facebook-style: hover (PC) or long-press (mobile) opens the picker;
    // a plain tap toggles Like, tapping again removes the reaction.
    wrap.addEventListener('mouseenter', () => wrap.classList.add('open'));
    wrap.addEventListener('mouseleave', () => wrap.classList.remove('open'));
    let pressTimer = null;
    button.addEventListener('touchstart', () => {
        pressTimer = setTimeout(() => { wrap.classList.add('open'); wrap.dataset.held = '1'; }, 350);
    }, { passive: true });
    button.addEventListener('touchend', () => clearTimeout(pressTimer));
    document.addEventListener('touchstart', (event) => {
        if (!wrap.contains(event.target)) wrap.classList.remove('open');
    }, { passive: true });
    button.addEventListener('click', async () => {
        if (wrap.dataset.held) { wrap.dataset.held = ''; return; }
        wrap.classList.add('pop');
        await setReaction(listing, myReactions.get(listing.id) || 'like');
    });
    return wrap;
}
async function setReaction(listing, tapped) {
    if (!currentUser) { await signIn(); return; }
    const current = myReactions.get(listing.id) || null;
    const next = nextReaction(current, tapped);
    const ref = doc(db, 'bookListings', listing.id, 'reactions', currentUser.uid);
    const listingRef = doc(db, 'bookListings', listing.id);
    try {
        const batch = writeBatch(db);
        if (next === null) {
            batch.delete(ref);
            batch.update(listingRef, { reactionCount: increment(-1) });
            myReactions.delete(listing.id);
            listing.reactionCount = Math.max(0, (listing.reactionCount || 0) - 1);
        } else {
            batch.set(ref, { type: next, createdAt: serverTimestamp() });
            if (!current) {
                batch.update(listingRef, { reactionCount: increment(1) });
                listing.reactionCount = (listing.reactionCount || 0) + 1;
            }
            myReactions.set(listing.id, next);
        }
        await batch.commit();
        renderAll();
        if (detailsListing && detailsListing.id === listing.id) renderDetailsActions();
    } catch (error) {
        console.error('Reaction failed.', error);
        setStatus('Reaction could not be saved. You may be restricted, or the updated security rules are not published yet.', 'error');
    }
}

function bookCard(listing, mode) {
    const card = el('article', 'book');
    const wrap = el('div', 'photo-wrap');
    if (listing.photoData) {
        const img = el('img', 'photo');
        img.src = listing.photoData; img.alt = `Photo of ${listing.title || 'book'}`;
        img.loading = 'lazy'; wrap.append(img);
    } else {
        const noPhoto = el('div', 'no-photo');
        const icon = el('i', 'fa-solid fa-book'); icon.setAttribute('aria-hidden', 'true');
        noPhoto.append(icon); wrap.append(noPhoto);
    }
    if (listing.videoUrl) wrap.append(el('span', 'video-badge', '▶ Video'));
    card.append(sellerHeader(listing), wrap);

    const body = el('div', 'body');
    const price = el('p', 'price', `BDT ${Number(listing.price || 0).toLocaleString('en-IN')}`);
    if (listing.negotiable) price.append(el('small', '', '  (negotiable)'));
    body.append(price, el('h3', '', listing.title || 'Untitled book'));
    const photos = listing.imageCount ? ` · ${listing.imageCount} photos` : '';
    body.append(el('p', 'meta',
        `${listing.subject || ''} · ${listing.condition || ''}${photos}`));
    if (mode === 'mine') {
        const label = { pending: 'Waiting for approval', approved: 'Live', rejected: 'Not approved', sold: 'Sold' }[listing.status] || listing.status;
        const tags = el('div', 'tags');
        tags.append(el('span', `tag ${listing.status === 'approved' ? 'approved' : listing.status === 'pending' ? 'pending' : 'sold'}`, label));
        body.append(tags);
    }
    if (mode === 'browse') {
        body.append(actionBar(listing));
    } else if (mode === 'sold') {
        body.append(btn('Details', 'btn small light', () => openDetails(listing)), rateControls(listing));
    } else if (mode === 'mine') {
        const actions = el('div', 'actions');
        actions.append(btn('Details', 'btn small light', () => openDetails(listing)));
        if (listing.status === 'approved') actions.append(btn('Mark as sold', 'btn small', (b) => markSold(listing, b)));
        if (listing.status === 'approved' || listing.status === 'pending') actions.append(btn('Edit price', 'btn small light', (b) => editPrice(listing, b)));
        actions.append(btn('Delete', 'btn small danger', (b) => deleteListing(listing, b)));
        body.append(actions);
    }
    card.append(body);
    return card;
}

function rateControls(listing) {
    const wrap = el('div');
    if (!currentUser) { wrap.append(el('span', 'meta', 'Sign in to rate this seller.')); return wrap; }
    if (listing.status === 'sold') { setStatus('This book is sold — messaging is closed.', 'warn'); return; }
    if (listing.sellerUid === currentUser.uid) { wrap.append(el('span', 'meta', 'Your book — buyers can rate you here.')); return wrap; }
    if (myRatings.has(listing.id)) { wrap.append(el('span', 'meta', 'You rated this seller. Thank you!')); return wrap; }
    wrap.append(el('span', 'meta', 'Rate seller: '));
    const row = el('span', 'rate-row'); const buttons = [];
    for (let star = 1; star <= 5; star += 1) {
        const b = el('button', '', '★'); b.type = 'button';
        b.setAttribute('aria-label', `Rate seller ${star} star${star === 1 ? '' : 's'}`);
        b.addEventListener('mouseenter', () => buttons.forEach((x, i) => x.classList.toggle('on', i < star)));
        b.addEventListener('mouseleave', () => buttons.forEach((x) => x.classList.remove('on')));
        b.addEventListener('click', () => rateSeller(listing, star, buttons));
        buttons.push(b); row.append(b);
    }
    wrap.append(row); return wrap;
}
async function rateSeller(listing, stars, buttons) {
    if (!window.confirm(`Rate this seller ${stars} star${stars === 1 ? '' : 's'}? You can rate each sold book only once.`)) return;
    buttons.forEach((b) => { b.disabled = true; });
    try {
        await setDoc(doc(db, 'bookRatings', `${listing.id}_${currentUser.uid}`), {
            listingId: listing.id, sellerUid: listing.sellerUid,
            buyerUid: currentUser.uid, stars, createdAt: serverTimestamp()
        });
        myRatings.add(listing.id);
        await loadRatings(); renderAll();
        setStatus('Thank you! Your rating helps other students buy with confidence.');
    } catch (error) {
        console.error('Unable to save rating.', error);
        buttons.forEach((b) => { b.disabled = false; });
        setStatus('Rating could not be saved. You may be restricted, or the updated security rules are not published yet.', 'error');
    }
}

/* ---------- details ---------- */
async function openDetails(listing) {
    detailsListing = listing;
    $('details-title').textContent = listing.title || 'Book details';
    const body = $('details-body');
    body.replaceChildren(el('p', 'meta', 'Loading…'));
    $('details-overlay').hidden = false;

    const gallery = el('div', 'gallery');
    if (listing.photoData) {
        const img = el('img'); img.src = listing.photoData; img.alt = 'Book cover photo'; img.loading = 'lazy';
        gallery.append(img);
    }
    body.replaceChildren(gallery);
    // Extra photos load only here (lite feed stays fast).
    if (listing.imageCount > 1) {
        try {
            const snap = await getDocs(query(collection(db, 'bookListings', listing.id, 'images'), limit(6)));
            snap.docs.map((d) => d.data()).sort((a, b) => (a.order || 0) - (b.order || 0))
                .forEach((im) => {
                    if (!im.dataUrl || im.order === 0) return;
                    const img = el('img'); img.src = im.dataUrl; img.alt = 'Book photo'; img.loading = 'lazy';
                    gallery.append(img);
                });
        } catch (error) { console.error('Photos failed.', error); }
    }
    const video = parseVideoLink(listing.videoUrl || '');
    if (video) {
        const box = el('div', 'video-box');
        box.append(btn('▶ Watch seller verification video', 'btn gold', (b) => {
            const frame = document.createElement('iframe');
            frame.src = `${video.embedUrl}?rel=0`;
            frame.allow = 'accelerometer; autoplay; encrypted-media; picture-in-picture';
            frame.allowFullscreen = true; frame.title = 'Seller verification video';
            box.replaceChildren(frame);
        }));
        body.append(box);
    }
    const price = el('p', 'price', `BDT ${Number(listing.price || 0).toLocaleString('en-IN')}${listing.negotiable ? ' (negotiable)' : ''}`);
    body.append(price);
    body.append(el('p', 'meta', [listing.subject, listing.author, listing.edition, listing.condition, listing.district].filter(Boolean).join(' · ')));
    const sellerCard = el('button', 'seller-card'); sellerCard.type = 'button';
    sellerCard.setAttribute('aria-label', `View seller profile of ${cleanName(listing.sellerName)}`);
    sellerCard.append(avatarEl(listing.sellerName, listing.sellerPhoto),
        sellerWho(listing, listing.district || ''), el('span', 'chev', 'View profile ›'));
    sellerCard.addEventListener('click', () => openSellerProfile(listing));
    body.append(sellerCard);
    if (listing.description) body.append(el('p', '', listing.description));
    const actionsHost = el('div'); actionsHost.id = 'details-actions';
    body.append(actionsHost);
    renderDetailsActions();
    const extra = el('div', 'actions'); extra.style.display = 'flex'; extra.style.gap = '.5rem'; extra.style.margin = '.6rem 0';
    extra.append(btn('💬 Message Seller', 'btn gold', () => openChatForListing(listing)));
    extra.append(btn('Report', 'btn small light', (b) => reportTarget({ listingId: listing.id, type: 'post' }, b)));
    body.append(extra);
}
function renderDetailsActions() {
    const host = $('details-actions');
    if (host && detailsListing) host.replaceChildren(actionBar(detailsListing));
}
/* ---------- chat ---------- */
async function openChatForListing(listing) {
    if (!currentUser) { await signIn(); return; }
    if (listing.sellerUid === currentUser.uid) { setStatus('This is your own listing. Buyer messages appear in My chats (SELL tab).', 'warn'); return; }
    if (listing.status && listing.status !== 'approved') { setStatus('This book is sold or not available anymore, so messaging is closed.', 'warn'); return; }
    const chatId = chatIdFor(listing.id, currentUser.uid);
    const ref = doc(db, 'bookChats', chatId);
    try {
        // Create-first: never depend on reading a thread that may not
        // exist yet (that read is denied under older rules and blocked
        // every new buyer). If the thread already exists, setDoc is
        // denied as an update, so fall back to reading/opening it.
        try {
            await setDoc(ref, {
                listingId: listing.id, buyerUid: currentUser.uid, sellerUid: listing.sellerUid,
                participants: [currentUser.uid, listing.sellerUid],
                buyerName: cleanName(currentUser.displayName),
                sellerName: cleanName(listing.sellerName),
                buyerPhoto: String(currentUser.photoURL || '').slice(0, 2048),
                sellerPhoto: String(listing.sellerPhoto || '').slice(0, 2048),
                ...(myPremium ? { buyerPremium: true } : {}),
                ...(listing.sellerPremium === true ? { sellerPremium: true } : {}),
                listingTitle: (listing.title || 'Book').slice(0, 140),
                listingPrice: Number(listing.price) || 0,
                dealBuyerConfirmed: false, dealSellerConfirmed: false, dealStatus: 'open',
                lastMessage: '', lastSenderUid: '', createdAt: serverTimestamp(), lastMessageAt: serverTimestamp()
            });
        } catch (createError) {
            const snap = await getDoc(ref);
            if (!snap.exists()) throw createError;
        }
        openChat({ id: chatId, listingId: listing.id, title: listing.title, listingTitle: listing.title,
            listingPrice: Number(listing.price) || 0, buyerUid: currentUser.uid, sellerUid: listing.sellerUid,
            buyerName: cleanName(currentUser.displayName), sellerName: cleanName(listing.sellerName),
            buyerPhoto: String(currentUser.photoURL || ''), sellerPhoto: String(listing.sellerPhoto || ''),
            buyerPremium: myPremium, sellerPremium: listing.sellerPremium === true });
    } catch (error) {
        console.error('Chat failed.', error);
        setStatus('Chat could not be opened. Please publish the latest security rules in Firebase, then refresh and try again.', 'error');
    }
}
let unsubChatDoc = null;
function renderDealBar(chat) {
    const bar = $('deal-bar'); if (!bar || !currentUser) return;
    const st = dealState(chat, currentUser.uid);
    bar.className = `deal-bar${st.done ? ' done' : ''}`;
    const otherName = currentUser.uid === chat.buyerUid ? (chat.sellerName || 'seller') : (chat.buyerName || 'buyer');
    let text;
    if (st.done) text = '✅ Deal Done — this book is sold. Messaging is closed. Buyer can rate the seller from the sold post.';
    else if (st.waiting) text = `🤝 You marked Deal Done. Waiting for ${otherName} to confirm — the post becomes Sold when both sides confirm.`;
    else if (st.other) text = `🤝 ${otherName} marked Deal Done. Confirm only if you received / handed over the book and payment.`;
    else text = 'Deal finished? Both buyer and seller tap Mark Deal Done — then the post becomes Sold.';
    const kids = [el('span', '', text), el('span', 'spacer')];
    if (st.canConfirm) {
        const b = btn('🤝 Mark Deal Done', 'btn small', () => markDealDone(chat, b));
        kids.push(b);
    } else if (st.waiting) kids.push(el('strong', '', 'Waiting for other side…'));
    else if (st.done) kids.push(el('strong', '', 'SOLD'));
    bar.replaceChildren(...kids);
    const input = $('chat-input'); const form = $('chat-form');
    if (input) { input.disabled = st.done; input.placeholder = st.done ? 'Deal done — messaging closed' : 'Write a message…'; }
    if (form) form.querySelector('button[type=submit]').disabled = st.done;
}
async function markDealDone(chat, button) {
    if (!window.confirm('Mark Deal Done? Do this only after the book and payment are exchanged. The post becomes Sold when BOTH buyer and seller confirm.')) return;
    button.disabled = true;
    try {
        const snap = await getDoc(doc(db, 'bookChats', chat.id));
        const data = { id: chat.id, ...snap.data() };
        const isBuyer = currentUser.uid === data.buyerUid;
        const otherConfirmed = isBuyer ? data.dealSellerConfirmed : data.dealBuyerConfirmed;
        const batch = writeBatch(db);
        const chatUpdate = isBuyer ? { dealBuyerConfirmed: true } : { dealSellerConfirmed: true };
        if (!data.listingPrice) {
            const listingSnap = await getDoc(doc(db, 'bookListings', data.listingId));
            data.listingPrice = listingSnap.exists() ? (listingSnap.data().price || 0) : 0;
            chatUpdate.listingPrice = data.listingPrice;
        }
        if (otherConfirmed) {
            chatUpdate.dealStatus = 'done'; chatUpdate.dealDoneAt = serverTimestamp();
            batch.update(doc(db, 'bookListings', data.listingId), {
                status: 'sold', soldToUid: data.buyerUid, soldToName: data.buyerName || 'CA student',
                soldPrice: data.listingPrice || 0, soldAt: serverTimestamp(), updatedAt: serverTimestamp()
            });
            batch.set(doc(db, 'bookSales', chat.id), {
                listingId: data.listingId, chatId: chat.id, title: data.listingTitle || 'Book',
                sellerUid: data.sellerUid, sellerName: data.sellerName || 'CA student',
                buyerUid: data.buyerUid, buyerName: data.buyerName || 'CA student',
                price: data.listingPrice || 0, soldAt: serverTimestamp()
            });
        }
        batch.update(doc(db, 'bookChats', chat.id), chatUpdate);
        await batch.commit();
        setStatus(otherConfirmed ? '🎉 Deal Done! The post is now Sold and messaging is closed.' : 'You marked Deal Done. Waiting for the other side to confirm.');
        if (otherConfirmed) { await loadListings(); renderAll(); }
    } catch (error) {
        console.error('Deal done failed.', error); button.disabled = false;
        setStatus('Could not mark Deal Done. The updated security rules may not be published yet, or the post is already sold.', 'error');
    }
}
let identityBackfilledFor = '';
async function backfillOwnChatIdentity(chat) {
    // Older chats may lack a real name/photo for my side; fill only my
    // own fields once, so the other person sees who I am.
    if (!currentUser || !chat?.id || identityBackfilledFor === chat.id) return;
    const iAmBuyer = currentUser.uid === chat.buyerUid;
    const nameField = iAmBuyer ? 'buyerName' : 'sellerName';
    const photoField = iAmBuyer ? 'buyerPhoto' : 'sellerPhoto';
    const update = {};
    if (!chat[nameField] || chat[nameField] === 'CA student') {
        if (myChatName() !== 'CA student') update[nameField] = myChatName();
    }
    if (!chat[photoField] && currentUser.photoURL) update[photoField] = String(currentUser.photoURL).slice(0, 2048);
    if (!Object.keys(update).length) { identityBackfilledFor = chat.id; return; }
    identityBackfilledFor = chat.id;
    try { await updateDoc(doc(db, 'bookChats', chat.id), update); }
    catch (e) { console.error('Chat name backfill failed.', e); }
}
function openChat(chat) {
    currentChat = chat;
    renderChatHeader(chat);
    $('chat-blocked').hidden = true;
    $('chat-input').classList.remove('blocked-input');
    $('chat-overlay').hidden = false;
    if (unsubChatDoc) unsubChatDoc();
    unsubChatDoc = onSnapshot(doc(db, 'bookChats', chat.id), (snap) => {
        if (!snap.exists()) return;
        const data = { id: chat.id, ...snap.data() };
        currentChat = { ...currentChat, ...data };
        renderChatHeader(data);
        renderDealBar(data);
        backfillOwnChatIdentity(data);
    }, (e) => console.error('Chat state failed.', e));
    const box = $('chat-msgs');
    box.replaceChildren(el('p', 'meta', 'Loading messages…'));
    if (unsubMessages) unsubMessages();
    unsubMessages = onSnapshot(
        query(collection(db, 'bookChats', chat.id, 'messages'), limit(300)),
        (snap) => {
            const msgs = snap.docs.map((d) => d.data())
                .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));
            if (!msgs.length) {
                const other = otherParty(currentChat);
                box.replaceChildren(el('p', 'meta', `No messages yet. Say hello to ${other.name} and ask if the book is available.`));
            } else {
                const other = otherParty(currentChat);
                let prevSender = '';
                box.replaceChildren(...msgs.map((m) => {
                    const mine = currentUser && m.senderUid === currentUser.uid;
                    const senderName = mine ? 'You' : cleanName(m.senderName || other.name, other.role);
                    const row = el('div', `msg-row${mine ? ' me' : ''}`);
                    // Avatar + name label only when the sender changes,
                    // like Messenger grouping.
                    if (m.senderUid !== prevSender) {
                        row.append(avatarEl(mine ? myChatName() : senderName,
                            mine ? currentUser.photoURL : other.photo, true));
                    } else {
                        const spacer = el('span', 'avatar small'); spacer.style.visibility = 'hidden';
                        row.append(spacer);
                    }
                    const wrap = el('div', 'msg-wrap');
                    if (m.senderUid !== prevSender) wrap.append(el('span', 'msg-name', senderName));
                    wrap.append(el('div', `msg${mine ? ' me' : ''}`, m.text || ''));
                    row.append(wrap);
                    prevSender = m.senderUid;
                    return row;
                }));
            }
            box.scrollTop = box.scrollHeight;
        },
        (error) => { console.error('Messages failed.', error); box.replaceChildren(el('p', 'meta', 'Messages could not be loaded.')); }
    );
}
async function recordContactAttempt(types, context, listingId) {
    // Returns the user's total attempt count, or null if it could not be
    // recorded (e.g. rules not republished yet). The message/post is
    // blocked either way; recording only feeds the admin flag list.
    if (!currentUser) return null;
    try {
        const snap = await getDocs(query(collection(db, 'bookContactAttempts'),
            where('uid', '==', currentUser.uid), limit(100)));
        const previous = snap.size;
        await addDoc(collection(db, 'bookContactAttempts'), {
            uid: currentUser.uid,
            name: (currentUser.displayName || 'CA student').slice(0, 120),
            types, context, listingId: listingId || '',
            createdAt: serverTimestamp()
        });
        return previous + 1;
    } catch (error) {
        console.error('Contact attempt could not be recorded.', error);
        return null;
    }
}
async function blockContactSharing(types, context, listingId, label) {
    const total = await recordContactAttempt(types, context, listingId);
    const state = total === null ? null : contactAttemptState(total - 1);
    return `⚠️ ${label} blocked (${types.join(', ')} detected). Stay safe: chat only inside Road To CA — sharing mobile number, Facebook ID, WhatsApp, Telegram, email or links is not allowed and is blocked automatically. Meet in a public place, check the book before paying, and never pay in advance to someone you do not know.`
        + (state ? ` ${state.warning}` : '');
}
async function sendChat(event) {
    event.preventDefault();
    const input = $('chat-input');
    if (!currentChat || !currentUser || !validMessage(input.value)) return;
    const text = input.value.trim();
    const check = validateNoContact(text, 'Message');
    if (!check.ok) {
        input.classList.add('blocked-input');
        const warn = $('chat-blocked');
        warn.hidden = false;
        warn.replaceChildren(el('strong', '', '⚠️ Message blocked — contact sharing is not allowed'),
            document.createTextNode('Recording attempt…'));
        warn.textContent = await blockContactSharing(check.types, 'chat', currentChat.listingId, 'Message');
        input.focus();
        return;
    }
    input.classList.remove('blocked-input');
    $('chat-blocked').hidden = true;
    input.value = '';
    try {
        const batch = writeBatch(db);
        batch.set(doc(collection(db, 'bookChats', currentChat.id, 'messages')), {
            senderUid: currentUser.uid, senderName: myChatName(), text, createdAt: serverTimestamp()
        });
        batch.update(doc(db, 'bookChats', currentChat.id), {
            lastMessage: text.slice(0, 140), lastSenderUid: currentUser.uid, lastMessageAt: serverTimestamp()
        });
        await batch.commit();
    } catch (error) {
        console.error('Send failed.', error);
        input.value = text;
        setStatus('Message could not be sent. You may be restricted, or the updated security rules are not published yet.', 'error');
    }
}
function watchInbox() {
    if (unsubInbox) { unsubInbox(); unsubInbox = null; }
    const head = $('my-chats-head'); const box = $('chat-inbox');
    if (!currentUser) { head.hidden = true; box.replaceChildren(); return; }
    head.hidden = false;
    unsubInbox = onSnapshot(
        query(collection(db, 'bookChats'), where('participants', 'array-contains', currentUser.uid), limit(100)),
        (snap) => {
            const chats = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
                .sort((a, b) => (b.lastMessageAt?.toMillis?.() || 0) - (a.lastMessageAt?.toMillis?.() || 0));
            box.replaceChildren(...(chats.length ? chats.map((c) => {
                const other = otherParty(c);
                const row = el('button', 'chat-row'); row.type = 'button';
                row.append(avatarEl(other.name, other.photo));
                const main = el('span', 'inbox-main');
                const inboxName = el('span', 'inbox-name', other.name); if (other.premium) inboxName.appendChild(premiumBadge()); main.append(inboxName);
                const price = Number(c.listingPrice) > 0 ? ` · BDT ${Number(c.listingPrice).toLocaleString('en-IN')}` : '';
                main.append(el('span', 'inbox-book', `${c.listingTitle || 'Book'}${price}`));
                const last = c.lastMessage
                    ? `${c.lastSenderUid === currentUser.uid ? 'You: ' : `${other.name.split(' ')[0]}: `}${c.lastMessage}`
                    : 'No messages yet';
                main.append(el('span', 'inbox-last', last));
                row.append(main);
                if (c.dealStatus === 'done') row.append(el('span', 'unread', 'Deal Done'));
                else if (c.lastSenderUid && c.lastSenderUid !== currentUser.uid) row.append(el('span', 'unread', 'New'));
                row.addEventListener('click', () => openChat({ ...c, title: c.listingTitle }));
                return row;
            }) : [el('p', 'meta', 'No chats yet. Tap Message on a book to talk to the seller.')]));
        },
        (error) => { console.error('Inbox failed.', error); box.replaceChildren(el('p', 'meta', 'Chats could not be loaded yet.')); }
    );
}

/* ---------- report / own listing actions ---------- */
async function reportTarget(target, button) {
    if (!currentUser) { await signIn(); return; }
    const reason = window.prompt('Why are you reporting this? (e.g. fake book, bad behaviour)', '');
    if (reason === null) return;
    if (!reason.trim()) { setStatus('Please write a short reason so the owner can check.', 'warn'); return; }
    button.disabled = true;
    try {
        await addDoc(collection(db, 'bookReports'), {
            listingId: target.listingId, type: target.type || 'post',
            chatId: target.chatId || '',
            reporterUid: currentUser.uid, reason: reason.trim().slice(0, 500),
            status: 'new', createdAt: serverTimestamp()
        });
        setStatus('Thank you. The Road to CA owner will check this.');
    } catch (error) {
        console.error('Report failed.', error);
        setStatus('Report could not be sent. Check your connection and try again.', 'error');
    } finally { button.disabled = false; }
}
async function markSold(listing, button) {
    if (!window.confirm('Mark this book as sold? It will move to "Recently sold" and the buyer can rate you.')) return;
    button.disabled = true;
    try {
        await updateDoc(doc(db, 'bookListings', listing.id), { status: 'sold', updatedAt: serverTimestamp() });
        setStatus('Marked as sold. Congratulations on your sale!');
        await loadListings(); await loadMine(); renderAll();
    } catch (error) {
        console.error('Mark sold failed.', error); button.disabled = false;
        setStatus('Could not mark as sold. Check your connection and try again.', 'error');
    }
}
async function editPrice(listing, button) {
    const raw = window.prompt('New price in BDT:', String(listing.price));
    if (raw === null) return;
    const price = Math.round(Number(raw));
    if (!Number.isFinite(price) || price < 1 || price > 100000) { setStatus('Please enter a valid price between BDT 1 and BDT 100,000.', 'warn'); return; }
    button.disabled = true;
    try {
        await updateDoc(doc(db, 'bookListings', listing.id), { price, updatedAt: serverTimestamp() });
        setStatus('Price updated.');
        await loadListings(); await loadMine(); renderAll();
    } catch (error) {
        console.error('Edit price failed.', error); button.disabled = false;
        setStatus('Price could not be updated. Check your connection and try again.', 'error');
    }
}
async function deleteListing(listing, button) {
    if (!window.confirm('Delete this listing permanently?')) return;
    button.disabled = true;
    try {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'bookListings', listing.id));
        for (let i = 0; i < 6; i += 1) batch.delete(doc(db, 'bookListings', listing.id, 'images', String(i)));
        await batch.commit();
        setStatus('Listing deleted.');
        await loadListings(); await loadMine(); renderAll();
    } catch (error) {
        console.error('Delete failed.', error); button.disabled = false;
        setStatus('Listing could not be deleted. Check your connection and try again.', 'error');
    }
}

/* ---------- render / load ---------- */
function currentFilters() {
    return { search: $('filter-search').value, subject: $('filter-subject').value,
        district: $('filter-district').value, condition: $('filter-condition').value, sort: $('filter-sort').value };
}
function renderAll() {
    const visible = filterSortListings(approvedListings.filter((l) => !isExpired(l)), ratingsBySeller, currentFilters());
    $('listing-grid').replaceChildren(...visible.slice(0, visibleCount).map((l) => bookCard(l, 'browse')));
    $('listing-empty').hidden = visible.length > 0;
    $('listing-count').textContent = visible.length ? `${visible.length} book${visible.length === 1 ? '' : 's'} available` : '';
    const badge = $('buy-count-badge');
    badge.hidden = visible.length === 0;
    badge.textContent = visible.length;
    $('load-more').hidden = visible.length <= visibleCount;
    const sold = [...soldListings].sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0)).slice(0, 12);
    $('sold-head').hidden = sold.length === 0;
    $('sold-grid').replaceChildren(...sold.map((l) => bookCard(l, 'sold')));
    $('my-head').hidden = !currentUser;
    $('my-grid').replaceChildren(...(currentUser ? myListings.map((l) => bookCard(l, 'mine')) : []));
    updateLimitNote();
}
function updateLimitNote() {
    const note = $('post-limit-note');
    if (!note) return;
    note.textContent = currentUser
        ? `You can post ${MAX_POSTS_PER_MONTH} books per month. Posts left this month: ${postsLeftThisMonth(postCount)}.`
        : '';
}
function fillDistrictOptions() {
    const districts = [...new Set(approvedListings.map((l) => (l.district || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const select = $('filter-district'); const current = select.value;
    select.replaceChildren(el('option', '', 'All districts'),
        ...districts.map((d) => { const o = el('option', '', d); o.value = d; return o; }));
    select.value = districts.includes(current) ? current : '';
    $('district-list').replaceChildren(...districts.map((d) => { const o = el('option'); o.value = d; return o; }));
}
async function loadListings() {
    const [approvedSnap, soldSnap] = await Promise.all([
        getDocs(query(collection(db, 'bookListings'), where('status', '==', 'approved'), limit(300))),
        getDocs(query(collection(db, 'bookListings'), where('status', '==', 'sold'), limit(100)))
    ]);
    approvedListings = approvedSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    soldListings = soldSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    fillDistrictOptions();
    await loadMyReactions();
}
async function loadMyReactions() {
    myReactions = new Map();
    if (!currentUser) return;
    const visible = approvedListings.slice(0, 60);
    await Promise.all(visible.map(async (l) => {
        try {
            const snap = await getDoc(doc(db, 'bookListings', l.id, 'reactions', currentUser.uid));
            if (snap.exists()) myReactions.set(l.id, snap.data().type);
        } catch (error) { /* reactions may not be published yet */ }
    }));
}
async function loadRatings() {
    const snap = await getDocs(query(collection(db, 'bookRatings'), limit(2000)));
    const ratings = snap.docs.map((d) => d.data());
    ratingsBySeller = sellerRatings(ratings);
    myRatings = new Set(currentUser ? ratings.filter((r) => r.buyerUid === currentUser.uid).map((r) => r.listingId) : []);
}
async function loadMine() {
    if (!currentUser) { myListings = []; postCount = 0; return; }
    const snap = await getDocs(query(collection(db, 'bookListings'), where('sellerUid', '==', currentUser.uid), limit(100)));
    myListings = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    try {
        const counter = await getDoc(doc(db, 'bookPostCounts', postCounterId(currentUser.uid)));
        postCount = counter.exists() ? Number(counter.data().count) || 0 : 0;
    } catch (error) { postCount = 0; }
}
async function refresh() {
    try {
        await Promise.all([loadListings(), loadRatings(), loadMine()]);
        renderAll();
    } catch (error) {
        console.error('Unable to load Buy/Sell.', error);
        approvedListings = []; soldListings = []; renderAll();
        setStatus(error.code === 'permission-denied'
            ? 'Books could not be loaded. The updated Firestore security rules may not be published yet in Firebase.'
            : 'Books could not be loaded. Check your connection and refresh the page.', 'warn');
    }
}

/* ---------- sell ---------- */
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
            let quality = 0.72; let data = canvas.toDataURL('image/jpeg', quality);
            while (data.length > 170000 && quality > 0.35) { quality -= 0.12; data = canvas.toDataURL('image/jpeg', quality); }
            resolve(data.length <= 180000 ? data : '');
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad-image')); };
        img.src = url;
    });
}
async function submitListing(event) {
    event.preventDefault();
    if (!currentUser) { await signIn(); return; }
    if (!canPostThisMonth(postCount)) {
        setStatus(`You have used your ${MAX_POSTS_PER_MONTH} posts this month. You can post again next month.`, 'warn');
        return;
    }
    const listingText = [$('sell-title').value, $('sell-author').value, $('sell-description').value].join(' ');
    const contactCheck = validateNoContact(listingText, 'Post');
    if (!contactCheck.ok) {
        ['sell-title', 'sell-author', 'sell-description'].forEach((id) => {
            $(id).classList.toggle('blocked-input', detectContactSharing($(id).value).blocked);
        });
        setStatus(await blockContactSharing(contactCheck.types, 'listing', '', 'Post'), 'error');
        return;
    }
    ['sell-title', 'sell-author', 'sell-description'].forEach((id) => $(id).classList.remove('blocked-input'));
    const price = Math.round(Number($('sell-price').value));
    if (!Number.isFinite(price) || price < 1 || price > 100000) { setStatus('Please enter a valid price between BDT 1 and BDT 100,000.', 'warn'); return; }
    const imageCheck = validateImages(photosData.length);
    if (!imageCheck.ok) { setStatus(imageCheck.error, 'warn'); return; }
    const videoUrl = $('sell-video').value.trim();
    if (!parseVideoLink(videoUrl)) {
        setStatus('A short verification video is required. Upload 15–30 seconds to YouTube as Unlisted (or Google Drive) and paste the link.', 'warn');
        return;
    }
    const submit = $('sell-submit'); submit.disabled = true;
    try {
        // Re-check the monthly counter right before writing.
        const counterRef = doc(db, 'bookPostCounts', postCounterId(currentUser.uid));
        const counterSnap = await getDoc(counterRef);
        const count = counterSnap.exists() ? Number(counterSnap.data().count) || 0 : 0;
        if (!canPostThisMonth(count)) {
            postCount = count; updateLimitNote();
            setStatus(`You have used your ${MAX_POSTS_PER_MONTH} posts this month. You can post again next month.`, 'warn');
            return;
        }
        const { year, month } = monthParts();
        const listingRef = doc(collection(db, 'bookListings'));
        const batch = writeBatch(db);
        batch.set(listingRef, {
            title: $('sell-title').value.trim().slice(0, 140),
            subject: $('sell-subject').value,
            author: $('sell-author').value.trim().slice(0, 100),
            edition: $('sell-edition').value.trim().slice(0, 60),
            condition: $('sell-condition').value,
            price, negotiable: $('sell-negotiable').checked,
            district: $('sell-district').value.trim().slice(0, 60),
            description: $('sell-description').value.trim().slice(0, 600),
            photoData: photosData[0], imageCount: photosData.length,
            videoUrl: videoUrl.slice(0, 300),
            commentCount: 0, reactionCount: 0, postYear: year, postMonth: month,
            sellerUid: currentUser.uid,
            sellerName: cleanName(currentUser.displayName),
            sellerPhoto: String(currentUser.photoURL || '').slice(0, 2048),
            ...(myPremium ? { sellerPremium: true } : {}),
            status: 'pending', featured: false,
            createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        photosData.forEach((dataUrl, i) => {
            batch.set(doc(db, 'bookListings', listingRef.id, 'images', String(i)), { dataUrl, order: i });
        });
        batch.set(counterRef, {
            uid: currentUser.uid, year, month, count: count + 1, updatedAt: serverTimestamp()
        });
        await batch.commit();
        postCount = count + 1;
        event.target.reset(); photosData = [];
        $('photo-previews').replaceChildren();
        setStatus('Listing submitted! It will appear in Buy/Sell after the owner checks your photos and video. See it under "My listings".');
        await loadMine(); renderAll();
    } catch (error) {
        console.error('Unable to submit listing.', error);
        setStatus(error.code === 'permission-denied'
            ? 'Listing could not be submitted. You may have reached the 3-posts monthly limit, be restricted, or the updated security rules are not published yet.'
            : 'Listing could not be submitted. Check your connection and try again.', 'error');
    } finally { submit.disabled = false; }
}

async function signIn() {
    try {
        await setPersistence(auth, browserLocalPersistence);
        await signInWithPopup(auth, googleProvider);
    } catch (error) {
        console.error('Sign-in failed.', error);
        setStatus(error.code === 'auth/popup-closed-by-user' ? 'Google sign-in was cancelled.' : 'Google sign-in failed. Please try again.', 'error');
    }
}
function initFormOptions() {
    SUBJECTS.forEach((s) => {
        const a = el('option', '', s); a.value = s; $('filter-subject').append(a);
        const b = el('option', '', s); b.value = s; $('sell-subject').append(b);
    });
    CONDITIONS.forEach((c) => {
        const a = el('option', '', c); a.value = c; $('filter-condition').append(a);
        const b = el('option', '', c); b.value = c; $('sell-condition').append(b);
    });
}

initFormOptions();
showTab('buy');
$('tab-buy').addEventListener('click', () => showTab('buy'));
$('tab-sell').addEventListener('click', () => showTab('sell'));
['filter-search', 'filter-subject', 'filter-district', 'filter-condition', 'filter-sort']
    .forEach((id) => $(id).addEventListener('input', () => { visibleCount = BATCH; renderAll(); }));
$('filters').addEventListener('submit', (e) => e.preventDefault());
$('load-more').addEventListener('click', () => { visibleCount += BATCH; renderAll(); });
$('sell-form').addEventListener('submit', submitListing);
$('sell-scroll').addEventListener('click', () => { showTab('sell'); $('sell').scrollIntoView({ behavior: 'smooth' }); });
$('sell-sign-in').addEventListener('click', signIn);
$('details-close').addEventListener('click', () => { $('details-overlay').hidden = true; });
$('seller-close').addEventListener('click', () => { $('seller-overlay').hidden = true; });
$('seller-overlay').addEventListener('click', (e) => { if (e.target === $('seller-overlay')) $('seller-overlay').hidden = true; });
$('details-overlay').addEventListener('click', (e) => { if (e.target === $('details-overlay')) $('details-overlay').hidden = true; });
$('chat-close').addEventListener('click', () => {
    $('chat-overlay').hidden = true;
    if (unsubMessages) { unsubMessages(); unsubMessages = null; }
});
$('chat-form').addEventListener('submit', sendChat);
$('chat-report').addEventListener('click', (e) => {
    if (currentChat) reportTarget({ listingId: currentChat.listingId, type: 'chat', chatId: currentChat.id }, e.currentTarget);
});
$('auth-button').addEventListener('click', async () => {
    if (currentUser) { try { await signOut(auth); } catch (error) { console.error('Sign-out failed.', error); } }
    else await signIn();
});
$('sell-photo').addEventListener('change', async (event) => {
    const files = [...(event.target.files || [])].slice(0, 6);
    photosData = []; $('photo-previews').replaceChildren();
    for (const file of files) {
        try {
            const data = await compressPhoto(file);
            if (!data) { setStatus('A photo is too large even after compression. Please choose smaller photos.', 'warn'); continue; }
            photosData.push(data);
            const img = el('img'); img.src = data; img.alt = 'Book photo preview';
            $('photo-previews').append(img);
        } catch (error) {
            console.error('Photo failed.', error);
            setStatus('A photo could not be read. Please choose another image.', 'warn');
        }
    }
    if (photosData.length && photosData.length < 3) {
        setStatus('Add at least 3 photos: cover, edition page and inside pages.', 'warn');
    }
});

onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    await refreshMyPremium(user);
    $('auth-label').textContent = user ? `Sign out (${user.displayName || user.email || 'student'})` : 'Sign in with Google';
    $('auth-note').textContent = user
        ? 'You are signed in. You can sell books, message sellers and rate sellers.'
        : 'Sign in to sell a book, message sellers and rate sellers. Browsing is open to everyone.';
    $('sell-signed-out').hidden = Boolean(user);
    $('sell-form').hidden = !user;
    watchInbox();
    await refresh();
});
