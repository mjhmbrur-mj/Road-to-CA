const testNumber = Number(new URLSearchParams(window.location.search).get('test'));
const isBtf = new URLSearchParams(window.location.search).get('subject') === 'btf';
const subjectId = isBtf ? 'btf' : 'assurance';
const subjectName = isBtf ? 'Business, Technology and Finance (BTF)' : 'Assurance';
const mockTests = isBtf ? window.btfMockTests : window.assuranceMockTests;
const test = mockTests?.find((mock) => mock.id === testNumber);
const title = document.getElementById('testTitle');
const description = document.getElementById('testDescription');
const loadError = document.getElementById('loadError');
const startPanel = document.getElementById('startPanel');
const examPanel = document.getElementById('examPanel');
document.getElementById('testEyebrow').textContent = `${subjectName} Mock Examination`;

function showLoadError(message) {
    loadError.textContent = message;
    loadError.hidden = false;
    startPanel.hidden = true;
    examPanel.hidden = true;
}

if (!test) {
    title.textContent = 'Mock test not found';
    description.textContent = '';
    showLoadError(`Choose one of the five ${subjectName} mock tests from the mock-test hub.`);
} else if (test.questions.length !== 50 || test.questions.some((question) =>
    !Array.isArray(question.options)
    || question.options.length !== 4
    || !Number.isInteger(question.answer)
    || question.answer < 0
    || question.answer > 3
    || typeof question.q !== 'string'
    || typeof question.explanation !== 'string'
)) {
    title.textContent = test.title;
    description.textContent = '';
    showLoadError('This mock test could not be loaded because its question data is incomplete.');
} else {
    const activityName = `${subjectName} ${test.title}`;
    title.textContent = activityName;
    description.textContent = 'Full-length ICAB Certificate Level practice paper: 50 MCQs, 100 marks, 90 minutes.';
    startPanel.hidden = false;

    document.getElementById('beginTest').addEventListener('click', async () => {
        startPanel.hidden = true;
        examPanel.hidden = false;
        let attemptsLabel = 'Sign in with Google to track attempts and save your SWOT report.';
        try {
            const { countQuizAttempts } = await import('./activity-tracker.js');
            const used = await countQuizAttempts(activityName);
            if (used !== null) {
                attemptsLabel = `${used} attempt(s) already taken · ${Math.max(0, 5 - used)} of 5 remaining`;
            }
        } catch (error) {
            console.error('Unable to load attempt count.', error);
        }
        window.RoadExam.start({
            container: examPanel,
            title: activityName,
            shortTitle: test.title,
            questions: test.questions.map((q) => ({
                text: q.q,
                options: q.options,
                correct: [q.answer],
                explanation: q.explanation,
                reference: subjectName,
                raw: q
            })),
            durationSeconds: 90 * 60,
            marksPerQuestion: 2,
            attemptsLabel,
            exitHref: 'mock-test.html',
            exitLabel: 'Exit to mock tests',
            onSubmit: async (result, responses, extraEl) => {
                let topicReport;
                let premiumReportAccess = false;
                try {
                    const { createTopicReport, renderTopicReport, previewTopicReport, hasPremiumReportAccess } =
                        await import('./topic-analysis.js');
                    topicReport = createTopicReport({ subjectId, chapterName: activityName, responses });
                    premiumReportAccess = hasPremiumReportAccess();
                    renderTopicReport(extraEl, topicReport, { locked: !premiumReportAccess });
                    if (premiumReportAccess) {
                        const download = document.createElement('button');
                        download.className = 'btn btn-outline topic-report-download';
                        download.type = 'button';
                        download.textContent = 'Preview / Download PDF';
                        download.addEventListener('click', () => previewTopicReport(topicReport, activityName));
                        extraEl.appendChild(download);
                    }
                } catch (error) {
                    console.error('Unable to generate the mock topic report.', error);
                }
                const { saveQuizActivity } = await import('./activity-tracker.js');
                const saved = await saveQuizActivity({
                    subjectId,
                    activityName,
                    score: result.score,
                    totalQuestions: result.totalMarks,
                    ...(topicReport && premiumReportAccess ? { topicReport } : {})
                });
                return saved
                    ? (topicReport && premiumReportAccess
                        ? 'Result and SWOT report saved to your student dashboard.'
                        : 'Result saved to your student dashboard.')
                    : 'Sign in with Google before the test to save results to your dashboard.';
            }
        });
    }, { once: true });
}
