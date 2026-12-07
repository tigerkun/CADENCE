import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyPersonalFirebaseAuth } from '../personalAuth';

function makeSignedTestJwt(
  privateKey: crypto.KeyObject,
  projectId: string,
  claims: Record<string, unknown>
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      iat: nowSec - 60,
      exp: nowSec + 3600,
      ...claims,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('verifyPersonalFirebaseAuth — comma-separated ALLOWED_USER_EMAIL & UID allowlist', () => {
  const projectId = 'cadence-allowlist-test';
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const certsOverride = { k1: publicPem };
  const nowMs = Date.now();

  const personalJwt = makeSignedTestJwt(privateKey, projectId, {
    sub: 'uid_personal',
    email: 'tejasgaur94@gmail.com',
    email_verified: true,
  });
  const collegeJwt = makeSignedTestJwt(privateKey, projectId, {
    sub: 'uid_college',
    email: 'Tejas.24BCE11143@vitbhopal.ac.in',
    email_verified: true,
  });
  const unverifiedJwt = makeSignedTestJwt(privateKey, projectId, {
    sub: 'uid_personal',
    email: 'tejasgaur94@gmail.com',
    email_verified: false,
  });
  const strangerJwt = makeSignedTestJwt(privateKey, projectId, {
    sub: 'uid_stranger',
    email: 'stranger@example.com',
    email_verified: true,
  });

  it('accepts a single email', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${personalJwt}`,
      { firebaseProjectId: projectId, allowedEmail: 'tejasgaur94@gmail.com' },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, true);
  });

  it('accepts a comma-separated list with spaces and mixed case', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${personalJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: '  TejasGaur94@GMAIL.com , , tejas.24bce11143@vitbhopal.ac.in  ',
      },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, true);
  });

  it('accepts the second email in a comma-separated list', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${collegeJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: 'tejasgaur94@gmail.com, tejas.24bce11143@vitbhopal.ac.in',
      },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.uid, 'uid_college');
  });

  it('rejects an email not in the list with 403', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${strangerJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: 'tejasgaur94@gmail.com, tejas.24bce11143@vitbhopal.ac.in',
      },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 403);
  });

  it('rejects an unverified email even if listed', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${unverifiedJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: 'tejasgaur94@gmail.com, tejas.24bce11143@vitbhopal.ac.in',
      },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 403);
  });

  it('fails closed on empty or whitespace-only email list', async () => {
    for (const empty of ['', '   ', ' , , ']) {
      const res = await verifyPersonalFirebaseAuth(
        `Bearer ${personalJwt}`,
        { firebaseProjectId: projectId, allowedEmail: empty },
        { certsOverride, nowMs }
      );
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.status, 403);
    }
  });

  it('when ALLOWED_USER_UID is set, accepts only that UID and ignores the email list', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${strangerJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: 'tejasgaur94@gmail.com',
        allowedUid: 'uid_stranger',
      },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, true);
  });

  it('when ALLOWED_USER_UID is set, rejects a different UID even if email is in list', async () => {
    const res = await verifyPersonalFirebaseAuth(
      `Bearer ${personalJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: 'tejasgaur94@gmail.com, tejas.24bce11143@vitbhopal.ac.in',
        allowedUid: 'uid_college',
      },
      { certsOverride, nowMs }
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 403);
  });
});
