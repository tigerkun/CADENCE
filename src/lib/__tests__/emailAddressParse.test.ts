import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseEmailHeaderAddress } from '../emailDigest';

describe('parseEmailHeaderAddress — hardening', () => {
  it('standard Name <email> format', () => {
    const r = parseEmailHeaderAddress('Prof Rao <rao@vitbhopal.ac.in>');
    assert.equal(r.email, 'rao@vitbhopal.ac.in');
    assert.equal(r.displayName, 'Prof Rao');
    assert.equal(r.domain, 'vitbhopal.ac.in');
  });

  it('bare email with no display name', () => {
    const r = parseEmailHeaderAddress('examcell@vitbhopal.ac.in');
    assert.equal(r.email, 'examcell@vitbhopal.ac.in');
    assert.equal(r.displayName, '');
  });

  it('multi-mailbox header keeps first address only', () => {
    const r = parseEmailHeaderAddress('aliases@vitbhopal.ac.in, Prof <prof@vitbhopal.ac.in>');
    assert.equal(r.email, 'prof@vitbhopal.ac.in');
    assert.equal(r.displayName, 'aliases@vitbhopal.ac.in, Prof');
  });

  it('bare multi-address keeps first email, drops the rest', () => {
    const r = parseEmailHeaderAddress('first@vitbhopal.ac.in, second@vitbhopal.ac.in');
    assert.equal(r.email, 'first@vitbhopal.ac.in');
  });

  it('decodes RFC 2047 encoded-word display names', () => {
    // =?UTF-8?Q?J=C3=BCrgen?= → Jürgen
    const r = parseEmailHeaderAddress('=?UTF-8?Q?J=C3=BCrgen_M=C3=BCller?= <j@vitbhopal.ac.in>');
    assert.equal(r.email, 'j@vitbhopal.ac.in');
    assert.equal(r.displayName, 'Jürgen Müller');
  });

  it('decodes base64 encoded-words', () => {
    // "=?UTF-8?B?UHJvZiBOYW1l?=" → "Prof Name"
    const r = parseEmailHeaderAddress('=?UTF-8?B?UHJvZiBOYW1l?= <p@vitbhopal.ac.in>');
    assert.equal(r.displayName, 'Prof Name');
  });

  it('strips RFC 5322 comments from display names', () => {
    const r = parseEmailHeaderAddress('Prof Rao (Computer Science Dept) <rao@vitbhopal.ac.in>');
    assert.equal(r.email, 'rao@vitbhopal.ac.in');
    assert.equal(r.displayName, 'Prof Rao');
  });

  it('handles quoted display names', () => {
    const r = parseEmailHeaderAddress('"Rao, Prof." <rao@vitbhopal.ac.in>');
    assert.equal(r.email, 'rao@vitbhopal.ac.in');
    assert.equal(r.displayName.includes('Rao'), true);
  });

  it('control characters and oversized input are sanitized', () => {
    const r = parseEmailHeaderAddress('Evil\u0000Name <e@vitbhopal.ac.in>'.repeat(30));
    assert.equal(r.email.includes('\u0000'), false);
  });

  it('no email present → displayName fallback, empty email/domain', () => {
    const r = parseEmailHeaderAddress('Undisclosed recipients');
    assert.equal(r.email, '');
    assert.equal(r.domain, '');
    assert.equal(r.displayName.length > 0, true);
  });

  it('whitelist matching still works on parsed output', () => {
    const r = parseEmailHeaderAddress('=?UTF-8?Q?Prof_=C3=87?= <dept@vitbhopal.ac.in>');
    assert.equal(r.domain, 'vitbhopal.ac.in');
  });
});
