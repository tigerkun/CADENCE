import type { MailMessageDoc, SyncUsageDaily } from '../types/cadence';

/**
 * Phase B4a helpers — OTP/security-code mail exclusion and Firestore usage
 * estimation. Pure functions, unit-testable.
 */

const OTP_PHRASE_RE =
  /\b(otp|one[- ]?time (?:password|passcode|code)|verification code|security code|sign[- ]?in code|login code|login otp|transaction otp|payment otp)\b/i;
/** A standalone 4–8 digit run — the actual code payload. */
const DIGIT_CODE_RE = /(?<![\d])\d{4,8}(?![\d])/;

/**
 * True when a message looks like a verification/security/OTP mail that must
 * never be stored. Requires BOTH an OTP-ish phrase AND a standalone digit
 * code, so a professor's normal mail that merely mentions "OTP" (no code)
 * is kept. Bank/UPI alerts carrying an OTP are excluded too — the alert
 * itself is the sensitive part.
 */
export function isOtpOrSecurityCodeMail(input: {
  from?: string;
  fromEmail?: string;
  subject?: string;
  snippet?: string;
}): boolean {
  const haystack = `${input.subject ?? ''}\n${input.snippet ?? ''}`;
  if (!OTP_PHRASE_RE.test(haystack)) return false;
  return DIGIT_CODE_RE.test(haystack);
}

/** Same check against a stored doc (used by the one-time OTP cleanup). */
export function looksLikeOtpDoc(d: MailMessageDoc): boolean {
  return isOtpOrSecurityCodeMail({
    from: d.from,
    fromEmail: d.fromEmail,
    subject: d.subject,
    snippet: d.snippet,
  });
}

export interface SkipReasonCounts {
  otp: number;
  bulk: number;
  nonWhitelist: number;
}

/** Aggregate per-doc skip reasons for the Coverage Report. */
export function aggregateMailSkipReasons(
  docs: MailMessageDoc[]
): SkipReasonCounts {
  const out: SkipReasonCounts = { otp: 0, bulk: 0, nonWhitelist: 0 };
  for (const d of docs) {
    if (d.bulkSkippedReason && d.bulkSkippedReason !== 'non_whitelisted') {
      out.bulk += 1;
    } else if (!d.whitelisted) {
      out.nonWhitelist += 1;
    }
  }
  return out;
}

/** Spark-plan daily Firestore limits (verified: ~50k reads / 20k writes). */
export const FIRESTORE_SPARK_READS_PER_DAY = 50_000;
export const FIRESTORE_SPARK_WRITES_PER_DAY = 20_000;
/** Warn when estimated usage crosses this fraction of the daily cap. */
export const USAGE_WARN_RATIO = 0.8;

/**
 * Merge an estimated usage delta into the daily accumulator, resetting when
 * the local date rolls over. Reads/writes are estimates — actual Firestore
 * billing counts index entries and query overhead too.
 */
export function mergeUsageEstimate(
  prev: SyncUsageDaily | undefined,
  delta: { reads?: number; writes?: number },
  date: string
): SyncUsageDaily {
  const base =
    prev && prev.date === date ? prev : { date, reads: 0, writes: 0 };
  return {
    date,
    reads: base.reads + Math.max(0, delta.reads ?? 0),
    writes: base.writes + Math.max(0, delta.writes ?? 0),
  };
}
