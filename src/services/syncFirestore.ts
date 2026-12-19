import { loadFirebaseRuntime } from './firebaseLoader';
import { SCHEMA_VERSION } from '../types/cadence';
import type {
  ClassroomPostDoc,
  MailMessageDoc,
  SyncCursor,
  SyncStateDoc,
  SyncUsageDaily,
} from '../types/cadence';

/**
 * Phase B: bounded Firestore persistence for the Google sync engine.
 * Collections live under users/{uid}/ and stay inside the existing owner-only
 * rules wildcard — no rules change required.
 */

export const SYNC_STATE_COLLECTION = 'syncState';
export const SYNC_STATE_DOC_ID = 'latest';
export const MAIL_COLLECTION = 'mail';
export const CLASSROOM_POSTS_COLLECTION = 'classroomPosts';

/** Bounded cold-open read sizes (docs, not messages fetched from Google). */
export const MAIL_READ_LIMIT = 100;
export const CLASSROOM_POSTS_READ_LIMIT = 100;
/** Firestore batch limit is 500 writes; stay under it. */
const WRITE_BATCH_SIZE = 400;

/**
 * Firestore setDoc/writeBatch REJECT any `undefined` field value anywhere in
 * the payload ("Unsupported field value: undefined") — and recordSyncSuccess
 * legitimately produces `backoffUntilUtc: undefined`, `lastError: undefined`,
 * `phase: undefined` inside cursors. This silently killed every syncState
 * write in production (doc 404 → Coverage Report never rendered). Strip
 * recursively; arrays map element-wise (Firestore also rejects undefined
 * array entries).
 */
export function stripUndefinedDeep(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map((v) => {
      const cleaned = stripUndefinedDeep(v);
      return cleaned === undefined ? null : cleaned;
    });
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    // Firestore sentinel types (Timestamp, GeoPoint, DocumentReference) are
    // class instances — leave them untouched.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripUndefinedDeep(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return value;
}

function stripUndefined<T extends Record<string, unknown>>(data: T): Record<string, unknown> {
  return stripUndefinedDeep(data) as Record<string, unknown>;
}

export async function readSyncState(uid: string): Promise<SyncStateDoc | null> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return null;
  try {
    const snap = await fs.getDoc(
      fs.doc(fb.db, 'users', uid, SYNC_STATE_COLLECTION, SYNC_STATE_DOC_ID)
    );
    if (!snap.exists()) return null;
    const data = snap.data() as Partial<SyncStateDoc>;
    return {
      ownerId: uid,
      cursors: (data.cursors ?? {}) as Record<string, SyncCursor>,
      usage: data.usage as SyncUsageDaily | undefined,
      updatedAtUtc: data.updatedAtUtc ?? new Date(0).toISOString(),
      schemaVersion: data.schemaVersion ?? SCHEMA_VERSION,
    };
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.GET, `${uid}/${SYNC_STATE_COLLECTION}/${SYNC_STATE_DOC_ID}`, true);
    return null;
  }
}

export async function writeSyncState(
  uid: string,
  cursors: Record<string, SyncCursor>,
  usage?: SyncUsageDaily
): Promise<void> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return;
  const doc: SyncStateDoc = {
    ownerId: uid,
    cursors,
    ...(usage ? { usage } : {}),
    updatedAtUtc: new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
  };
  try {
    // Deep-strip: cursors legitimately contain explicit `undefined` fields
    // (recordSyncSuccess clears backoffUntilUtc/lastError/phase) which
    // Firestore rejects — this was the live syncState write failure.
    await fs.setDoc(
      fs.doc(fb.db, 'users', uid, SYNC_STATE_COLLECTION, SYNC_STATE_DOC_ID),
      stripUndefinedDeep(doc) as SyncStateDoc
    );
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.WRITE, `${uid}/${SYNC_STATE_COLLECTION}/${SYNC_STATE_DOC_ID}`, false);
  }
}

/** Batch-write docs to a subcollection, chunked under the Firestore batch limit. */
export async function writeDocsBatch<T extends { id: string }>(
  uid: string,
  colPath: string,
  docs: T[]
): Promise<number> {
  if (docs.length === 0) return 0;
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return 0;
  let written = 0;
  for (let i = 0; i < docs.length; i += WRITE_BATCH_SIZE) {
    const chunk = docs.slice(i, i + WRITE_BATCH_SIZE);
    const batch = fs.writeBatch(fb.db);
    for (const d of chunk) {
      const cleaned = stripUndefined(d as unknown as Record<string, unknown>);
      batch.set(fs.doc(fb.db, 'users', uid, colPath, d.id), {
        ...cleaned,
        ownerId: uid,
        schemaVersion: SCHEMA_VERSION,
      });
    }
    try {
      await batch.commit();
      written += chunk.length;
    } catch (err) {
      fb.handleFirestoreError(err, fb.OperationType.WRITE, `users/${uid}/${colPath}`, true);
      break;
    }
  }
  return written;
}

/** Soft-delete docs that disappeared upstream (kept for coverage/audit). */
export async function markDocsRemoved(
  uid: string,
  colPath: string,
  ids: string[],
  removedAtIso: string
): Promise<void> {
  if (ids.length === 0) return;
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return;
  for (let i = 0; i < ids.length; i += WRITE_BATCH_SIZE) {
    const chunk = ids.slice(i, i + WRITE_BATCH_SIZE);
    const batch = fs.writeBatch(fb.db);
    for (const id of chunk) {
      batch.update(fs.doc(fb.db, 'users', uid, colPath, id), { removedAtUtc: removedAtIso });
    }
    try {
      await batch.commit();
    } catch (err) {
      fb.handleFirestoreError(err, fb.OperationType.WRITE, `users/${uid}/${colPath}`, true);
      break;
    }
  }
}

export async function readRecentMail(uid: string, limit = MAIL_READ_LIMIT): Promise<MailMessageDoc[]> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return [];
  try {
    const q = fs.query(
      fs.collection(fb.db, 'users', uid, MAIL_COLLECTION),
      fs.orderBy('receivedAtUtc', 'desc'),
      fs.limit(limit)
    );
    const snap = await fs.getDocs(q);
    return snap.docs.map((d) => d.data() as MailMessageDoc);
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.LIST, `users/${uid}/${MAIL_COLLECTION}`, true);
    return [];
  }
}

export async function getMailDoc(uid: string, id: string): Promise<MailMessageDoc | null> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return null;
  try {
    const snap = await fs.getDoc(fs.doc(fb.db, 'users', uid, MAIL_COLLECTION, id));
    return snap.exists() ? (snap.data() as MailMessageDoc) : null;
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.GET, `users/${uid}/${MAIL_COLLECTION}/${id}`, true);
    return null;
  }
}

export async function readRecentClassroomPosts(
  uid: string,
  limit = CLASSROOM_POSTS_READ_LIMIT
): Promise<ClassroomPostDoc[]> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return [];
  try {
    const q = fs.query(
      fs.collection(fb.db, 'users', uid, CLASSROOM_POSTS_COLLECTION),
      fs.orderBy('updateTime', 'desc'),
      fs.limit(limit)
    );
    const snap = await fs.getDocs(q);
    return snap.docs.map((d) => d.data() as ClassroomPostDoc);
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.LIST, `users/${uid}/${CLASSROOM_POSTS_COLLECTION}`, true);
    return [];
  }
}

/** B4: mark a mail doc opened (Mail screen). */
export async function markMailOpened(uid: string, id: string): Promise<void> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return;
  try {
    await fs.updateDoc(fs.doc(fb.db, 'users', uid, MAIL_COLLECTION, id), {
      openedAtUtc: new Date().toISOString(),
    });
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.WRITE, `users/${uid}/${MAIL_COLLECTION}/${id}`, true);
  }
}

/** Read enough mail docs to scan for OTP-looking leftovers (bounded). */
export async function readMailDocsForScan(uid: string, limit = 500): Promise<MailMessageDoc[]> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return [];
  try {
    const q = fs.query(
      fs.collection(fb.db, 'users', uid, MAIL_COLLECTION),
      fs.orderBy('receivedAtUtc', 'desc'),
      fs.limit(limit)
    );
    const snap = await fs.getDocs(q);
    // Doc id === MailMessageDoc.id (written under that key), so deletes use d.id.
    return snap.docs.map((d) => d.data() as MailMessageDoc);
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.LIST, `users/${uid}/${MAIL_COLLECTION}`, true);
    return [];
  }
}

/** Hard-delete specific mail docs (OTP cleanup — user-confirmed only). */
export async function deleteMailDocsByIds(uid: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return 0;
  let deleted = 0;
  for (let i = 0; i < ids.length; i += WRITE_BATCH_SIZE) {
    const chunk = ids.slice(i, i + WRITE_BATCH_SIZE);
    const batch = fs.writeBatch(fb.db);
    for (const id of chunk) {
      batch.delete(fs.doc(fb.db, 'users', uid, MAIL_COLLECTION, id));
    }
    try {
      await batch.commit();
      deleted += chunk.length;
    } catch (err) {
      fb.handleFirestoreError(err, fb.OperationType.DELETE, `users/${uid}/${MAIL_COLLECTION}`, true);
      break;
    }
  }
  return deleted;
}

/** Today's AI call count from the shared quota doc (for the usage meter). */
export async function readAiDailyQuotaToday(uid: string): Promise<{ usedToday: number; dailyCap: number | null }> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return { usedToday: 0, dailyCap: null };
  try {
    const snap = await fs.getDoc(fs.doc(fb.db, 'users', uid, 'settings', 'aiDailyQuota'));
    if (!snap.exists()) return { usedToday: 0, dailyCap: null };
    const data = snap.data() as { dateLocal?: string; count?: number };
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return {
      usedToday: data.dateLocal === today ? (data.count ?? 0) : 0,
      dailyCap: null,
    };
  } catch {
    return { usedToday: 0, dailyCap: null };
  }
}

/** B4 retention: delete docs older than cutoffIso, bounded per call. */
export async function pruneOldDocs(
  uid: string,
  colPath: string,
  dateField: string,
  cutoffIso: string,
  limit = 200
): Promise<number> {
  const { fb, fs } = await loadFirebaseRuntime();
  if (!fb.isFirestoreAvailable) return 0;
  try {
    const q = fs.query(
      fs.collection(fb.db, 'users', uid, colPath),
      fs.where(dateField, '<', cutoffIso),
      fs.limit(limit)
    );
    const snap = await fs.getDocs(q);
    if (snap.empty) return 0;
    const batch = fs.writeBatch(fb.db);
    for (const d of snap.docs) batch.delete(d.ref);
    await batch.commit();
    return snap.size;
  } catch (err) {
    fb.handleFirestoreError(err, fb.OperationType.DELETE, `users/${uid}/${colPath}`, true);
    return 0;
  }
}
