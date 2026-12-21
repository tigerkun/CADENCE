import React, { useMemo, useState } from 'react';
import { useListWindow } from '../lib/useListWindow';
import { ChevronDown, GraduationCap, RefreshCw } from 'lucide-react';
import { useCadence } from '../services/store';
import type { ClassroomPostDoc } from '../types/cadence';

/** B4: bounded Classroom feed — announcements + courseWork from classroomPosts. */

function PostCard({ post }: { post: ClassroomPostDoc }) {
  return (
    <li
      data-testid={`classroom-post-${post.id}`}
      className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-4 py-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
            {post.kind === 'courseWork' ? (post.title || 'Course work') : post.courseName}
          </p>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-0.5">
            {post.courseName}
            {post.kind === 'courseWork' && post.dueDate ? ` · due ${new Date(post.dueDate).toLocaleDateString()}` : ''}
            {post.maxPoints ? ` · ${post.maxPoints} pts` : ''}
          </p>
          {post.text && (
            <p className="text-xs text-[#374151] dark:text-[#CBD5E1] mt-1.5 line-clamp-3 whitespace-pre-wrap">
              {post.text}
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span
            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
              post.kind === 'announcement'
                ? 'bg-[#FEF3C7] text-[#92400E] dark:bg-[#451A03] dark:text-[#FDE68A]'
                : 'bg-[#E0F2FE] text-[#075985] dark:bg-[#082F49] dark:text-[#7DD3FC]'
            }`}
          >
            {post.kind === 'announcement' ? 'announcement' : 'course work'}
          </span>
          {post.submissionState && post.submissionState !== 'NEW' && (
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#F3F4F6] text-[#4B5563] dark:bg-[#1F2430] dark:text-[#94A3B8]">
              {post.submissionState.replace(/_/g, ' ').toLowerCase()}
            </span>
          )}
        </div>
      </div>
      <p className="text-[10px] text-[#9CA3AF] dark:text-[#64748B] mt-2">
        updated {new Date(post.updateTime).toLocaleString()}
      </p>
    </li>
  );
}

function CoursePosts({ name, posts }: { name: string; posts: ClassroomPostDoc[] }) {
  const postsWindow = useListWindow(posts, { initial: 6, step: 6 });
  const [open, setOpen] = useState(false);
  const latest = posts[0]?.updateTime;
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-1 py-2 text-left rounded-lg hover:bg-[#F3F4F6] dark:hover:bg-[#1E222E] min-h-[44px]"
      >
        <span className="min-w-0">
          <span className="block text-xs font-semibold uppercase tracking-wide text-[#6B7280] dark:text-[#94A3B8] truncate">
            {name}
          </span>
          <span className="block text-[10px] text-[#9CA3AF] dark:text-[#64748B]">
            {posts.length} post{posts.length === 1 ? '' : 's'}
            {latest ? ` · latest ${new Date(latest).toLocaleDateString()}` : ''}
          </span>
        </span>
        <ChevronDown
          className={`w-4 h-4 shrink-0 text-[#6B7280] dark:text-[#94A3B8] transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
      <>
      <ul className="space-y-2">
        {postsWindow.visible.map((p) => (
          <PostCard key={p.id} post={p} />
        ))}
      </ul>
      {postsWindow.hasMore ? (
        <button
          type="button"
          onClick={() => postsWindow.showMore()}
          className="min-h-[34px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)] w-full"
        >
          Show more
        </button>
      ) : postsWindow.shown > 6 ? (
        <button
          type="button"
          onClick={() => postsWindow.showLess()}
          className="min-h-[34px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)] w-full"
        >
          Show less
        </button>
      ) : null}
      </>
      )}
    </div>
  );
}

export const ClassroomFeedPanel: React.FC = () => {
  const { classroomPostDocs, fullSyncRunning, syncNow, syncStateDoc } = useCadence();

  const grouped = useMemo(() => {
    const byCourse = new Map<string, { name: string; posts: ClassroomPostDoc[] }>();
    for (const p of classroomPostDocs) {
      if (p.removedAtUtc) continue;
      const g = byCourse.get(p.courseId) ?? { name: p.courseName, posts: [] };
      g.posts.push(p);
      byCourse.set(p.courseId, g);
    }
    for (const g of byCourse.values()) {
      g.posts.sort((a, b) => Date.parse(b.updateTime) - Date.parse(a.updateTime));
    }
    return [...byCourse.entries()].sort((a, b) => b[1].posts[0].updateTime.localeCompare(a[1].posts[0].updateTime));
  }, [classroomPostDocs]);

  const clsCursor = syncStateDoc?.cursors?.['classroom'];

  return (
    <section data-testid="classroom-feed-panel" className="space-y-4">
      <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
            <GraduationCap className="w-4 h-4" /> Classroom Feed ({classroomPostDocs.filter((p) => !p.removedAtUtc).length})
          </h2>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-0.5">
            {grouped.length} course{grouped.length === 1 ? '' : 's'}
            {clsCursor?.lastSyncCompletedAtUtc
              ? ` · last sync ${new Date(clsCursor.lastSyncCompletedAtUtc).toLocaleString()}`
              : ''}
          </p>
        </div>
        <button
          type="button"
          data-testid="run-bounded-sync-btn-classroom"
          disabled={fullSyncRunning}
          onClick={() => void syncNow()}
          className="min-h-[40px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${fullSyncRunning ? 'animate-spin' : ''}`} />
          {fullSyncRunning ? 'Syncing…' : 'Sync now'}
        </button>
      </div>

      {grouped.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-8 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
          No classroom posts synced yet.
        </div>
      ) : (
        grouped.map(([courseId, g]) => (
          <CoursePosts key={courseId} name={g.name} posts={g.posts} />
        ))
      )}
    </section>
  );
};
