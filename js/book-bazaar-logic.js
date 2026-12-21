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

// Normalise a Bangladeshi mobile number to international digits for wa.me.
// Accepts 01XXXXXXXXX, 8801XXXXXXXXX or +8801XXXXXXXXX. Returns '' if invalid.
export function normaliseWhatsApp(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (/^01[3-9]\d{8}$/.test(digits)) return `88${digits}`;
    if (/^8801[3-9]\d{8}$/.test(digits)) return digits;
    return '';
}
