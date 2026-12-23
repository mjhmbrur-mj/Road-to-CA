// Pure helpers for Buy/Sell (no Firebase, no DOM) so they can be tested.
export const SUBJECTS = [
    'Assurance',
    'Accounting',
    'Business, Tech & Finance',
    'Management Information',
    'Principles of Taxation',
    'Business Laws',
    'Information Technology',
    'Other'
];

export const CONDITIONS = ['Like new', 'Good', 'Used', 'Worn'];

// Average seller rating from rating records: { sellerUid: { avg, count } }
export function sellerRatings(ratings) {
    const map = {};
    (ratings || []).forEach((r) => {
        if (!r || !r.sellerUid || !(r.stars >= 1 && r.stars <= 5)) return;
        const entry = map[r.sellerUid] || { total: 0, count: 0, avg: 0 };
        entry.total += r.stars;
        entry.count += 1;
        entry.avg = entry.total / entry.count;
        map[r.sellerUid] = entry;
    });
    return map;
}

export function ratingLabel(entry) {
    if (!entry || !entry.count) return 'No rating yet';
    return `${entry.avg.toFixed(1)} (${entry.count} rating${entry.count === 1 ? '' : 's'})`;
}

function timeOf(listing) {
    const v = listing.createdAt;
    if (v && typeof v.toDate === 'function') return v.toDate().getTime();
    if (v && typeof v.seconds === 'number') return v.seconds * 1000;
    return Number(v) || 0;
}

// Filter + sort approved listings for the browse grid.
// filters: { search, subject, district, condition, sort }
// sort: newest | price-low | price-high | rating-high | rating-low
export function filterSortListings(listings, ratingsBySeller, filters = {}) {
    const search = (filters.search || '').trim().toLowerCase();
    const out = (listings || []).filter((l) => {
        if (search) {
            const hay = `${l.title || ''} ${l.author || ''} ${l.subject || ''}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        if (filters.subject && l.subject !== filters.subject) return false;
        if (filters.district && (l.district || '').toLowerCase() !== filters.district.toLowerCase()) return false;
        if (filters.condition && l.condition !== filters.condition) return false;
        return true;
    });

    const ratingOf = (l) => {
        const entry = ratingsBySeller && ratingsBySeller[l.sellerUid];
        return entry && entry.count ? entry.avg : null;
    };

    const byNewest = (a, b) => timeOf(b) - timeOf(a);
    switch (filters.sort) {
        case 'price-low':
            out.sort((a, b) => (a.price - b.price) || byNewest(a, b));
            break;
        case 'price-high':
            out.sort((a, b) => (b.price - a.price) || byNewest(a, b));
            break;
        case 'rating-high':
            // Rated sellers first (highest first); unrated sellers last.
            out.sort((a, b) => {
                const ra = ratingOf(a); const rb = ratingOf(b);
                if (ra === null && rb === null) return byNewest(a, b);
                if (ra === null) return 1;
                if (rb === null) return -1;
                return (rb - ra) || byNewest(a, b);
            });
            break;
        case 'rating-low':
            out.sort((a, b) => {
                const ra = ratingOf(a); const rb = ratingOf(b);
                if (ra === null && rb === null) return byNewest(a, b);
                if (ra === null) return 1;
                if (rb === null) return -1;
                return (ra - rb) || byNewest(a, b);
            });
            break;
        default:
            out.sort((a, b) => ((b.featured ? 1 : 0) - (a.featured ? 1 : 0)) || byNewest(a, b));
    }
    return out;
}

/* ---- Lite upgrade: video, images, chat, reactions, monthly limit ---- */
export const MAX_POSTS_PER_MONTH = 3;
export const REACTIONS = ['like', 'love', 'care', 'wow', 'sad', 'angry'];
export const REACTION_LABELS = { like: '👍 Like', love: '❤️ Love', care: '🥰 Care', wow: '😮 Wow', sad: '😢 Sad', angry: '😡 Angry' };
export const REACTION_EMOJI = { like: '👍', love: '❤️', care: '🥰', wow: '😮', sad: '😢', angry: '😡' };

export function parseVideoLink(url) {
    if (!url || typeof url !== 'string') return null;
    const u = url.trim();
    let m = u.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    if (m) return { provider: 'youtube', id: m[1], embedUrl: 'https://www.youtube-nocookie.com/embed/' + m[1] };
    m = u.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,})/);
    if (m) return { provider: 'drive', id: m[1], embedUrl: 'https://drive.google.com/file/d/' + m[1] + '/preview' };
    return null;
}

export function validateImages(count) {
    if (!count || count < 3) return { ok: false, error: 'Add at least 3 photos: cover, edition page and inside pages.' };
    if (count > 6) return { ok: false, error: 'Maximum 6 photos.' };
    return { ok: true, count };
}

// Calendar-month post limit. Counter doc id: {uid}_{year}-{month}
export function monthParts(date = new Date()) {
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}
export function postCounterId(uid, date = new Date()) {
    const { year, month } = monthParts(date);
    return `${uid}_${year}-${month}`;
}
export function canPostThisMonth(count) {
    return (Number(count) || 0) < MAX_POSTS_PER_MONTH;
}
export function postsLeftThisMonth(count) {
    return Math.max(0, MAX_POSTS_PER_MONTH - (Number(count) || 0));
}

export function validMessage(text) {
    const t = (text || '').trim();
    return t.length > 0 && t.length <= 1000;
}
export function nextReaction(current, tapped) {
    if (!REACTIONS.includes(tapped)) return current || null;
    return current === tapped ? null : tapped;
}
export function chatIdFor(listingId, buyerUid) {
    return `${listingId}_${buyerUid}`;
}
export function dealState(chat, uid) {
    const buyer = !!(chat && chat.dealBuyerConfirmed);
    const seller = !!(chat && chat.dealSellerConfirmed);
    const done = buyer && seller;
    const mine = chat && uid === chat.buyerUid ? buyer : seller;
    const other = chat && uid === chat.buyerUid ? seller : buyer;
    return { buyer, seller, done, mine, other, canConfirm: !done && !mine, waiting: !done && mine && !other };
}

/* ---- Site-only communication: no contact sharing ----
   Buyers/sellers communicate ONLY inside Road To CA. Sharing a mobile
   number, Facebook ID, WhatsApp/Telegram/email/social handle/link is
   blocked in chat messages and listing title/author/description.
   Blocked attempts are recorded; 3+ attempts flag the user to admin.
   Prices, years and page numbers must pass. */
const DIGIT_WORDS = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4',
    five: '5', six: '6', seven: '7', eight: '8', nine: '9',
    shunno: '0', ek: '1', dui: '2', tin: '3', char: '4', pach: '5', choy: '6', sat: '7', aat: '8', noy: '9' };
function normalizeForFilter(text) {
    let t = String(text || '').toLowerCase()
        .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
        .replace(/[​‌‍﻿]/g, '');
    t = t.replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine|shunno|ek|dui|tin|char|pach|choy|sat|aat|noy)\b/g,
        (w) => DIGIT_WORDS[w]);
    return t;
}
function hasBdMobile(t) {
    const runs = t.match(/\+?\d[\d\s\-().]{6,}\d/g) || [];
    for (const run of runs) {
        const d = run.replace(/\D/g, '');
        if (/^(880|00880)?01[3-9]\d{8}$/.test(d)) return true;
        if (/^01[3-9]\d{8}/.test(d)) return true;
        if (d.length >= 11 && /01[3-9]\d{8}/.test(d)) return true;
    }
    return false;
}
export function detectContactSharing(text) {
    const t = normalizeForFilter(text);
    const types = [];
    if (hasBdMobile(t)) types.push('mobile number');
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t)) types.push('email');
    if (/(https?:\/\/|www\.)/.test(t)
        || /\b(fb\.com|facebook\.com|m\.facebook|wa\.me|whatsapp\.com|t\.me|telegram\.|instagram\.com|messenger\.com|m\.me|imo\.|viber\.|signal\.|discord\.|snapchat\.|tiktok\.com|linkedin\.com|twitter\.com|x\.com)\b/.test(t)
        || /\b[\w-]+\.(com|net|org|io|me|bd|info|xyz|site|online)\b/.test(t)) types.push('link');
    if (/\b(whatsapp|whats app|telegram|imo|viber|messenger|instagram|insta|snapchat|discord)\b/.test(t)) types.push('other app');
    if (/\b(facebook|fb)\b[^.]{0,25}\b(id|profile|link|account|add|message|inbox|me)\b/.test(t)
        || /\b(id|profile|link|account)\b[^.]{0,25}\b(facebook|fb)\b/.test(t)
        || /\bmy (facebook|fb)\b/.test(t)) types.push('Facebook ID');
    if (/@[a-z0-9._]{3,}/.test(t)) types.push('social handle');
    if (/\b(call|text|message|contact|reach|ping) me\b/.test(t)
        && /\b(number|phone|mobile|cell|outside|directly|personally)\b/.test(t)) types.push('outside contact');
    if (/\b(my|this is my|here is my) (number|phone|mobile|cell)\b/.test(t) && /\d/.test(t)) types.push('mobile number');
    const uniq = [...new Set(types)];
    return { blocked: uniq.length > 0, types: uniq };
}
export function validateNoContact(text, label = 'Message') {
    const r = detectContactSharing(text);
    if (!r.blocked) return { ok: true, types: [] };
    return { ok: false, types: r.types,
        error: `${label} blocked: sharing ${r.types.join(', ')} is not allowed. Please communicate only inside Road To CA.` };
}
export const CONTACT_FLAG_THRESHOLD = 3;
export function contactAttemptState(previousAttempts) {
    const attempts = (Number(previousAttempts) || 0) + 1;
    return { attempts, flagToAdmin: attempts >= CONTACT_FLAG_THRESHOLD,
        warning: attempts >= CONTACT_FLAG_THRESHOLD
            ? 'Repeated contact-sharing attempts have been flagged to the admin.'
            : `Attempt ${attempts} of ${CONTACT_FLAG_THRESHOLD} recorded. Repeated attempts are flagged to the admin.` };
}
