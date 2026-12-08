import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  classifyPendingMailDocs,
  selectDocsForAiClassification,
} from '../../services/mailClassifier';
import type { MailMessageDoc } from '../../types/cadence';

function doc(over: Partial<MailMessageDoc>): MailMessageDoc {
  return {
    ownerId: 'u1',
    id: 'm1',
    from: 'Prof <p@vitbhopal.ac.in>',
    subject: 'Hi',
    snippet: 'snip',
    receivedAtUtc: '2026-01-15T10:00:00Z',
    labelIds: [],
    whitelisted: true,
    senderCategory: 'Professor',
    classification: 'rule',
    firstSeenAtUtc: '2026-01-15T10:00:00Z',
    updatedAtUtc: '2026-01-15T10:00:00Z',
    schemaVersion: 1,
    ...over,
  };
}

describe('selectDocsForAiClassification', () => {
  it('picks whitelisted rule-classified docs newest-first, capped', () => {
    const docs = [
      doc({ id: 'old', receivedAtUtc: '2026-01-01T00:00:00Z' }),
      doc({ id: 'new', receivedAtUtc: '2026-01-20T00:00:00Z' }),
      doc({ id: 'skipped', whitelisted: false, classification: 'skipped' }),
      doc({ id: 'removed', removedAtUtc: '2026-01-21T00:00:00Z' }),
      doc({ id: 'done', aiClassifiedAtUtc: '2026-01-22T00:00:00Z' }),
      doc({ id: 'ai', classification: 'ai' }),
    ];
    const sel = selectDocsForAiClassification(docs);
    assert.deepEqual(sel.map((d) => d.id), ['new', 'old']);
    assert.deepEqual(
      selectDocsForAiClassification(docs, 1).map((d) => d.id),
      ['new']
    );
  });
});

describe('classifyPendingMailDocs', () => {
  const auth = async () => ({ Authorization: 'Bearer x' });

  it('posts batches and stamps ai verdicts onto docs', async () => {
    const docs = [doc({ id: 'a' }), doc({ id: 'b' })];
    const written: MailMessageDoc[][] = [];
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.emails.length, 2);
      return new Response(
        JSON.stringify({
          items: [
            { messageId: 'a', actionable: true, category: 'assignment', title: 'HW', summary: '', confidence: 'high' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const res = await classifyPendingMailDocs({
      ownerId: 'u1',
      timeZone: 'Asia/Kolkata',
      courses: [],
      docs,
      deps: {
        getAuthHeaders: auth,
        fetchFn,
        nowIso: '2026-02-01T00:00:00Z',
        writeDocs: async (_uid, d) => {
          written.push(d);
          return d.length;
        },
      },
    });

    assert.equal(res.classified, 2);
    assert.equal(res.actionable, 1);
    assert.equal(res.batches, 1);
    assert.equal(written.length, 1);
    const a = written[0].find((d) => d.id === 'a')!;
    const b = written[0].find((d) => d.id === 'b')!;
    assert.equal(a.classification, 'ai');
    assert.equal(a.aiActionable, true);
    assert.equal(a.aiCategory, 'assignment');
    assert.equal(a.aiClassifiedAtUtc, '2026-02-01T00:00:00Z');
    // No verdict returned → stamped non-actionable general so it doesn't loop.
    assert.equal(b.aiActionable, false);
    assert.equal(b.aiCategory, 'general');
  });

  it('failed batch leaves docs pending (no writes)', async () => {
    const docs = [doc({ id: 'a' })];
    let writes = 0;
    const fetchFn = (async () => new Response('err', { status: 500 })) as typeof fetch;
    const res = await classifyPendingMailDocs({
      ownerId: 'u1',
      docs,
      deps: {
        getAuthHeaders: auth,
        fetchFn,
        writeDocs: async () => {
          writes += 1;
          return 0;
        },
      },
    });
    assert.equal(res.classified, 0);
    assert.equal(writes, 0);
  });
});
