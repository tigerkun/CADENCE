import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchClassroomPosts } from '../../services/googleWorkspace';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('fetchClassroomPosts — courses.list pagination & coursesSeen', () => {
  it('follows nextPageToken across multiple courses.list pages and reports every course by state', async () => {
    const courseListCalls: string[] = [];
    const fetchedUrls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('/v1/courses?')) {
        courseListCalls.push(url);
        if (!url.includes('pageToken=p2')) {
          return json({
            courses: [
              { id: 'c_active1', name: 'AB2_221_E21', section: 'E21', courseState: 'ACTIVE', updateTime: '2026-01-01T00:00:00Z' },
              { id: 'c_arch', name: 'Old Course', section: 'A', courseState: 'ARCHIVED', updateTime: '2025-01-01T00:00:00Z' },
            ],
            nextPageToken: 'p2',
          });
        }
        return json({
          courses: [
            { id: 'c_active2', name: 'CS101', courseState: 'ACTIVE', updateTime: '2026-01-02T00:00:00Z' },
            { id: 'c_prov', name: 'Provisioned', courseState: 'PROVISIONED', updateTime: '2026-01-03T00:00:00Z' },
          ],
        });
      }
      if (url.includes('/announcements')) return json({ announcements: [] });
      if (url.includes('/courseWork/-/studentSubmissions')) return json({ studentSubmissions: [] });
      if (url.includes('/courseWork')) return json({ courseWork: [] });
      return json({ error: { message: `unmocked ${url}` } }, 500);
    }) as typeof fetch;

    const res = await fetchClassroomPosts('tok', {
      fetchFn: mockFetch,
      nowMs: Date.parse('2026-02-01T00:00:00Z'),
      maxPagesPerEndpoint: 5,
    });

    // Pagination proof: two courses.list calls, second carries pageToken=p2.
    assert.equal(courseListCalls.length, 2);
    assert.ok(courseListCalls[1].includes('pageToken=p2'), 'second page must pass nextPageToken');
    // All five states were requested so nothing is hidden by the API filter.
    for (const st of ['ACTIVE', 'ARCHIVED', 'PROVISIONED', 'DECLINED', 'SUSPENDED']) {
      assert.ok(courseListCalls[0].includes(`courseStates=${st}`), `missing courseStates=${st}`);
    }

    // coursesSeen: every course from both pages, with state.
    assert.equal(res.coursesSeen?.length, 4);
    const byId = new Map(res.coursesSeen!.map((c) => [c.id, c]));
    assert.equal(byId.get('c_active1')?.state, 'ACTIVE');
    assert.equal(byId.get('c_active1')?.section, 'E21');
    assert.equal(byId.get('c_arch')?.state, 'ARCHIVED');
    assert.equal(byId.get('c_active2')?.state, 'ACTIVE');
    assert.equal(byId.get('c_prov')?.state, 'PROVISIONED');

    // Sync target still ACTIVE-only: posts fetched for the 2 ACTIVE courses,
    // never for ARCHIVED/PROVISIONED.
    const postFetches = fetchedUrls.filter(
      (u) => u.includes('/announcements') || u.includes('/courseWork')
    );
    assert.ok(postFetches.every((u) => u.includes('/courses/c_active1/') || u.includes('/courses/c_active2/')));
    assert.equal(res.coursesSynced, 2);
  });
});
