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

  it('excludes low-signal whitelisted mail; keeps important/ambiguous', () => {
    const docs = [
      doc({ id: 'prof', senderCategory: 'Professor' }),
      doc({ id: 'exam', senderCategory: 'Exam Cell' }),
      doc({ id: 'action-subject', senderCategory: 'College', subject: 'Assignment deadline Friday' }),
      doc({ id: 'prof-sender', senderCategory: 'College', fromEmail: 'dr@x.edu', subject: 'Hi' }),
      doc({ id: 'low-signal', senderCategory: 'College', subject: 'Convocation notice', snippet: 'generic update' }),
      doc({ id: 'low-signal2', senderCategory: 'College', subject: 'Newsletter', snippet: 'weekly digest' }),
    ];
    const courses = [{ id: 'c1', code: 'CS101', name: 'CS', professorEmail: 'dr@x.edu' } as never];
    const sel = selectDocsForAiClassification(docs, { courses });
    assert.deepEqual(
      sel.map((d) => d.id).sort(),
      ['action-subject', 'exam', 'prof', 'prof-sender']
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

  it('stamps low-signal docs without any AI call', async () => {
    const docs = [
      doc({ id: 'hi', senderCategory: 'Professor' }),
      doc({ id: 'low', senderCategory: 'College', subject: 'Convocation notice', snippet: 'generic' }),
    ];
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;
    const written: MailMessageDoc[][] = [];
    const res = await classifyPendingMailDocs({
      ownerId: 'u1',
      docs,
      deps: {
        getAuthHeaders: auth,
        fetchFn,
        writeDocs: async (_uid, d) => {
          written.push(d);
          return d.length;
        },
      },
    });
    assert.equal(calls, 1, 'only the important doc reaches the AI');
    assert.equal(res.skippedLowSignal, 1);
    const low = written.flat().find((d) => d.id === 'low')!;
    assert.equal(low.aiActionable, false);
    assert.equal(low.classificationReason, 'low_signal_rules');
    assert.ok(low.aiClassifiedAtUtc);
  });

  it('caps AI calls at 5 batches per run', async () => {
    const docs = Array.from({ length: 60 }, (_, i) =>
      doc({ id: `m${i}`, senderCategory: 'Professor', receivedAtUtc: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z` })
    );
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;
    const res = await classifyPendingMailDocs({
      ownerId: 'u1',
      docs,
      deps: {
        getAuthHeaders: auth,
        fetchFn,
        writeDocs: async (_uid, d) => d.length,
      },
    });
    assert.equal(calls, 5, 'at most 5 AI calls per sync run');
    assert.equal(res.batches, 5);
  });

  it('honours maxBatches override (auto-sync 40% budget)', async () => {
    const docs = Array.from({ length: 60 }, (_, i) =>
      doc({ id: `m${i}`, senderCategory: 'Professor', receivedAtUtc: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z` })
    );
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;
    const res = await classifyPendingMailDocs({
      ownerId: 'u1',
      docs,
      maxBatches: 2,
      deps: {
        getAuthHeaders: auth,
        fetchFn,
        writeDocs: async (_uid, d) => d.length,
      },
    });
    assert.equal(calls, 2, 'auto budget limits AI calls below the 5-batch ceiling');
    assert.equal(res.batches, 2);
  });

  it('maxBatches 0 makes no AI calls', async () => {
    const docs = [doc({ id: 'a' })];
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;
    const res = await classifyPendingMailDocs({
      ownerId: 'u1',
      docs,
      maxBatches: 0,
      deps: {
        getAuthHeaders: auth,
        fetchFn,
        writeDocs: async (_uid, d) => d.length,
      },
    });
    assert.equal(calls, 0);
    assert.equal(res.batches, 0);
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
