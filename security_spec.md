# Cadence Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. All student data lives strictly under `/users/{userId}/...` and is readable/writable ONLY when `request.auth != null`, `request.auth.token.email_verified == true`, and `request.auth.uid == userId`.
2. Every document written under `/users/{userId}/...` MUST carry `ownerId == request.auth.uid` and `schemaVersion == 1`, and `ownerId` is immutable on update.
3. No client may EVER read or write `/tokenHashes/{tokenHash}` (server-only SHA-256 capture token lookup, B2).
4. No plaintext tokens or secrets may ever be written to `/users/{userId}/settings/profile`.
5. Every string field is strictly length-bounded and every document ID matches `^[a-zA-Z0-9_\-]+$` (length <= 128).
6. List queries on every user subcollection explicitly enforce `resource.data.ownerId == request.auth.uid` in rules.

## 2. Dirty Dozen Attack Payloads (All Must Return PERMISSION_DENIED)
1. Unauthenticated read of `/users/alice/tasks/t1`.
2. Authenticated user `bob` reading `/users/alice/courses/cs301` (cross-tenant PII leak).
3. Authenticated user `alice` with `email_verified: false` creating `/users/alice/tasks/t1`.
4. Authenticated user `alice` creating a task with spoofed `ownerId: "bob"`.
5. Authenticated user `alice` reading or writing `/tokenHashes/deadbeef`.
6. Authenticated user `alice` writing a ghost shadow field (`isAdmin: true`) to `/users/alice/settings/profile`.
7. Authenticated user `alice` writing a 10KB string into `title` on `/users/alice/tasks/t1`.
8. Authenticated user `alice` mutating `ownerId` on update of `/users/alice/courses/cs301`.
9. Authenticated user `alice` creating an invalid document ID `../../etc/passwd` on `/users/alice/exams/{id}`.
10. Authenticated user `alice` writing an invalid attendance status (`status: "forged"`) to `/users/alice/attendanceLogs/c1_b1_2026-11-29`.
11. Authenticated user `alice` writing a negative or NaN payment amount (`amount: -500`) to `/users/alice/payments/p1`.
12. Authenticated user `alice` writing a plaintext `healthWebhookToken` key to `/users/alice/settings/profile`.
