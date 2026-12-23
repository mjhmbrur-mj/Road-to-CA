import { auth, db, googleProvider } from './firebase-client.js';
import { browserLocalPersistence, onAuthStateChanged, setPersistence, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
    addDoc, collection, deleteDoc, doc, getDoc, getDocs, increment, limit,
    onSnapshot, query, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
    CONDITIONS, MAX_POSTS_PER_MONTH, REACTIONS, REACTION_LABELS, SUBJECTS,
    canPostThisMonth, chatIdFor, filterSortListings, monthParts, nextReaction,
    normaliseWhatsApp, parseVideoLink, postCounterId, postsLeftThisMonth,
    ratingLabel, sellerRatings, validComment, validMessage, validateImages
} from './book-bazaar-logic.js';

const $ = (id) => document.getElementById(id);
const statusBox = $('bazaar-status');
const BATCH = 10;

let currentUser = null;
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
let replyParentId = null;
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

/* ---------- tabs ---------- */
function showTab(which) {
    const buy = which === 'buy';
    $('panel-buy').hidden = !buy;
    $('panel-sell').hidden = buy;
    $('tab-buy').classList.toggle('active', buy);
    $('tab-sell').classList.toggle('active', !buy);
    $('tab-buy').setAttribute('aria-selected', String(buy));
    $('tab-sell').setAttribute('aria-selected', String(!buy));
}

/* ---------- cards ---------- */
function actionBar(listing) {
    const bar = el('div', 'post-actions');
    const mine = currentUser && listing.sellerUid === currentUser.uid;
    bar.append(btn('Details', '', () => openDetails(listing)));
    bar.append(btn('Message', '', () => openChatForListing(listing)));
    bar.append(btn(`Comment ${listing.commentCount || 0}`, '', () => openDetails(listing, true)));
    const mineType = myReactions.get(listing.id);
    const react = btn(`${mineType ? REACTION_LABELS[mineType] : '👍 Like'} ${listing.reactionCount || 0}`,
        mineType ? 'reacted' : '', () => togglePicker(listing, bar));
    bar.append(react);
    if (mine) react.title = 'Your post';
    return bar;
}
function togglePicker(listing, bar) {
    const old = bar.parentElement.querySelector('.reaction-picker');
    if (old) { old.remove(); return; }
    const picker = el('div', 'reaction-picker');
    REACTIONS.forEach((type) => {
        picker.append(btn(REACTION_LABELS[type], '', async () => {
            picker.remove();
            await setReaction(listing, type);
        }));
    });
    bar.after(picker);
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
    card.append(wrap);

    const body = el('div', 'body');
    const price = el('p', 'price', `BDT ${Number(listing.price || 0).toLocaleString('en-IN')}`);
    if (listing.negotiable) price.append(el('small', '', '  (negotiable)'));
    body.append(price, el('h3', '', listing.title || 'Untitled book'));
    const photos = listing.imageCount ? ` · ${listing.imageCount} photos` : '';
    body.append(el('p', 'meta',
        `${listing.district || ''} · ${listing.condition || ''} · ${starsText(ratingsBySeller[listing.sellerUid])}${photos}`));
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

/* ---------- details + comments ---------- */
async function openDetails(listing, focusComments = false) {
    detailsListing = listing; replyParentId = null;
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
    body.append(el('p', 'meta', `Seller: ${listing.sellerName || 'CA student'} · ${starsText(ratingsBySeller[listing.sellerUid])}`));
    if (listing.description) body.append(el('p', '', listing.description));
    const actionsHost = el('div'); actionsHost.id = 'details-actions';
    body.append(actionsHost);
    renderDetailsActions();
    const extra = el('div', 'actions'); extra.style.display = 'flex'; extra.style.gap = '.5rem'; extra.style.margin = '.6rem 0';
    extra.append(btn('Contact on WhatsApp', 'btn small light', (b) => contactSeller(listing, b)));
    extra.append(btn('Report', 'btn small light', (b) => reportTarget({ listingId: listing.id, type: 'post' }, b)));
    body.append(extra);
    body.append(el('p', 'meta', 'Stay safe: meet in a public place, check the book, never pay in advance.'));
    const commentsHead = el('h3', '', 'Comments'); commentsHead.style.marginTop = '1rem';
    const commentsBox = el('div'); commentsBox.id = 'comments-box';
    body.append(commentsHead, commentsBox);
    await loadComments(listing, commentsBox);
    if (focusComments) commentsHead.scrollIntoView({ behavior: 'smooth' });
}
function renderDetailsActions() {
    const host = $('details-actions');
    if (host && detailsListing) host.replaceChildren(actionBar(detailsListing));
}
async function loadComments(listing, box) {
    box.replaceChildren(el('p', 'meta', 'Loading comments…'));
    let comments = [];
    try {
        const snap = await getDocs(query(collection(db, 'bookListings', listing.id, 'comments'), limit(200)));
        comments = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));
    } catch (error) {
        console.error('Comments failed.', error);
        box.replaceChildren(el('p', 'meta', 'Comments could not be loaded yet. The updated security rules may not be published.'));
        return;
    }
    box.replaceChildren();
    if (!comments.length) box.append(el('p', 'meta', 'No comments yet. Ask the seller a question.'));
    const byId = new Map(comments.map((c) => [c.id, c]));
    comments.forEach((c) => {
        const node = el('div', 'comment');
        if (c.parentId && byId.has(c.parentId)) node.style.marginLeft = '1.2rem';
        node.append(el('strong', '', `${c.authorName || 'Student'}${c.authorUid === listing.sellerUid ? ' (seller)' : ''}: `));
        node.append(document.createTextNode(c.text || ''));
        const meta = el('div', 'meta');
        meta.append(btn('Reply', '', () => {
            replyParentId = c.id;
            const input = $('comment-input');
            if (input) { input.placeholder = `Reply to ${c.authorName || 'student'}…`; input.focus(); }
        }));
        meta.append(btn('Report', '', (b) => reportTarget({ listingId: listing.id, type: 'comment', commentId: c.id }, b)));
        if (currentUser && (c.authorUid === currentUser.uid || listing.sellerUid === currentUser.uid)) {
            meta.append(btn('Delete', '', (b) => deleteComment(listing, c, b)));
        }
        node.append(meta); box.append(node);
    });
    const form = el('form', 'composer'); form.style.marginTop = '.7rem';
    const input = el('input'); input.id = 'comment-input'; input.maxLength = 500;
    input.placeholder = currentUser ? 'Write a comment…' : 'Sign in to comment';
    const send = el('button', 'btn', 'Comment'); send.type = 'submit';
    form.append(input, send);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!currentUser) { await signIn(); return; }
        if (!validComment(input.value)) { setStatus('Write a comment first (maximum 500 characters).', 'warn'); return; }
        send.disabled = true;
        try {
            const batch = writeBatch(db);
            const ref = doc(collection(db, 'bookListings', listing.id, 'comments'));
            batch.set(ref, {
                authorUid: currentUser.uid,
                authorName: (currentUser.displayName || 'CA student').slice(0, 120),
                text: input.value.trim(), parentId: replyParentId || null,
                createdAt: serverTimestamp()
            });
            batch.update(doc(db, 'bookListings', listing.id), { commentCount: increment(1) });
            await batch.commit();
            listing.commentCount = (listing.commentCount || 0) + 1;
            replyParentId = null;
            renderAll(); renderDetailsActions();
            await loadComments(listing, box);
        } catch (error) {
            console.error('Comment failed.', error);
            setStatus('Comment could not be saved. You may be restricted, or the updated security rules are not published yet.', 'error');
            send.disabled = false;
        }
    });
    box.append(form);
}
async function deleteComment(listing, comment, button) {
    if (!window.confirm('Delete this comment?')) return;
    button.disabled = true;
    try {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'bookListings', listing.id, 'comments', comment.id));
        batch.update(doc(db, 'bookListings', listing.id), { commentCount: increment(-1) });
        await batch.commit();
        listing.commentCount = Math.max(0, (listing.commentCount || 0) - 1);
        renderAll(); renderDetailsActions();
        await loadComments(listing, $('comments-box'));
    } catch (error) {
        console.error('Delete comment failed.', error);
        setStatus('Comment could not be deleted. Try again.', 'error');
        button.disabled = false;
    }
}

/* ---------- chat ---------- */
async function openChatForListing(listing) {
    if (!currentUser) { await signIn(); return; }
    if (listing.sellerUid === currentUser.uid) { setStatus('This is your own listing. Buyer messages appear in My chats (SELL tab).', 'warn'); return; }
    const chatId = chatIdFor(listing.id, currentUser.uid);
    try {
        const ref = doc(db, 'bookChats', chatId);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
            await setDoc(ref, {
                listingId: listing.id, buyerUid: currentUser.uid, sellerUid: listing.sellerUid,
                participants: [currentUser.uid, listing.sellerUid],
                buyerName: (currentUser.displayName || 'CA student').slice(0, 120),
                sellerName: (listing.sellerName || 'CA student').slice(0, 120),
                listingTitle: (listing.title || 'Book').slice(0, 140),
                lastMessage: '', lastSenderUid: '', createdAt: serverTimestamp(), lastMessageAt: serverTimestamp()
            });
        }
        openChat({ id: chatId, listingId: listing.id, title: listing.title });
    } catch (error) {
        console.error('Chat failed.', error);
        setStatus('Chat could not be opened. You may be restricted, or the updated security rules are not published yet.', 'error');
    }
}
function openChat(chat) {
    currentChat = chat;
    $('chat-title').textContent = `Message · ${chat.title || 'Book'}`;
    $('chat-overlay').hidden = false;
    const box = $('chat-msgs');
    box.replaceChildren(el('p', 'meta', 'Loading messages…'));
    if (unsubMessages) unsubMessages();
    unsubMessages = onSnapshot(
        query(collection(db, 'bookChats', chat.id, 'messages'), limit(300)),
        (snap) => {
            const msgs = snap.docs.map((d) => d.data())
                .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));
            box.replaceChildren(...(msgs.length
                ? msgs.map((m) => el('div', `msg${currentUser && m.senderUid === currentUser.uid ? ' me' : ''}`, m.text || ''))
                : [el('p', 'meta', 'No messages yet. Say hello and ask if the book is available.')]));
            box.scrollTop = box.scrollHeight;
        },
        (error) => { console.error('Messages failed.', error); box.replaceChildren(el('p', 'meta', 'Messages could not be loaded.')); }
    );
}
async function sendChat(event) {
    event.preventDefault();
    const input = $('chat-input');
    if (!currentChat || !currentUser || !validMessage(input.value)) return;
    const text = input.value.trim(); input.value = '';
    try {
        const batch = writeBatch(db);
        batch.set(doc(collection(db, 'bookChats', currentChat.id, 'messages')), {
            senderUid: currentUser.uid, text, createdAt: serverTimestamp()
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
                const other = c.buyerUid === currentUser.uid ? c.sellerName : c.buyerName;
                const row = el('button', 'chat-row'); row.type = 'button';
                const left = el('span', '', `${c.listingTitle || 'Book'} — ${other || 'Student'}${c.lastMessage ? `: ${c.lastMessage}` : ''}`);
                row.append(left);
                if (c.lastSenderUid && c.lastSenderUid !== currentUser.uid) row.append(el('span', 'unread', 'New'));
                row.addEventListener('click', () => openChat({ id: c.id, listingId: c.listingId, title: c.listingTitle }));
                return row;
            }) : [el('p', 'meta', 'No chats yet. Tap Message on a book to talk to the seller.')]));
        },
        (error) => { console.error('Inbox failed.', error); box.replaceChildren(el('p', 'meta', 'Chats could not be loaded yet.')); }
    );
}

/* ---------- contact / report / own listing actions ---------- */
async function contactSeller(listing, button) {
    if (!currentUser) { await signIn(); return; }
    if (listing.sellerUid === currentUser.uid) { setStatus('This is your own listing.', 'warn'); return; }
    button.disabled = true;
    try {
        const snap = await getDoc(doc(db, 'bookContacts', listing.id));
        const whatsapp = snap.exists() ? normaliseWhatsApp(snap.data().whatsapp) : '';
        if (!whatsapp) { setStatus('Seller contact is unavailable for this listing.', 'warn'); return; }
        const text = encodeURIComponent(`Hello! I saw your book "${listing.title}" (BDT ${listing.price}) on Road to CA Buy/Sell. Is it still available?`);
        window.open(`https://wa.me/${whatsapp}?text=${text}`, '_blank', 'noopener');
    } catch (error) {
        console.error('Contact failed.', error);
        setStatus('Contact could not be loaded. You may be restricted, or the updated security rules are not published yet.', 'error');
    } finally { button.disabled = false; }
}
async function reportTarget(target, button) {
    if (!currentUser) { await signIn(); return; }
    const reason = window.prompt('Why are you reporting this? (e.g. fake book, bad behaviour)', '');
    if (reason === null) return;
    if (!reason.trim()) { setStatus('Please write a short reason so the owner can check.', 'warn'); return; }
    button.disabled = true;
    try {
        await addDoc(collection(db, 'bookReports'), {
            listingId: target.listingId, type: target.type || 'post',
            commentId: target.commentId || '', chatId: target.chatId || '',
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
        batch.delete(doc(db, 'bookContacts', listing.id));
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
    const whatsapp = normaliseWhatsApp($('sell-whatsapp').value);
    if (!whatsapp) { setStatus('Please enter a valid Bangladeshi WhatsApp number, like 01XXXXXXXXX.', 'warn'); return; }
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
            sellerName: (currentUser.displayName || 'CA student').slice(0, 120),
            status: 'pending', featured: false,
            createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        photosData.forEach((dataUrl, i) => {
            batch.set(doc(db, 'bookListings', listingRef.id, 'images', String(i)), { dataUrl, order: i });
        });
        batch.set(doc(db, 'bookContacts', listingRef.id), {
            sellerUid: currentUser.uid, whatsapp, updatedAt: serverTimestamp()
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
    $('auth-label').textContent = user ? `Sign out (${user.displayName || user.email || 'student'})` : 'Sign in with Google';
    $('auth-note').textContent = user
        ? 'You are signed in. You can sell books, message sellers and rate sellers.'
        : 'Sign in to sell a book, message sellers and rate sellers. Browsing is open to everyone.';
    $('sell-signed-out').hidden = Boolean(user);
    $('sell-form').hidden = !user;
    watchInbox();
    await refresh();
});
