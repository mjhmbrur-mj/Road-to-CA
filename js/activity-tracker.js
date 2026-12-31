import { auth, db } from './firebase-client.js';
import { addDoc, collection, getDocs, query, serverTimestamp, where } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const subjects = {
    assurance: 'Assurance',
    btf: 'Business, Technology and Finance'
};

export async function saveQuizActivity({ subjectId, activityName, score, totalQuestions, topicReport, durationSeconds }) {
    const user = auth.currentUser;
    if (!user) return false;

    if (!Object.hasOwn(subjects, subjectId)
        || typeof activityName !== 'string'
        || !activityName.trim()
        || activityName.length > 160
        || !Number.isInteger(score)
        || !Number.isInteger(totalQuestions)
        || score < 0
        || totalQuestions < 1
        || score > totalQuestions
        || (topicReport !== undefined
            && (!topicReport
                || topicReport.version !== 1
                || !Array.isArray(topicReport.topics)
                || topicReport.topics.length < 1
                || topicReport.topics.length > 30
                || !Number.isInteger(topicReport.score)
                || !Number.isInteger(topicReport.totalMarks)
                || !Number.isInteger(topicReport.percentage)
                || typeof topicReport.passed !== 'boolean'
                || !Number.isInteger(topicReport.questionCount)
                || topicReport.questionCount < 1
                || topicReport.questionCount > 100
                || !Number.isInteger(topicReport.correctCount)
                || topicReport.correctCount < 0
                || topicReport.correctCount > topicReport.questionCount
                || topicReport.marksPerQuestion !== 2
                || topicReport.totalMarks !== topicReport.questionCount * topicReport.marksPerQuestion
                || topicReport.score !== topicReport.correctCount * topicReport.marksPerQuestion
                || topicReport.percentage !== Math.round(topicReport.score / topicReport.totalMarks * 100)
                || topicReport.passed !== (topicReport.percentage >= 50)
                || typeof topicReport.candidateName !== 'string'
                || topicReport.candidateName.length > 120
                || typeof topicReport.candidatePhotoURL !== 'string'
                || topicReport.candidatePhotoURL.length > 2048))) {
        throw new TypeError('Invalid quiz activity.');
    }

    const activity = {
        subjectId,
        subjectName: subjects[subjectId],
        testName: activityName.trim(),
        score,
        totalQuestions,
        completedAt: serverTimestamp()
    };
    if (topicReport !== undefined) activity.topicReport = topicReport;
    // Real measured duration only; old results are never estimated.
    if (Number.isInteger(durationSeconds) && durationSeconds > 0 && durationSeconds <= 21600) {
        activity.durationSeconds = durationSeconds;
    }

    try {
        await addDoc(collection(db, 'users', user.uid, 'testResults'), activity);
    } catch (error) {
        // Until the latest Firestore rules (allowing durationSeconds) are
        // published, retry once without the new field so saving never breaks.
        if (activity.durationSeconds === undefined || error?.code !== 'permission-denied') throw error;
        const { durationSeconds: _dropped, ...withoutDuration } = activity;
        await addDoc(collection(db, 'users', user.uid, 'testResults'), withoutDuration);
    }
    return true;
}

// Signed-in state + attempts already saved for one test, counted from
// testResults matching the exact test name. used is null when the count
// could not be read.
export async function getAttemptStatus(activityName) {
    if (typeof activityName !== 'string' || !activityName.trim()) return { signedIn: false, used: null };
    let user = auth.currentUser;
    if (!user) {
        const { onAuthStateChanged } = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js');
        user = await new Promise((resolve) => {
            const stop = onAuthStateChanged(auth, (u) => { stop(); resolve(u); });
            setTimeout(() => { stop(); resolve(auth.currentUser); }, 2500);
        });
    }
    if (!user) return { signedIn: false, used: null };
    try {
        const snap = await getDocs(query(
            collection(db, 'users', user.uid, 'testResults'),
            where('testName', '==', activityName.trim())
        ));
        return { signedIn: true, used: snap.size };
    } catch (error) {
        console.error('Unable to count previous attempts.', error);
        return { signedIn: true, used: null };
    }
}

export async function countQuizAttempts(activityName) {
    const status = await getAttemptStatus(activityName);
    return status.used;
}
