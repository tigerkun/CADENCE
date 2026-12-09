import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import * as firestoreApi from 'firebase/firestore';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

/**
 * N1 Personal-Use Firestore Rules Smoke Test + Persistent AI Daily Counter Emulator Test.
 * Covers all 4 required cases explicitly:
 *   1. Owner read/write/list/update/delete allowed under /users/{ownerUid}/**
 *   2. Different authenticated account denied (on owner path and its own path)
 *   3. Unauthenticated caller denied
 *   4. Unknown root paths denied even for the owner
 * Plus:
 *   5. Atomic Firestore daily AI counter doc (users/{ownerUid}/settings/aiDailyQuota)
 *      persists across simulated server restarts and resets by local IST date.
 */
let testEnv: RulesTestEnvironment;

const OWNER_UID = 'tejas_owner_uid';
const OWNER_EMAIL = 'tejasgaur94@gmail.com';
const COLLEGE_UID = 'tejas_college_uid';
const COLLEGE_EMAIL = 'tejas.24bce11143@vitbhopal.ac.in';
const OTHER_UID = 'other_student_uid';
const OTHER_EMAIL = 'other@example.com';

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'cadence-rules-test',
    firestore: {
      rules: fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8'),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
});

describe('N1 Firestore Rules Smoke Test (Personal-Use Mode)', () => {
  it('1. allows personal owner read, write, list, update, and delete under /users/{ownerUid}/**', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();

    const taskRef = doc(ownerDb, `users/${OWNER_UID}/tasks/task_1`);
    await assertSucceeds(
      setDoc(taskRef, { id: 'task_1', title: 'Finish OS lab', completed: false, schemaVersion: 1 })
    );
    const snap = await assertSucceeds(getDoc(taskRef));
    assert.equal(snap.data()?.title, 'Finish OS lab');

    await assertSucceeds(updateDoc(taskRef, { completed: true }));
    const listSnap = await assertSucceeds(getDocs(collection(ownerDb, `users/${OWNER_UID}/tasks`)));
    assert.equal(listSnap.size, 1);

    // Nested settings docs (including persistent aiDailyQuota) work under the single N1 owner rule
    const profileRef = doc(ownerDb, `users/${OWNER_UID}/settings/profile`);
    await assertSucceeds(setDoc(profileRef, { theme: 'dark', schemaVersion: 1 }));
    await assertSucceeds(getDoc(profileRef));

    const quotaRef = doc(ownerDb, `users/${OWNER_UID}/settings/aiDailyQuota`);
    await assertSucceeds(setDoc(quotaRef, { dateLocal: '2026-11-30', count: 1, schemaVersion: 1 }));
    await assertSucceeds(getDoc(quotaRef));

    await assertSucceeds(deleteDoc(taskRef));
  });

  it('2. denies a different authenticated account on owner path and on its own path', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${OWNER_UID}/tasks/task_1`), {
        id: 'task_1',
        title: 'Private task',
        schemaVersion: 1,
      });
    });

    const otherDb = testEnv
      .authenticatedContext(OTHER_UID, { email: OTHER_EMAIL, email_verified: true })
      .firestore();
    const unverifiedOwnerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: false })
      .firestore();

    // Denied reading/listing/writing/deleting owner's data
    await assertFails(getDoc(doc(otherDb, `users/${OWNER_UID}/tasks/task_1`)));
    await assertFails(getDocs(collection(otherDb, `users/${OWNER_UID}/tasks`)));
    await assertFails(setDoc(doc(otherDb, `users/${OWNER_UID}/tasks/hack`), { title: 'x' }));
    await assertFails(updateDoc(doc(otherDb, `users/${OWNER_UID}/tasks/task_1`), { title: 'hijack' }));
    await assertFails(deleteDoc(doc(otherDb, `users/${OWNER_UID}/tasks/task_1`)));

    // Denied even on its own /users/{otherUid} path (strict single-owner allowlist)
    await assertFails(setDoc(doc(otherDb, `users/${OTHER_UID}/tasks/own`), { title: 'denied' }));
    await assertFails(getDocs(collection(otherDb, `users/${OTHER_UID}/tasks`)));

    // Unverified email claim is also denied
    await assertFails(getDoc(doc(unverifiedOwnerDb, `users/${OWNER_UID}/tasks/task_1`)));

    // College allowlisted email can read/write/list its own /users/{collegeUid}/** path, but NOT personal owner's path
    const collegeDb = testEnv
      .authenticatedContext(COLLEGE_UID, { email: COLLEGE_EMAIL, email_verified: true })
      .firestore();
    await assertSucceeds(setDoc(doc(collegeDb, `users/${COLLEGE_UID}/tasks/c1`), { title: 'College task' }));
    const collegeList = await assertSucceeds(getDocs(collection(collegeDb, `users/${COLLEGE_UID}/tasks`)));
    assert.equal(collegeList.size, 1);
    await assertFails(getDoc(doc(collegeDb, `users/${OWNER_UID}/tasks/task_1`)));

    // Unverified college email is also denied
    const unverifiedCollegeDb = testEnv
      .authenticatedContext(COLLEGE_UID, { email: COLLEGE_EMAIL, email_verified: false })
      .firestore();
    await assertFails(setDoc(doc(unverifiedCollegeDb, `users/${COLLEGE_UID}/tasks/c2`), { title: 'Denied' }));
  });

  it('3. denies unauthenticated callers on all user paths', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${OWNER_UID}/tasks/task_1`), {
        id: 'task_1',
        title: 'Private task',
        schemaVersion: 1,
      });
    });

    const anonDb = testEnv.unauthenticatedContext().firestore();

    await assertFails(getDoc(doc(anonDb, `users/${OWNER_UID}/tasks/task_1`)));
    await assertFails(getDocs(collection(anonDb, `users/${OWNER_UID}/tasks`)));
    await assertFails(setDoc(doc(anonDb, `users/${OWNER_UID}/tasks/anon_write`), { title: 'nope' }));
    await assertFails(deleteDoc(doc(anonDb, `users/${OWNER_UID}/tasks/task_1`)));
  });

  it('4. denies unknown root paths even for the personal owner', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();

    await assertFails(getDoc(doc(ownerDb, 'tokenHashes/any')));
    await assertFails(setDoc(doc(ownerDb, 'tokenHashes/any'), { hash: 'abc' }));
    await assertFails(setDoc(doc(ownerDb, 'public/anything'), { ok: true }));
    await assertFails(getDoc(doc(ownerDb, 'test/connection')));
    await assertFails(getDocs(collection(ownerDb, 'globalSettings')));
  });

  it('5. atomically increments and resets users/{ownerUid}/settings/aiDailyQuota across restarts in Firestore', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();
    const quotaRef = doc(ownerDb, `users/${OWNER_UID}/settings/aiDailyQuota`);

    const consumeInTransaction = async (dateLocal: string, dailyCap: number) =>
      runTransaction(ownerDb, async (tx) => {
        const snap = await tx.get(quotaRef);
        const data = snap.exists() ? (snap.data() as { dateLocal?: string; count?: number }) : null;
        const current = data && data.dateLocal === dateLocal ? Number(data.count ?? 0) : 0;
        if (current >= dailyCap) {
          return { allowed: false, usedToday: current, dateLocal };
        }
        const next = current + 1;
        tx.set(quotaRef, {
          ownerId: OWNER_UID,
          dateLocal,
          count: next,
          updatedAtUtc: new Date().toISOString(),
          schemaVersion: 1,
        });
        return { allowed: true, usedToday: next, dateLocal };
      });

    // Two increments on day 1 persist in Firestore
    const c1 = await assertSucceeds(consumeInTransaction('2026-11-30', 2));
    assert.deepEqual(c1, { allowed: true, usedToday: 1, dateLocal: '2026-11-30' });

    // Simulated server restart: fresh Firestore context reads the exact persisted doc
    const ownerDbAfterRestart = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();
    const persistedSnap = await assertSucceeds(
      getDoc(doc(ownerDbAfterRestart, `users/${OWNER_UID}/settings/aiDailyQuota`))
    );
    assert.equal(persistedSnap.data()?.count, 1);
    assert.equal(persistedSnap.data()?.dateLocal, '2026-11-30');

    const c2 = await assertSucceeds(consumeInTransaction('2026-11-30', 2));
    assert.deepEqual(c2, { allowed: true, usedToday: 2, dateLocal: '2026-11-30' });

    // Cap reached on day 1 -> denied without incrementing
    const c3 = await assertSucceeds(consumeInTransaction('2026-11-30', 2));
    assert.deepEqual(c3, { allowed: false, usedToday: 2, dateLocal: '2026-11-30' });

    // Local date rolls over -> resets atomically to 1
    const c4 = await assertSucceeds(consumeInTransaction('2026-12-01', 2));
    assert.deepEqual(c4, { allowed: true, usedToday: 1, dateLocal: '2026-12-01' });
  });

  it('6. enforces shared Firestore aiDailyQuota cap across simulated server restart for Shortcut-only calls', async () => {
    const { createPersistentDailyAiQuota } = await import('./src/lib/firestoreAiQuota');
    const dayMs = Date.parse('2026-11-30T10:00:00.000Z'); // 15:30 IST

    // Server instance 1 handles 1 Shortcut-only call (no Firebase ID token -> uses emulator server bearer token)
    const server1 = createPersistentDailyAiQuota({
      projectId: 'cadence-rules-test',
      dailyCap: 2,
      timeZone: 'Asia/Kolkata',
      defaultOwnerUid: OWNER_UID,
    });
    const r1 = await server1.consume({ authVia: 'shortcut' }, dayMs);
    assert.equal(r1.allowed, true);
    assert.equal(r1.usedToday, 1);
    assert.equal(r1.source, 'firestore');

    // Simulated container restart (brand-new instance, zero memory/disk state)
    const server2 = createPersistentDailyAiQuota({
      projectId: 'cadence-rules-test',
      dailyCap: 2,
      timeZone: 'Asia/Kolkata',
      defaultOwnerUid: OWNER_UID,
    });
    const r2 = await server2.consume({ authVia: 'shortcut' }, dayMs);
    assert.equal(r2.allowed, true);
    assert.equal(r2.usedToday, 2);
    assert.equal(r2.source, 'firestore');

    // 3rd Shortcut call after restart is blocked by Firestore cap
    const r3 = await server2.consume({ authVia: 'shortcut' }, dayMs);
    assert.equal(r3.allowed, false);
    assert.equal(r3.usedToday, 2);
    assert.equal(r3.source, 'firestore');
  });

  it('7. explicitly denies all client read/write/list/delete access to /serverOnly/** (owner, other, anon)', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `serverOnly/${OWNER_UID}/docs/googleTokens`), {
        ivB64: 'fakeiv',
        ctB64: 'fakect',
        tagB64: 'faketag',
      });
      await setDoc(doc(ctx.firestore(), `serverOnly/${OWNER_UID}/docs/alertState`), {
        googleGrantStatus: 'connected',
      });
      await setDoc(doc(ctx.firestore(), `serverOnly/${OWNER_UID}/docs/reminderPlan`), {
        entries: [],
      });
    });

    const ownerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();
    const otherDb = testEnv
      .authenticatedContext(OTHER_UID, { email: OTHER_EMAIL, email_verified: true })
      .firestore();
    const anonDb = testEnv.unauthenticatedContext().firestore();

    for (const db of [ownerDb, otherDb, anonDb]) {
      await assertFails(getDoc(doc(db, `serverOnly/${OWNER_UID}/docs/googleTokens`)));
      await assertFails(setDoc(doc(db, `serverOnly/${OWNER_UID}/docs/googleTokens`), { ctB64: 'hijack' }));
      await assertFails(updateDoc(doc(db, `serverOnly/${OWNER_UID}/docs/alertState`), { googleGrantStatus: 'hacked' }));
      await assertFails(deleteDoc(doc(db, `serverOnly/${OWNER_UID}/docs/reminderPlan`)));
      await assertFails(getDocs(collection(db, `serverOnly/${OWNER_UID}/docs`)));
      await assertFails(setDoc(doc(db, `serverOnly/${OWNER_UID}`), { direct: true }));
    }
  });
});



describe('Phase B bounded sync collections (mail / classroomPosts / syncState)', () => {
  const PHASE_B_COLS = ['mail', 'classroomPosts', 'syncState'] as const;

  it('owner can read/write/list the bounded sync collections', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();

    const mailRef = doc(ownerDb, `users/${OWNER_UID}/mail/msg_1`);
    await assertSucceeds(
      setDoc(mailRef, {
        ownerId: OWNER_UID,
        id: 'msg_1',
        from: 'Prof <p@vitbhopal.ac.in>',
        subject: 'HW',
        whitelisted: true,
        schemaVersion: 1,
      })
    );
    await assertSucceeds(getDoc(mailRef));
    await assertSucceeds(getDocs(collection(ownerDb, `users/${OWNER_UID}/mail`)));

    const postRef = doc(ownerDb, `users/${OWNER_UID}/classroomPosts/c1:ann:a1`);
    await assertSucceeds(
      setDoc(postRef, {
        ownerId: OWNER_UID,
        id: 'c1:ann:a1',
        courseId: 'c1',
        kind: 'announcement',
        text: 'Class cancelled',
        updateTime: '2026-02-01T00:00:00Z',
        schemaVersion: 1,
      })
    );
    await assertSucceeds(getDoc(postRef));

    const stateRef = doc(ownerDb, `users/${OWNER_UID}/syncState/latest`);
    await assertSucceeds(
      setDoc(stateRef, {
        ownerId: OWNER_UID,
        cursors: { gmail: { historyId: 'h1', failCount: 0 } },
        updatedAtUtc: '2026-02-01T00:00:00Z',
        schemaVersion: 1,
      })
    );
    const stateSnap = await assertSucceeds(getDoc(stateRef));
    assert.equal(stateSnap.data()?.cursors?.gmail?.historyId, 'h1');
  });

  it('other users and anonymous callers are denied on all three collections', async () => {
    const otherDb = testEnv
      .authenticatedContext(OTHER_UID, { email: OTHER_EMAIL, email_verified: true })
      .firestore();
    const anonDb = testEnv.unauthenticatedContext().firestore();

    for (const col of PHASE_B_COLS) {
      const docId = col === 'syncState' ? 'latest' : 'x1';
      for (const db of [otherDb, anonDb]) {
        await assertFails(getDoc(doc(db, `users/${OWNER_UID}/${col}/${docId}`)));
        await assertFails(getDocs(collection(db, `users/${OWNER_UID}/${col}`)));
        await assertFails(setDoc(doc(db, `users/${OWNER_UID}/${col}/${docId}`), { hacked: true }));
        await assertFails(deleteDoc(doc(db, `users/${OWNER_UID}/${col}/${docId}`)));
      }
    }
  });
});

describe('Delete All My Data — production deletion path (emulator)', () => {
  it('deletes mail / classroomPosts / syncState (and every listed collection) for the owner and leaves another user untouched', async () => {
    const { deleteAllUserCollections, DELETE_ALL_COLLECTIONS } = await import(
      './src/services/deleteAllCollections'
    );

    // Fixture: one doc in every deleted collection for BOTH allowlisted users.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      for (const uid of [OWNER_UID, COLLEGE_UID]) {
        for (const col of DELETE_ALL_COLLECTIONS) {
          await setDoc(doc(ctx.firestore(), `users/${uid}/${col}/fixture_1`), {
            ownerId: uid,
            id: 'fixture_1',
            schemaVersion: 1,
          });
        }
      }
    });

    const ownerDb = testEnv
      .authenticatedContext(OWNER_UID, { email: OWNER_EMAIL, email_verified: true })
      .firestore();

    // rules-unit-testing returns the compat-typed Firestore; the modular API
    // functions accept it at runtime — cast for the type checker only.
    const deleted = await deleteAllUserCollections(
      OWNER_UID,
      ownerDb as unknown as Parameters<typeof deleteAllUserCollections>[1],
      firestoreApi
    );
    // Sanity: the three Phase B collections were actually exercised.
    assert.ok(DELETE_ALL_COLLECTIONS.includes('mail'));
    assert.ok(DELETE_ALL_COLLECTIONS.includes('classroomPosts'));
    assert.ok(DELETE_ALL_COLLECTIONS.includes('syncState'));
    assert.equal(deleted.mail, 1);
    assert.equal(deleted.classroomPosts, 1);
    assert.equal(deleted.syncState, 1);
    for (const col of DELETE_ALL_COLLECTIONS) {
      assert.notEqual(deleted[col], -1, `${col} delete errored`);
    }

    // Owner: every listed collection is empty.
    for (const col of ['mail', 'classroomPosts', 'syncState', 'tasks', 'settings'] as const) {
      const snap = await getDocs(collection(ownerDb, `users/${OWNER_UID}/${col}`));
      assert.equal(snap.empty, true, `owner ${col} should be empty`);
    }

    // Other allowlisted user: fixture docs untouched.
    const collegeDb = testEnv
      .authenticatedContext(COLLEGE_UID, { email: COLLEGE_EMAIL, email_verified: true })
      .firestore();
    for (const col of ['mail', 'classroomPosts', 'syncState'] as const) {
      const snap = await getDoc(doc(collegeDb, `users/${COLLEGE_UID}/${col}/fixture_1`));
      assert.equal(snap.exists(), true, `college ${col} must survive`);
    }
  });
});
