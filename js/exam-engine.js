/* Road To CA shared real CA exam environment (original, maroon/gold).
   Used by chapter-wise tests and mock tests with existing MCQs.
   Result saving is delegated to the page so existing testResults/SWOT
   fields stay exactly as before. */
(function () {
    'use strict';
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }
    function fmt(sec) {
        sec = Math.max(0, sec);
        return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    }
    var PASS_MARK = 50;
    var ATTEMPT_LIMIT = 5;
    // Pure attempt gate (also used by logic tests). Guests are prompted to
    // sign in so attempts can be counted; signed-in students who have used
    // all 5 attempts for this test cannot start again.
    function attemptGate(opts) {
        var limit = opts.attemptsLimit || ATTEMPT_LIMIT;
        var used = typeof opts.attemptsUsed === 'number' ? opts.attemptsUsed : null;
        if (!opts.signedIn) return { state: 'guest', used: null, remaining: null, limit: limit };
        if (used === null) return { state: 'unknown', used: null, remaining: null, limit: limit };
        if (used >= limit) return { state: 'blocked', used: used, remaining: 0, limit: limit };
        return { state: 'allowed', used: used, remaining: limit - used, limit: limit };
    }

    // Pure scoring helper (also used by logic tests).
    function scoreExam(questions, answers, marksPerQuestion) {
        let correct = 0, wrong = 0, unanswered = 0;
        questions.forEach((q, i) => {
            const sel = answers[i] || [];
            if (!sel.length) { unanswered += 1; return; }
            const ok = sel.length === q.correct.length && sel.every((a) => q.correct.includes(a));
            if (ok) correct += 1; else wrong += 1;
        });
        const totalMarks = questions.length * marksPerQuestion;
        const score = correct * marksPerQuestion;
        return {
            correct, wrong, unanswered, score, totalMarks,
            percentage: totalMarks ? Math.round(score / totalMarks * 100) : 0
        };
    }

    // Seeded RNG so one attempt has one stable option order, while every
    // new attempt (retake included) gets a fresh shuffle.
    function mulberry32(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    function shuffled(list, rand) {
        const out = list.slice();
        for (let i = out.length - 1; i > 0; i -= 1) {
            const j = Math.floor(rand() * (i + 1));
            const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
        }
        return out;
    }
    // Some banks store the letter inside the option text ("A. ..."). The
    // engine prints its own letter, so drop a stored prefix that matches
    // the option's original position; after shuffling it would be wrong.
    function cleanOption(text, origIndex) {
        const s = String(text == null ? '' : text);
        const m = s.match(/^\s*([A-Da-d])[.)]\s+/);
        if (m && m[1].toUpperCase() === 'ABCD'[origIndex]) return s.slice(m[0].length);
        return s;
    }
    // Randomise option order per attempt without touching the question
    // bank. The mock banks store almost every correct answer as option A,
    // so the correct option is placed at a balanced random position:
    // across one paper the correct answers spread evenly over A-D (for a
    // 50-question mock, 13/13/12/12 in random order) instead of clustering.
    // "All/None of the above" is reworded to "All/None of the other
    // options" so it stays true in any position (pinning it last would
    // make D the correct answer far too often in chapter tests).
    // Multi-answer questions shuffle all options. Input is never mutated.
    function shuffleQuestions(questions, seed) {
        const rand = mulberry32(typeof seed === 'number'
            ? seed
            : ((Date.now() ^ Math.floor(Math.random() * 0xFFFFFFFF)) >>> 0));
        const prepared = questions.map((q) => {
            const options = (q.options || []).map((o, i) => cleanOption(o, i)
                .replace(/\ball of the above\b/i, 'All of the other options')
                .replace(/\bnone of the above\b/i, 'None of the other options'));
            const correct = Array.isArray(q.correct) ? q.correct.slice() : [];
            return { q, options, correct, free: options.map((_, i) => i) };
        });
        // Balanced target positions for single-answer questions, grouped
        // by how many free (non-pinned) slots they have.
        const targets = {};
        const groups = {};
        prepared.forEach((p, qi) => {
            if (p.correct.length === 1 && p.free.includes(p.correct[0])) {
                const key = p.free.length;
                if (!groups[key]) groups[key] = [];
                groups[key].push(qi);
            }
        });
        Object.keys(groups).forEach((key) => {
            const slots = Number(key);
            const offset = Math.floor(rand() * slots);
            const deck = groups[key].map((_, i) => (i + offset) % slots);
            shuffled(deck, rand).forEach((pos, i) => { targets[groups[key][i]] = pos; });
        });
        return prepared.map((p, qi) => {
            let order;
            if (targets[qi] !== undefined) {
                const distractors = shuffled(p.free.filter((i) => i !== p.correct[0]), rand);
                order = [];
                let d = 0;
                for (let pos = 0; pos < p.free.length; pos += 1) {
                    order.push(pos === targets[qi] ? p.correct[0] : distractors[d++]);
                }
            } else {
                order = shuffled(p.free, rand);
            }
            const correct = order
                .map((orig, pos) => (p.correct.includes(orig) ? pos : -1))
                .filter((pos) => pos >= 0)
                .sort((a, b) => a - b);
            return Object.assign({}, p.q, {
                options: order.map((orig) => p.options[orig]),
                correct: correct
            });
        });
    }

    function startExam(opts) {
        const container = opts.container;
        const questions = shuffleQuestions(opts.questions, opts.shuffleSeed);
        const marks = opts.marksPerQuestion || 2;
        const total = questions.length;
        let cur = 0;
        const answers = {}; // index -> [optionIndex]
        const flags = {};
        let seconds = opts.durationSeconds;
        let timer = null;
        let submitted = false;
        let navOpen = false;
        const startedAt = Date.now();

        container.innerHTML = '<div class="rex"><div class="rex-mobilebar"><b>' + esc(opts.shortTitle || opts.title) +
            '</b><div class="rex-timer" data-rex-mtimer>' + fmt(seconds) +
            '</div><button type="button" data-rex-questions aria-label="Open question list">☰ Questions</button></div>' +
            '<button type="button" class="rex-sidetab" data-rex-questions aria-label="Open question list to jump to any question">' +
            '<span>☰ Questions</span><b data-rex-sidecount>1/' + total + '</b></button>' +
            '<div class="rex-navbackdrop" data-rex-navbackdrop hidden></div>' +
            '<div data-rex-app></div><div data-rex-modal></div></div>';
        const app = container.querySelector('[data-rex-app]');
        const modalBox = container.querySelector('[data-rex-modal]');

        function modal(html) {
            modalBox.innerHTML = '<div class="rex-modalbg"><div class="rex-modal" role="dialog" aria-modal="true">' + html + '</div></div>';
        }
        function closeModal() { modalBox.innerHTML = ''; }

        function render() {
            const q = questions[cur];
            const sel = answers[cur] || [];
            const answeredCount = Object.keys(answers).filter((k) => answers[k].length).length;
            let cells = '';
            for (let i = 0; i < total; i += 1) {
                const cls = [answers[i] && answers[i].length ? 'answered' : '', flags[i] ? 'flagged' : '', i === cur ? 'current' : ''].join(' ');
                cells += '<button type="button" class="' + cls + '" data-rex-jump="' + i + '" aria-label="Question ' + (i + 1) + '">' + (i + 1) + '</button>';
            }
            const sideCount = container.querySelector('[data-rex-sidecount]');
            if (sideCount) sideCount.textContent = (cur + 1) + '/' + total;
            const sideTabEl = container.querySelector('.rex-sidetab');
            if (sideTabEl) sideTabEl.style.visibility = navOpen ? 'hidden' : '';
            const backdrop = container.querySelector('[data-rex-navbackdrop]');
            if (backdrop) backdrop.hidden = !navOpen;
            const multi = q.correct.length > 1;
            app.innerHTML =
                '<div class="rex-grid">' +
                '<aside class="rex-card rex-leftbox"><div><div class="rex-qnum">Question ' + (cur + 1) + '</div>' +
                '<div class="rex-status">' + (sel.length ? 'Answered' : 'Not yet answered') + '</div>' +
                '<div class="rex-marks">Marks: ' + marks.toFixed(2) + '</div></div>' +
                '<button type="button" class="rex-flagbtn' + (flags[cur] ? ' on' : '') + '" data-rex-flag>' +
                (flags[cur] ? '⚑ Remove flag' : '⚐ Flag question') + '</button></aside>' +
                '<main class="rex-card rex-qcard"><div class="rex-qtext">' + esc(q.text) + '</div>' +
                (multi ? '<p class="rex-legend">Select ' + q.correct.length + ' answers.</p>' : '') +
                q.options.map((o, i) =>
                    '<label class="rex-opt' + (sel.includes(i) ? ' sel' : '') + '">' +
                    '<input type="' + (multi ? 'checkbox' : 'radio') + '" name="rex-opt" value="' + i + '"' + (sel.includes(i) ? ' checked' : '') + '>' +
                    '<span class="rex-letter">' + 'abcd'[i] + '.</span><span>' + esc(o) + '</span></label>').join('') +
                '<button type="button" class="rex-clear" data-rex-clear>Clear my choice</button>' +
                '<div class="rex-navrow"><button type="button" class="rex-btn" data-rex-prev' + (cur === 0 ? ' disabled' : '') + '>← Previous</button>' +
                '<button type="button" class="rex-btn primary" data-rex-next>' + (cur === total - 1 ? 'Finish →' : 'Next →') + '</button></div></main>' +
                '<aside class="rex-card rex-rightbox' + (navOpen ? ' open' : '') + '" data-rex-right aria-label="Question navigation">' +
                '<button type="button" class="rex-navclose" data-rex-navclose aria-label="Close question list">×</button><div class="rex-examtitle">' + esc(opts.title) + '</div>' +
                '<div class="rex-timer"><small>TIME LEFT</small><span data-rex-timer>' + fmt(seconds) + '</span></div>' +
                '<div class="rex-legend"><b>Quiz navigation</b> · Answered ' + answeredCount + '/' + total + '</div>' +
                '<div class="rex-qgrid">' + cells + '</div>' +
                '<div class="rex-legend">■ Answered &nbsp; ⚑ Flagged (red corner) &nbsp; ▣ Current</div>' +
                '<button type="button" class="rex-btn primary rex-finish" data-rex-finish>Finish attempt</button></aside></div>';

            app.querySelectorAll('input[name="rex-opt"]').forEach((input) => {
                input.addEventListener('change', () => {
                    const v = Number(input.value);
                    if (multi) {
                        const set = new Set(answers[cur] || []);
                        if (input.checked) set.add(v); else set.delete(v);
                        answers[cur] = Array.from(set).sort();
                    } else {
                        answers[cur] = [v];
                    }
                    render();
                });
            });
            app.querySelector('[data-rex-clear]').addEventListener('click', () => { delete answers[cur]; render(); });
            app.querySelector('[data-rex-flag]').addEventListener('click', () => { flags[cur] = !flags[cur]; render(); });
            const prev = app.querySelector('[data-rex-prev]');
            if (prev) prev.addEventListener('click', () => { if (cur > 0) { cur -= 1; render(); } });
            app.querySelector('[data-rex-next]').addEventListener('click', () => {
                if (cur < total - 1) { cur += 1; render(); } else showFinish();
            });
            app.querySelector('[data-rex-finish]').addEventListener('click', showFinish);
            app.querySelectorAll('[data-rex-jump]').forEach((b) => b.addEventListener('click', () => {
                cur = Number(b.getAttribute('data-rex-jump'));
                navOpen = false;
                render();
                container.scrollIntoView({ block: 'start', behavior: 'smooth' });
            }));
            const navClose = app.querySelector('[data-rex-navclose]');
            if (navClose) navClose.addEventListener('click', () => { navOpen = false; render(); });
        }

        function showFinish() {
            const answeredCount = Object.keys(answers).filter((k) => answers[k].length).length;
            const un = total - answeredCount;
            const fl = Object.keys(flags).filter((k) => flags[k]).length;
            modal('<h2>Finish attempt?</h2><div class="rex-warn">You have <b>' + un + ' unanswered</b> question(s) and <b>' +
                fl + ' flagged</b> question(s).<br>Once submitted, answers cannot be changed.</div>' +
                '<div class="rex-row"><button type="button" class="rex-btn" data-rex-cancel>Cancel — back to exam</button>' +
                '<button type="button" class="rex-btn primary" data-rex-submit>Finish &amp; Submit</button></div>');
            modalBox.querySelector('[data-rex-cancel]').addEventListener('click', closeModal);
            modalBox.querySelector('[data-rex-submit]').addEventListener('click', () => { closeModal(); submit(); });
        }

        async function submit() {
            if (submitted) return;
            submitted = true;
            if (timer) clearInterval(timer);
            const result = scoreExam(questions, answers, marks);
            result.flagged = Object.keys(flags).filter((k) => flags[k]).length;
            result.timeTakenSeconds = Math.round((Date.now() - startedAt) / 1000);
            const responses = questions.map((q, i) => {
                const sel = answers[i] || [];
                return {
                    question: q.raw || q,
                    isCorrect: sel.length === q.correct.length && sel.every((a) => q.correct.includes(a)),
                    selectedAnswers: sel.map((a) => q.options[a]),
                    correctAnswers: q.correct.map((a) => q.options[a]),
                    selectedIndex: sel,
                    correctIndex: q.correct
                };
            });
            const mins = Math.max(1, Math.round(result.timeTakenSeconds / 60));
            let review = '';
            questions.forEach((q, i) => {
                const sel = answers[i] || [];
                const st = !sel.length ? 'skip' : responses[i].isCorrect ? 'ok' : 'bad';
                const label = st === 'ok' ? 'Correct' : st === 'bad' ? 'Incorrect' : 'Unanswered';
                review += '<div class="rex-review ' + st + '"><span class="rex-tag">Q' + (i + 1) + ' · ' + label + '</span>' +
                    '<p><b>' + esc(q.text) + '</b></p><p>Your answer: ' +
                    (sel.length ? sel.map((a) => 'abcd'[a] + '. ' + esc(q.options[a])).join('; ') : '—') +
                    '<br>Correct answer: ' + q.correct.map((a) => 'abcd'[a] + '. ' + esc(q.options[a])).join('; ') + '</p>' +
                    (q.explanation ? '<div class="rex-expl"><b>Explanation:</b> ' + esc(q.explanation) +
                        (q.reference ? '<br><small>Reference: ' + esc(q.reference) + '</small>' : '') + '</div>' : '') + '</div>';
            });
            navOpen = false;
            const sideTab = container.querySelector('.rex-sidetab');
            if (sideTab) sideTab.style.display = 'none';
            const bd = container.querySelector('[data-rex-navbackdrop]');
            if (bd) bd.hidden = true;
            app.innerHTML = '<div class="rex-card rex-result"><h2>' + esc(opts.title) + ' — Result</h2>' +
                '<div class="rex-score"><div><b>' + result.score + '/' + result.totalMarks + '</b>Score</div>' +
                '<div><b>' + result.correct + '/' + total + '</b>Correct</div>' +
                '<div><b>' + result.percentage + '%</b>Percentage</div>' +
                '<div><b>' + mins + ' min</b>Time taken</div></div>' +
                '<p>Correct ' + result.correct + ' · Wrong ' + result.wrong + ' · Unanswered ' + result.unanswered +
                ' · Flagged ' + result.flagged + ' · <b>' + (result.percentage >= PASS_MARK ? 'Pass' : 'Below pass mark') + '</b> (pass mark ' + PASS_MARK + '%)</p>' +
                '<p data-rex-save role="status">Saving your result...</p><div data-rex-extra></div>' +
                '<p><button type="button" class="rex-btn primary" data-rex-retake>Retake Exam</button> ' +
                (opts.exitHref ? '<a class="rex-btn" href="' + esc(opts.exitHref) + '">' + esc(opts.exitLabel || 'Back') + '</a>' : '') +
                (opts.onExit ? ' <button type="button" class="rex-btn" data-rex-exit>' + esc(opts.exitLabel || 'Exit') + '</button>' : '') + '</p>' +
                '<h3 style="color:#6b0518">Review answers</h3>' + review + '</div>';
            container.scrollIntoView({ block: 'start' });
            const retake = app.querySelector('[data-rex-retake]');
            if (retake) retake.addEventListener('click', () => { if (opts.onRetake) opts.onRetake(); else location.reload(); });
            const exitBtn = app.querySelector('[data-rex-exit]');
            if (exitBtn) exitBtn.addEventListener('click', () => opts.onExit());
            const saveEl = app.querySelector('[data-rex-save]');
            const extraEl = app.querySelector('[data-rex-extra]');
            if (opts.onSubmit) {
                try {
                    const msg = await opts.onSubmit(result, responses, extraEl);
                    if (msg) saveEl.textContent = msg;
                } catch (e) {
                    console.error('Exam result save failed', e);
                    saveEl.textContent = 'Your result is shown, but it could not be saved to your dashboard.';
                }
            } else {
                saveEl.textContent = '';
            }
        }

        function begin() {
            closeModal();
            render();
            timer = setInterval(() => {
                seconds -= 1;
                const t = app.querySelector('[data-rex-timer]');
                if (t) t.textContent = fmt(seconds);
                const mt = container.querySelector('[data-rex-mtimer]');
                if (mt) mt.textContent = fmt(seconds);
                if (seconds <= 0) { clearInterval(timer); submit(); }
            }, 1000);
        }

        container.querySelectorAll('[data-rex-questions]').forEach((b) => b.addEventListener('click', () => {
            navOpen = !navOpen;
            render();
        }));
        const navBackdrop = container.querySelector('[data-rex-navbackdrop]');
        if (navBackdrop) navBackdrop.addEventListener('click', () => { navOpen = false; render(); });

        render();
        const gate = attemptGate(opts);
        let attemptsLine = '';
        if (gate.state === 'blocked') {
            attemptsLine = '<div class="rex-warn" data-rex-attempts-blocked><b>You have used all ' + gate.limit +
                ' attempts for this test.</b><br>Well done for practising — please revise the chapter and try a different test. ' +
                'Your saved results are on your dashboard.</div>';
        } else if (gate.state === 'guest') {
            attemptsLine = '<div class="rex-warn" data-rex-guest-prompt><b>Please sign in with Google</b> so your ' +
                gate.limit + ' attempts can be counted and your result saved. ' +
                'You may continue as a guest, but the result will not be saved.</div>';
        } else if (gate.state === 'allowed') {
            attemptsLine = '<p data-rex-attempts><b>Attempts:</b> ' + gate.used + ' of ' + gate.limit +
                ' used · ' + gate.remaining + ' remaining</p>';
        } else if (opts.attemptsLabel) {
            attemptsLine = '<p><b>Attempts:</b> ' + esc(opts.attemptsLabel) + '</p>';
        }
        const enterButton = gate.state === 'blocked'
            ? ''
            : '<button type="button" class="rex-btn primary" data-rex-enter>' +
              (gate.state === 'guest' ? 'Continue as guest' : 'Enter into Exam') + '</button>';
        const signInButton = gate.state === 'guest'
            ? '<a class="rex-btn primary" data-rex-signin href="' + esc(opts.signInHref || 'profile.html') + '">Sign in with Google</a>'
            : '';
        modal('<h2>' + esc(opts.title) + ' — Instructions</h2>' +
            '<p><b>' + total + ' questions</b> · ' + Math.round(opts.durationSeconds / 60) + ' minutes · ' +
            marks + ' mark(s) per correct answer · ' + (total * marks) + ' marks total · pass mark ' + PASS_MARK + '%</p>' + attemptsLine +
            '<ul><li>Real CA exam environment: one question at a time, timer for the whole sitting.</li>' +
            '<li>You may skip a question and return using the numbered navigation panel.</li>' +
            '<li>Flag a question to review it later. Clear my choice removes your answer.</li>' +
            '<li>Answer options are shuffled for every attempt, so the correct answer is not always in the same position.</li>' +
            '<li>For numeric/scenario answers, type numbers without commas.</li>' +
            '<li>When time ends, the exam submits automatically.</li>' +
            '<li>After submitting, your SWOT analysis is shown on the result screen.</li></ul>' +
            '<div class="rex-row">' +
            (opts.exitHref ? '<a class="rex-btn" href="' + esc(opts.exitHref) + '">' + (gate.state === 'blocked' ? 'Back' : 'Cancel') + '</a>' : '<button type="button" class="rex-btn" data-rex-cancel2>' + (gate.state === 'blocked' ? 'Close' : 'Cancel') + '</button>') +
            signInButton + enterButton + '</div>');
        const cancel2 = modalBox.querySelector('[data-rex-cancel2]');
        if (cancel2) cancel2.addEventListener('click', () => { closeModal(); if (opts.onExit) opts.onExit(); });
        const enter = modalBox.querySelector('[data-rex-enter]');
        if (enter) enter.addEventListener('click', begin);
    }

    if (typeof window !== 'undefined') window.RoadExam = { start: startExam, scoreExam: scoreExam, attemptGate: attemptGate, shuffleQuestions: shuffleQuestions, PASS_MARK: PASS_MARK, ATTEMPT_LIMIT: ATTEMPT_LIMIT };
    if (typeof module !== 'undefined' && module.exports) module.exports = { scoreExam, attemptGate, shuffleQuestions, PASS_MARK, ATTEMPT_LIMIT };
})();
