/* Road to CA dashboard charts — lite inline SVG/CSS, no chart library.
   Data source: existing users/{uid}/testResults only
   ({subjectId, subjectName, testName, score, totalQuestions, completedAt,
     topicReport?, durationSeconds?}). Pass mark is 50% everywhere.
   Old results have no durationSeconds and are never estimated. */

export const PASS_MARK = 50;
const MIN_TOPIC_SAMPLE = 5; // questions before a topic is called firm
// Chapter tests actually available on the site today (honest denominators):
const CHAPTER_TOTALS = {
    Assurance: { total: 12, label: 'chapter tests available on Road to CA' },
    'Business, Technology and Finance': { total: 14, label: 'syllabus chapters' }
};

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
    }[c]));
}

export function resultDate(data) {
    const ts = data && data.completedAt;
    if (!ts) return null;
    if (typeof ts.toDate === 'function') return ts.toDate();
    if (typeof ts.toMillis === 'function') return new Date(ts.toMillis());
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? null : d;
}

function dayKey(date) {
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/* Pure aggregation (unit-tested). activities: [{data}] newest first,
   as loaded by profile.js. now: injectable for streak tests. */
export function aggregateDashboard(activities, now = new Date()) {
    const rows = (activities || [])
        .map(({ data }) => data)
        .filter((d) => d && Number.isFinite(d.score) && Number.isFinite(d.totalQuestions) && d.totalQuestions > 0)
        .map((d) => ({
            subjectName: d.subjectName || 'Other',
            testName: d.testName || d.activityName || 'Completed test',
            score: d.score,
            total: d.totalQuestions,
            pct: (d.score / d.totalQuestions) * 100,
            date: resultDate(d),
            topicReport: d.topicReport || null,
            durationSeconds: Number.isFinite(d.durationSeconds) && d.durationSeconds > 0
                ? d.durationSeconds : null
        }));
    const chronological = [...rows].reverse(); // input is newest first
    const tests = rows.length;
    const sumScore = rows.reduce((t, r) => t + r.score, 0);
    const sumTotal = rows.reduce((t, r) => t + r.total, 0);
    const passed = rows.filter((r) => r.pct >= PASS_MARK).length;

    // Improvement: first block vs last block of chronological percentages.
    let improvement = null;
    if (tests >= 4) {
        const block = tests >= 8 ? 4 : Math.floor(tests / 2);
        const avg = (list) => list.reduce((t, r) => t + r.pct, 0) / list.length;
        const first = avg(chronological.slice(0, block));
        const last = avg(chronological.slice(-block));
        improvement = { block, first: Math.round(first), last: Math.round(last), delta: Math.round(last - first) };
    }

    // Topics aggregated across every saved topic report.
    const topicMap = new Map();
    let reportCount = 0;
    rows.forEach((r) => {
        const topics = r.topicReport && Array.isArray(r.topicReport.topics) ? r.topicReport.topics : null;
        if (!topics) return;
        reportCount += 1;
        topics.forEach((t) => {
            if (!t || typeof t.topic !== 'string' || !Number.isFinite(t.correct) || !Number.isFinite(t.total) || t.total <= 0) return;
            const entry = topicMap.get(t.topic) || {
                topic: t.topic, correct: 0, total: 0,
                chapterName: r.topicReport.chapterName || r.testName,
                subjectName: r.subjectName
            };
            entry.correct += t.correct;
            entry.total += t.total;
            topicMap.set(t.topic, entry);
        });
    });
    const topics = [...topicMap.values()]
        .map((t) => ({ ...t, pct: Math.round((t.correct / t.total) * 100), firm: t.total >= MIN_TOPIC_SAMPLE }))
        .sort((a, b) => a.pct - b.pct);
    const firmTopics = topics.filter((t) => t.firm);
    const swot = {
        strengths: firmTopics.filter((t) => t.pct >= 80),
        weaknesses: firmTopics.filter((t) => t.pct < 60),
        opportunities: firmTopics.filter((t) => t.pct >= 60 && t.pct < 80),
        risks: firmTopics.filter((t) => t.pct < 40),
        reportCount,
        smallSampleCount: topics.length - firmTopics.length
    };
    const weakTopics = swot.weaknesses.slice(0, 5);

    // Subject strength: weighted accuracy per subject.
    const subjectMap = new Map();
    rows.forEach((r) => {
        const s = subjectMap.get(r.subjectName) || { name: r.subjectName, score: 0, total: 0, tests: 0 };
        s.score += r.score; s.total += r.total; s.tests += 1;
        subjectMap.set(r.subjectName, s);
    });
    const subjects = [...subjectMap.values()]
        .map((s) => ({ ...s, pct: Math.round((s.score / s.total) * 100) }))
        .sort((a, b) => b.pct - a.pct);

    // Chapter completion: distinct chapter numbers attempted per subject.
    const chapterRows = [];
    Object.entries(CHAPTER_TOTALS).forEach(([subjectName, info]) => {
        const chapters = new Set();
        rows.filter((r) => r.subjectName === subjectName).forEach((r) => {
            const m = /chapter\s*(\d+)/i.exec(r.testName);
            if (m) chapters.add(Number(m[1]));
        });
        if (chapters.size) {
            chapterRows.push({
                label: `${subjectName} chapters attempted`,
                done: Math.min(chapters.size, info.total),
                total: info.total,
                note: info.label
            });
        }
    });
    const mockPapers = new Set(rows.filter((r) => /mock/i.test(r.testName)).map((r) => `${r.subjectName}|${r.testName}`));
    if (mockPapers.size) {
        chapterRows.push({ label: 'Mock papers attempted', done: mockPapers.size, total: null, note: 'distinct papers, attempted only' });
    }

    // Streak + last 28 days of test activity (not total study time).
    const perDay = new Map();
    rows.forEach((r) => {
        if (!r.date) return;
        const k = dayKey(r.date);
        perDay.set(k, (perDay.get(k) || 0) + 1);
    });
    const last28 = [];
    for (let i = 27; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        last28.push({ date: d, count: perDay.get(dayKey(d)) || 0 });
    }
    let streak = 0;
    let cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (!perDay.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1); // morning grace
    while (perDay.has(dayKey(cursor))) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
    }

    const timed = rows.filter((r) => r.durationSeconds !== null);
    return {
        tests,
        average: tests ? Math.round(rows.reduce((t, r) => t + r.pct, 0) / tests) : null,
        accuracy: sumTotal ? Math.round((sumScore / sumTotal) * 100) : null,
        accuracyNums: { score: sumScore, total: sumTotal },
        passRate: tests ? Math.round((passed / tests) * 100) : null,
        passed,
        best: tests ? Math.round(Math.max(...rows.map((r) => r.pct))) : null,
        trend: chronological.slice(-12).map((r) => ({ pct: Math.round(r.pct), testName: r.testName })),
        improvement,
        topics, firmTopics, swot, weakTopics,
        subjects, chapterRows,
        streak,
        activeDays28: last28.filter((d) => d.count > 0).length,
        last28,
        timeTracked: {
            tests: timed.length,
            minutes: Math.round(timed.reduce((t, r) => t + r.durationSeconds, 0) / 60)
        }
    };
}

export function nextAction(agg) {
    if (!agg.tests) return 'Take your first chapter test — your charts, SWOT and streak will start here.';
    if (agg.weakTopics.length) {
        const w = agg.weakTopics[0];
        return `Revise “${w.topic}” (${w.pct}% — your weakest topic), then retake that chapter test.`;
    }
    if (!agg.swot.reportCount) return 'Complete a chapter or mock test while signed in to unlock your topic SWOT report.';
    if (agg.passRate !== null && agg.passRate < 60) return 'Practise a full mock test and review every wrong answer — aim to pass the 50% mark consistently.';
    return 'Keep the streak going: one more chapter test today, then review your weakest subject.';
}

function emptyState(title, text, href, label) {
    return `<div class="dash-empty"><strong>${esc(title)}</strong><p>${esc(text)}</p>${
        href ? `<a class="dash-btn" href="${esc(href)}">${esc(label)}</a>` : ''}</div>`;
}

function barRow(label, pct, valueText, href) {
    const inner = `<span class="dash-bar-label">${esc(label)}</span>
        <span class="dash-bar" role="img" aria-label="${esc(label)}: ${pct} percent"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i><em class="dash-bar-tick" title="50% pass mark"></em></span>
        <strong class="dash-bar-value">${esc(valueText)}</strong>`;
    return href
        ? `<a class="dash-bar-row dash-bar-link" href="${esc(href)}">${inner}</a>`
        : `<div class="dash-bar-row">${inner}</div>`;
}

function trendSvg(trend, mode) {
    const W = 560; const H = 220; const padL = 34; const padR = 12; const padT = 18; const padB = 26;
    const iw = W - padL - padR; const ih = H - padT - padB;
    const x = (i) => padL + (trend.length === 1 ? iw / 2 : (i / (trend.length - 1)) * iw);
    const y = (p) => padT + ih - (Math.max(0, Math.min(100, p)) / 100) * ih;
    let g = '';
    [0, 50, 100].forEach((p) => {
        g += `<line x1="${padL}" y1="${y(p)}" x2="${W - padR}" y2="${y(p)}" stroke="${p === 50 ? '#C9A227' : '#E8DCC3'}" stroke-width="${p === 50 ? 2 : 1}" ${p === 50 ? 'stroke-dasharray="6 4"' : ''}/>`
            + `<text x="${padL - 6}" y="${y(p) + 4}" text-anchor="end" font-size="11" fill="#6C757D">${p}%</text>`;
    });
    g += `<text x="${W - padR}" y="${y(50) - 6}" text-anchor="end" font-size="11" font-weight="700" fill="#8a6d1a">50% pass mark</text>`;
    if (mode === 'bar') {
        const bw = Math.min(34, iw / trend.length - 8);
        trend.forEach((r, i) => {
            g += `<rect x="${x(i) - bw / 2}" y="${y(r.pct)}" width="${bw}" height="${y(0) - y(r.pct)}" rx="4" fill="${r.pct >= PASS_MARK ? '#6B0518' : '#C9A227'}"><title>${esc(r.testName)}: ${r.pct}%</title></rect>`
                + `<text x="${x(i)}" y="${y(r.pct) - 5}" text-anchor="middle" font-size="11" font-weight="700" fill="#4A000E">${r.pct}%</text>`;
        });
    } else {
        const pts = trend.map((r, i) => `${x(i)},${y(r.pct)}`).join(' ');
        if (trend.length > 1) g += `<polyline points="${pts}" fill="none" stroke="#6B0518" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
        trend.forEach((r, i) => {
            g += `<circle cx="${x(i)}" cy="${y(r.pct)}" r="5" fill="${r.pct >= PASS_MARK ? '#6B0518' : '#C9A227'}" stroke="#fff" stroke-width="2"><title>${esc(r.testName)}: ${r.pct}%</title></circle>`
                + `<text x="${x(i)}" y="${y(r.pct) - 10}" text-anchor="middle" font-size="11" font-weight="700" fill="#4A000E">${r.pct}%</text>`;
        });
    }
    const latest = trend[trend.length - 1];
    return `<svg class="dash-trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Score trend, last ${trend.length} tests, latest ${latest.pct} percent, pass mark 50 percent">${g}</svg>`;
}

function donut(pct, label, sub, color) {
    const r = 52; const c = 2 * Math.PI * r;
    const filled = (Math.max(0, Math.min(100, pct)) / 100) * c;
    return `<div class="dash-donut"><div class="dash-ring">
        <svg viewBox="0 0 132 132" role="img" aria-label="${esc(label)} ${pct} percent">
        <circle cx="66" cy="66" r="${r}" fill="none" stroke="#F1E6D2" stroke-width="14"/>
        <circle cx="66" cy="66" r="${r}" fill="none" stroke="${color}" stroke-width="14" stroke-linecap="round"
          stroke-dasharray="${filled.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 66 66)"/></svg>
        <span class="dash-ring-val"><strong>${pct}%</strong><small>${esc(label)}</small></span></div>
        <p>${esc(sub)}</p></div>`;
}

function swotBox(title, topics, emptyText) {
    const items = topics.length
        ? `<ul>${topics.slice(0, 5).map((t) => `<li>${esc(t.topic)} <strong>${t.pct}%</strong> <span>(${t.correct}/${t.total})</span></li>`).join('')}</ul>`
        : `<p>${esc(emptyText)}</p>`;
    return `<div class="swot-box"><h3>${esc(title)}</h3>${items}</div>`;
}

function practiseHref(topic) {
    const m = /chapter\s*(\d+)/i.exec(topic.chapterName || '');
    if (topic.subjectName === 'Business, Technology and Finance' && m) {
        return `course-chapters.html?course=btf&mode=test&chapter=${m[1]}`;
    }
    if (topic.subjectName === 'Assurance') return 'assurance.html';
    return 'courses.html';
}

/* Render all chart sections into root. Returns the aggregate for KPI use. */
export function renderDashboardCharts(root, activities) {
    if (!root) return null;
    const agg = aggregateDashboard(activities);
    const insight = agg.improvement
        ? (agg.improvement.delta > 0
            ? `You improved ${agg.improvement.delta} points — from ${agg.improvement.first}% in your first ${agg.improvement.block} tests to ${agg.improvement.last}% in your last ${agg.improvement.block}. Keep going.`
            : agg.improvement.delta < 0
                ? `Your last ${agg.improvement.block} tests averaged ${agg.improvement.last}%, down from ${agg.improvement.first}% earlier. A focused revision session will help.`
                : `Your average is steady at ${agg.improvement.last}% across your last ${agg.improvement.block} tests.`)
        : (agg.tests
            ? 'Your preparation at a glance — progress, strengths, weak topics and what to practise next.'
            : 'No saved tests yet — take your first test and your progress charts will appear here.');

    const swotHtml = agg.swot.reportCount
        ? `<p class="dash-sub">Combined from ${agg.swot.reportCount} saved topic report(s), separate from your Score History below. Strengths ≥80% · Weaknesses &lt;60% · Opportunities 60–79% · Risks &lt;40%.${
            agg.swot.smallSampleCount ? ` ${agg.swot.smallSampleCount} topic(s) with fewer than ${MIN_TOPIC_SAMPLE} questions are left out so small samples do not mislead.` : ''}</p>
           <div class="swot-grid">
             ${swotBox('💪 Strengths', [...agg.swot.strengths].reverse(), 'No topic at 80% or above yet.')}
             ${swotBox('🎯 Weaknesses', agg.swot.weaknesses, 'No topic below 60%. Well done!')}
             ${swotBox('🌱 Opportunities', agg.swot.opportunities, 'No topic in the 60–79% range.')}
             ${swotBox('⚠️ Risks to readiness', agg.swot.risks, 'No topic below 40%.')}
           </div>`
        : emptyState('No SWOT report yet ★ PREMIUM',
            'Your topic SWOT is saved after a chapter or mock test with Premium access. Complete one while signed in and your strengths, weaknesses and risks will appear here.',
            'courses.html', 'Start a chapter test');

    const trendHtml = agg.trend.length
        ? `<div class="dash-toggle" role="group" aria-label="Score trend chart type">
             <button type="button" data-trend-mode="line" class="is-active" aria-pressed="true">Line</button>
             <button type="button" data-trend-mode="bar" aria-pressed="false">Bar</button></div>
           <div data-trend-chart>${trendSvg(agg.trend, 'line')}</div>
           <p class="dash-note">Last ${agg.trend.length} test(s), oldest → newest. Dashed gold line = 50% pass mark.</p>`
        : emptyState('No tests yet', 'Take your first chapter test and your score trend will appear here.', 'courses.html', 'Start a chapter test');

    const donutsHtml = agg.tests
        ? `<div class="dash-donuts">${donut(agg.accuracy, 'Accuracy', `${agg.accuracyNums.score} of ${agg.accuracyNums.total} marks correct across all saved tests`, '#6B0518')}${donut(agg.passRate, 'Pass rate', `${agg.passed} of ${agg.tests} tests passed (≥50%)`, '#C9A227')}</div>`
        : emptyState('No accuracy yet', 'Accuracy and pass rate appear after your first saved test.', 'mock-test.html', 'Try a mock test');

    const subjectsHtml = agg.subjects.length
        ? agg.subjects.map((s) => barRow(s.name, s.pct, `${s.pct}% · ${s.tests} test(s)`)).join('')
            + '<p class="dash-note">Weighted accuracy per subject. Gold tick = 50% pass mark. Only subjects with saved results are shown.</p>'
        : emptyState('No subject data yet', 'Subject strength appears after your first saved test.', 'courses.html', 'Explore courses');

    const weakHtml = agg.weakTopics.length
        ? agg.weakTopics.map((t) => barRow(t.topic, t.pct, `${t.pct}% (${t.correct}/${t.total})`, practiseHref(t))).join('')
            + '<p class="dash-note">Worst first. Tap a topic to practise that chapter test.</p>'
        : (agg.swot.reportCount
            ? emptyState('No weak topics', 'No topic is below 60% in your saved reports. Keep practising to stay sharp.', 'mock-test.html', 'Try a mock test')
            : emptyState('No topic data yet', 'Weak topics come from your saved SWOT reports after chapter or mock tests.', 'courses.html', 'Start a chapter test'));

    const chaptersHtml = agg.chapterRows.length
        ? agg.chapterRows.map((r) => (r.total
            ? barRow(r.label, Math.round((r.done / r.total) * 100), `${r.done}/${r.total}`)
            : `<div class="dash-bar-row"><span class="dash-bar-label">${esc(r.label)}</span><span class="dash-note">${esc(r.note)}</span><strong class="dash-bar-value">${r.done}</strong></div>`)).join('')
            + `<p class="dash-note">${agg.chapterRows.filter((r) => r.total).map((r) => `${esc(r.label)}: of ${r.total} ${esc(r.note)}.`).join(' ')}</p>`
        : emptyState('No chapters attempted yet', 'Chapters you attempt at least once will be counted here.', 'courses.html', 'Explore courses');

    const heat = agg.last28.map((d) => {
        const cls = d.count === 0 ? 'h0' : d.count === 1 ? 'h1' : d.count === 2 ? 'h2' : 'h3';
        const label = `${d.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}: ${d.count} test(s)`;
        return `<span class="dash-dot ${cls}" title="${esc(label)}" aria-label="${esc(label)}"></span>`;
    }).join('');
    const streakHtml = agg.tests
        ? `<div class="dash-streak"><strong>${agg.streak}</strong><span>day streak<br><small>${agg.activeDays28} active day(s) in the last 28 · ${agg.tests} test(s) total</small></span></div>
           <div class="dash-heat" role="img" aria-label="Test activity for the last 28 days, ${agg.activeDays28} active days">${heat}</div>
           <p class="dash-note">Last 28 days — one dot per day, darker = more tests. This is test activity, not total study time.</p>`
        : emptyState('No activity yet', 'Your streak starts with your first saved test. One test today = day 1.', 'courses.html', 'Start a chapter test');

    const timeHtml = agg.timeTracked.tests
        ? `<div class="dash-streak"><strong>${agg.timeTracked.minutes}</strong><span>minutes in timed tests<br><small>from ${agg.timeTracked.tests} test(s) with saved duration. Older results without a saved duration are not estimated.</small></span></div>`
        : emptyState('Time tracking is coming', 'New test results now save how long the test took. Older results have no saved duration, so study time is never guessed.', null, null);

    root.innerHTML = `
      <section class="dash-insight" aria-label="Progress insight and next action">
        <p class="dash-insight-text">${esc(insight)}</p>
        <div class="dash-next"><strong>▶ Next best action</strong><p>${esc(nextAction(agg))}</p></div>
      </section>
      <section class="dash-section swot-prominent" aria-label="Topic SWOT analysis">
        <h2>⭐ Topic SWOT Analysis <span class="premium-badge">PREMIUM</span></h2>
        ${swotHtml}
      </section>
      <div class="dash-grid">
        <section class="dash-section" aria-label="Score trend"><h2>Score Trend</h2>${trendHtml}</section>
        <section class="dash-section" aria-label="Accuracy and pass rate"><h2>Accuracy &amp; Pass Rate</h2><p class="dash-sub">All saved tests combined · pass mark 50%.</p>${donutsHtml}</section>
        <section class="dash-section" aria-label="Subject strength"><h2>Subject Strength</h2><p class="dash-sub">How strong each subject is right now.</p>${subjectsHtml}</section>
        <section class="dash-section" aria-label="Weak topics to revise first"><h2>Weak Topics — Revise First</h2><p class="dash-sub">Lowest topic accuracy, worst first.</p>${weakHtml}</section>
        <section class="dash-section" aria-label="Chapter completion"><h2>Chapter Completion</h2><p class="dash-sub">Chapters attempted at least once.</p>${chaptersHtml}</section>
        <section class="dash-section" aria-label="Study streak and activity"><h2>Study Streak &amp; Activity</h2>${streakHtml}</section>
        <section class="dash-section" aria-label="Time spent in tests"><h2>Time in Tests</h2>${timeHtml}</section>
      </div>`;

    root.querySelectorAll('[data-trend-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            root.querySelectorAll('[data-trend-mode]').forEach((b) => {
                b.classList.toggle('is-active', b === btn);
                b.setAttribute('aria-pressed', String(b === btn));
            });
            const chart = root.querySelector('[data-trend-chart]');
            if (chart) chart.innerHTML = trendSvg(agg.trend, btn.getAttribute('data-trend-mode'));
        });
    });
    return agg;
}
