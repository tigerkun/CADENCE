import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AiCache, sha1Like } from '../aiCache';

describe('AiCache', () => {
  it('set/get round trip', () => {
    const c = new AiCache<string>(1000);
    c.set('a', 'apple');
    assert.strictEqual(c.get('a'), 'apple');
    assert.strictEqual(c.get('b'), null);
  });

  it('expires after ttlMs', async () => {
    const c = new AiCache<string>(30);
    c.set('a', 'apple');
    assert.strictEqual(c.get('a'), 'apple');
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(c.get('a'), null);
    assert.strictEqual(c.size(), 0);
  });

  it('has and clear', () => {
    const c = new AiCache<string>(1000);
    c.set('a', 'apple');
    assert.strictEqual(c.has('a'), true);
    c.clear();
    assert.strictEqual(c.has('a'), false);
    assert.strictEqual(c.size(), 0);
  });

  it('sha1Like is stable and distinct', () => {
    assert.strictEqual(sha1Like('hello'), sha1Like('hello'));
    assert.notStrictEqual(sha1Like('hello'), sha1Like('world'));
  });
});
