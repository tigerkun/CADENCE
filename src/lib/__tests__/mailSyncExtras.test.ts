import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  aggregateMailSkipReasons,
  isOtpOrSecurityCodeMail,
  looksLikeOtpDoc,
  mergeUsageEstimate,
} from '../mailSyncExtras';
import type { MailMessageDoc } from '../../types/cadence';

describe('isOtpOrSecurityCodeMail', () => {
  it('flags real OTP / security-code mails', () => {
    assert.equal(
      isOtpOrSecurityCodeMail({
        from: 'alerts@bank.example',
        subject: 'Your OTP is 483920',
        snippet: 'Use this one-time password to authorize the transaction.',
      }),
      true
    );
    assert.equal(
      isOtpOrSecurityCodeMail({
        subject: 'Verification code',
        snippet: 'Your sign-in code is 112233. It expires in 10 minutes.',
      }),
      true
    );
    assert.equal(
      isOtpOrSecurityCodeMail({
        subject: 'Security alert',
        snippet: 'A login was attempted. OTP: 9911',
      }),
      true
    );
  });

  it('keeps normal mail that merely mentions OTP without a code', () => {
    assert.equal(
      isOtpOrSecurityCodeMail({
        from: 'Prof Rao <rao@vitbhopal.ac.in>',
        subject: 'Lab manual',
        snippet: 'Remember to never share your OTP or passwords with anyone.',
      }),
      false
    );
  });

  it('keeps OTP-phrase mail that has no standalone digit code', () => {
    assert.equal(
      isOtpOrSecurityCodeMail({
        subject: 'About one-time passwords',
        snippet: 'This notice explains how OTPs work on our portal.',
      }),
      false
    );
  });

  it('keeps digit codes without an OTP/security phrase', () => {
    assert.equal(
      isOtpOrSecurityCodeMail({
        from: 'Exam Cell <exam@vitbhopal.ac.in>',
        subject: 'Roll number 2024 registration',
        snippet: 'Your enrolment number is 4021 for the semester.',
      }),
      false
    );
  });
});

describe('looksLikeOtpDoc', () => {
  const base: MailMessageDoc = {
    ownerId: 'u1',
    id: 'x',
    from: 'a@b.c',
    subject: 's',
    snippet: '',
    receivedAtUtc: '2026-01-01T00:00:00Z',
    labelIds: [],
    whitelisted: true,
    senderCategory: 'College',
    classification: 'rule',
    firstSeenAtUtc: '2026-01-01T00:00:00Z',
    updatedAtUtc: '2026-01-01T00:00:00Z',
    schemaVersion: 1,
  };

  it('detects stored OTP docs and spares professor mail', () => {
    assert.equal(looksLikeOtpDoc({ ...base, subject: 'OTP', snippet: 'code 556677' }), true);
    assert.equal(
      looksLikeOtpDoc({ ...base, subject: 'Guest lecture', snippet: 'bring your OTP slip for entry 12' }),
      false
    );
  });
});

describe('aggregateMailSkipReasons', () => {
  it('counts bulk vs non-whitelist skips', () => {
    const mk = (over: Partial<MailMessageDoc>): MailMessageDoc => ({
      ownerId: 'u1', id: Math.random().toString(), from: 'a', subject: 's', snippet: '',
      receivedAtUtc: '2026-01-01T00:00:00Z', labelIds: [], whitelisted: false,
      senderCategory: 'College', classification: 'skipped',
      firstSeenAtUtc: '2026-01-01T00:00:00Z', updatedAtUtc: '2026-01-01T00:00:00Z', schemaVersion: 1,
      ...over,
    });
    const counts = aggregateMailSkipReasons([
      mk({ bulkSkippedReason: 'list_unsubscribe' }),
      mk({ bulkSkippedReason: 'bulk_sender' }),
      mk({ whitelisted: false }),
      mk({ whitelisted: true, bulkSkippedReason: undefined }),
    ]);
    assert.deepEqual(counts, { otp: 0, bulk: 2, nonWhitelist: 1 });
  });
});

describe('mergeUsageEstimate', () => {
  it('accumulates within a day and resets on date rollover', () => {
    const a = mergeUsageEstimate(undefined, { reads: 10, writes: 5 }, '2026-02-01');
    assert.deepEqual(a, { date: '2026-02-01', reads: 10, writes: 5 });
    const b = mergeUsageEstimate(a, { reads: 3, writes: 2 }, '2026-02-01');
    assert.deepEqual(b, { date: '2026-02-01', reads: 13, writes: 7 });
    const c = mergeUsageEstimate(b, { reads: 1, writes: 1 }, '2026-02-02');
    assert.deepEqual(c, { date: '2026-02-02', reads: 1, writes: 1 });
  });
});
