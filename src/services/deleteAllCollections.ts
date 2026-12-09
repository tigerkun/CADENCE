import type { Firestore } from 'firebase/firestore';

type FirestoreApi = typeof import('firebase/firestore');

/**
 * S7 / B3 "Delete All My Data": every collection under users/{uid}/.
 * Phase B sync collections (mail / classroomPosts / syncState) live at
 * users/{uid}/<col>/<docId> — inside the rules wildcard users/{userId}/{document=**}.
 * Extracted so the emulator rules test exercises the exact production path list.
 */
export const DELETE_ALL_COLLECTIONS = [
  'settings',
  'academicEvents',
  'dayOrderOverrides',
  'courses',
  'attendanceLogs',
  'tasks',
  'gymDays',
  'workoutLogs',
  'payments',
  'recurringDues',
  'dailyMetrics',
  'habits',
  'studyBlocks',
  'focusSessions',
  'examPrepPlans',
  'courseGrades',
  'personalReminders',
  'splitPeople',
  'splitExpenses',
  'splitSettlements',
  'whiteboardNotes',
  'lectureRecaps',
  // Phase B bounded-sync collections
  'mail',
  'classroomPosts',
  'syncState',
] as const;

/** Firestore batch limit is 500 writes; stay under it. */
const FIRESTORE_BATCH_LIMIT = 450;

export async function deleteAllUserCollections(
  uid: string,
  db: Firestore,
  fsApi: FirestoreApi,
  onError?: (colName: string, err: unknown) => void
): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {};
  for (const colName of DELETE_ALL_COLLECTIONS) {
    try {
      const snap = await fsApi.getDocs(fsApi.collection(db, 'users', uid, colName));
      let count = 0;
      if (!snap.empty) {
        for (let i = 0; i < snap.docs.length; i += FIRESTORE_BATCH_LIMIT) {
          const chunk = snap.docs.slice(i, i + FIRESTORE_BATCH_LIMIT);
          const batch = fsApi.writeBatch(db);
          chunk.forEach((d) => batch.delete(d.ref));
          await batch.commit();
          count += chunk.length;
        }
      }
      deleted[colName] = count;
    } catch (err) {
      deleted[colName] = -1;
      onError?.(colName, err);
    }
  }
  return deleted;
}
