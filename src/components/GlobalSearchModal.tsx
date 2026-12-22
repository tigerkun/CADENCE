import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, PlusCircle, Search, Sparkles, X } from 'lucide-react';
import { formatInr } from '../lib/dates';
import { pushRecentSearch, runGlobalSearch } from '../lib/globalSearch';
import { parseQuickAddInput } from '../lib/quickAdd';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION } from '../types/cadence';

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
}

export default function GlobalSearchModal({ open, onClose }: GlobalSearchModalProps) {
  const {
    courses,
    tasks,
    academicEvents,
    studyBlocks,
    payments,
    messSchedule,
    personalReminders,
    splitExpenses,
    whiteboardNotes,
    lectureRecaps,
    calendarEvents,
    uiPrefs,
    profile,
    user,
    updateUiPrefs,
    navigateTo,
    saveTask,
    savePayment,
    showToast,
  } = useCadence();

  const [mode, setMode] = useState<'search' | 'quick_add'>('search');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [quickText, setQuickText] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const queryTimer = useRef<number | null>(null);

  // PR 5.7: 300ms search debounce so keystrokes don't re-run global search on every char.
  useEffect(() => {
    if (queryTimer.current) window.clearTimeout(queryTimer.current);
    queryTimer.current = window.setTimeout(() => {
      setDebouncedQuery(query);
      queryTimer.current = null;
    }, 300);
    return () => {
      if (queryTimer.current) window.clearTimeout(queryTimer.current);
    };
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(t);
  }, [open, mode]);

  const searchResults = useMemo(
    () =>
      runGlobalSearch(debouncedQuery, {
        courses,
        tasks,
        academicEvents,
        studyBlocks,
        payments,
        messSchedule,
        personalReminders,
        splitExpenses,
        whiteboardNotes,
        lectureRecaps,
        calendarEvents,
      }),
    [
      query,
      courses,
      tasks,
      academicEvents,
      studyBlocks,
      payments,
      messSchedule,
      personalReminders,
      splitExpenses,
      whiteboardNotes,
      lectureRecaps,
      calendarEvents,
    ]
  );

  const parsedQuickAdd = useMemo(
    () => parseQuickAddInput(quickText, courses, new Date(), profile.timeZone),
    [quickText, courses, profile.timeZone]
  );

  if (!open) return null;

  const ownerId = user?.uid ?? profile.ownerId ?? 'local';

  const handleOpenResult = async (res: (typeof searchResults)[number]) => {
    const cleaned = debouncedQuery.trim();
    if (cleaned) {
      await updateUiPrefs({
        recentSearches: pushRecentSearch(uiPrefs.recentSearches, cleaned),
      });
    }
    await navigateTo(res.targetTab, res.subtabHint);
    onClose();
  };

  const handleSaveQuickAdd = async () => {
    if (!parsedQuickAdd || isSaving) return;
    setIsSaving(true);
    try {
      const nowIso = new Date().toISOString();
      if (parsedQuickAdd.kind === 'payment') {
        await savePayment({
          ownerId,
          id: `pay_qa_${Date.now().toString(36)}`,
          amount: parsedQuickAdd.amount,
          currency: 'INR',
          merchant: parsedQuickAdd.merchant,
          category: parsedQuickAdd.category,
          paymentMethod: parsedQuickAdd.paymentMethod,
          source: 'manual',
          timestampUtc: nowIso,
          schemaVersion: SCHEMA_VERSION,
        });
        showToast(`Logged ${formatInr(parsedQuickAdd.amount)} at ${parsedQuickAdd.merchant}.`);
      } else {
        await saveTask({
          ownerId,
          id: `task_qa_${Date.now().toString(36)}`,
          title: parsedQuickAdd.title,
          courseId: parsedQuickAdd.courseId,
          dueAtUtc: parsedQuickAdd.resolvedDate.dueAtUtc,
          hasDueTime: parsedQuickAdd.resolvedDate.hasDueTime,
          weightPct: parsedQuickAdd.weightPct,
          effort: parsedQuickAdd.effort,
          completed: false,
          source: 'manual',
          subtasksById: {},
          firstSeenAt: nowIso,
          openedAt: null,
          updatedAtUtc: nowIso,
          schemaVersion: SCHEMA_VERSION,
        });
        showToast(`Added task: ${parsedQuickAdd.title}`);
      }
      setQuickText('');
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global Search and Quick Add"
      data-testid="global-search-modal"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-start justify-center p-3 sm:p-6 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg mt-4 rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="px-4 py-3 border-b border-[#E4E7EF] dark:border-[#262B38] flex items-center justify-between gap-2">
          <div className="grid grid-cols-2 gap-1.5 flex-1">
            <button
              type="button"
              data-testid="global-mode-search"
              onClick={() => setMode('search')}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
                mode === 'search'
                  ? 'cadence-accent-bg'
                  : 'bg-[#F6F7FA] dark:bg-[#1E222E] text-[#4B5563] dark:text-[#CBD5E1]'
              }`}
            >
              <Search className="w-4 h-4" />
              <span>Local Search</span>
            </button>
            <button
              type="button"
              data-testid="global-mode-quick-add"
              onClick={() => setMode('quick_add')}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
                mode === 'quick_add'
                  ? 'cadence-accent-bg'
                  : 'bg-[#F6F7FA] dark:bg-[#1E222E] text-[#4B5563] dark:text-[#CBD5E1]'
              }`}
            >
              <PlusCircle className="w-4 h-4" />
              <span>Quick Add</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search and quick add"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search Tab */}
        {mode === 'search' && (
          <div className="p-4 space-y-3">
            <input
              ref={inputRef}
              type="search"
              data-testid="global-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search courses, tasks, exams, payments, mess, notes…"
              className="w-full min-h-[44px] rounded-xl border border-[#D1D5DB] dark:border-[#334155] bg-[#F6F7FA] dark:bg-[#0D0F14] px-3.5 text-base"
            />

            {!query.trim() ? (
              <div className="space-y-2.5">
                {uiPrefs.recentSearches.length > 0 ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[#6B7280] dark:text-[#94A3B8] inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        Recent Searches
                      </span>
                      <button
                        type="button"
                        onClick={() => void updateUiPrefs({ recentSearches: [] })}
                        className="min-h-[44px] px-2 text-[11px] font-medium text-[#6B7280] dark:text-[#94A3B8]"
                      >
                        Clear
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {uiPrefs.recentSearches.map((item) => (
                        <button
                          key={item}
                          type="button"
                          onClick={() => setQuery(item)}
                          className="min-h-[44px] px-3 rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] text-xs font-medium"
                        >
                          {item}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] py-3 text-center">
                    100% local &amp; instant search across all your classes, assignments, payments, splits, mess menus, and notes.
                  </p>
                )}
              </div>
            ) : searchResults.length === 0 ? (
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] py-6 text-center">
                No local matches for &ldquo;{query.trim()}&rdquo;. Switch to Quick Add to create a task or expense.
              </p>
            ) : (
              <ul className="max-h-80 overflow-y-auto divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {searchResults.map((res) => (
                  <li key={`${res.kind}-${res.id}`}>
                    <button
                      type="button"
                      data-testid={`search-result-${res.kind}`}
                      onClick={() => void handleOpenResult(res)}
                      className="w-full min-h-[48px] px-3.5 py-2.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate">{res.title}</div>
                        <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] truncate">
                          {res.subtitle}
                        </div>
                      </div>
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-md bg-[#F6F7FA] dark:bg-[#1E222E] text-[#4B5563] dark:text-[#CBD5E1] shrink-0">
                        {res.kind.replace('_', ' ')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Quick Add Tab */}
        {mode === 'quick_add' && (
          <div className="p-4 space-y-3">
            <input
              ref={inputRef}
              type="text"
              data-testid="quick-add-input"
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && parsedQuickAdd) {
                  e.preventDefault();
                  void handleSaveQuickAdd();
                }
              }}
              placeholder='e.g. "CS201 Quiz tomorrow 5pm 15%" or "paid 150 canteen"'
              className="w-full min-h-[44px] rounded-xl border border-[#D1D5DB] dark:border-[#334155] bg-[#F6F7FA] dark:bg-[#0D0F14] px-3.5 text-base"
            />
            <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
              Pure local parser (zero AI calls). Supports relative deadlines like &ldquo;tomorrow 5pm&rdquo;, &ldquo;next Friday&rdquo;, &ldquo;before next class&rdquo;, or expenses like &ldquo;paid 150 canteen cash&rdquo;.
            </p>

            {parsedQuickAdd ? (
              <div
                data-testid="quick-add-preview"
                className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#1E222E] p-3.5 space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 cadence-accent-text" />
                    {parsedQuickAdd.kind === 'payment' ? 'Detected Expense' : 'Detected Task'}
                  </span>
                </div>

                {parsedQuickAdd.kind === 'payment' ? (
                  <div className="space-y-1 text-[#374151] dark:text-[#CBD5E1]">
                    <div>Amount: <span className="font-semibold font-mono">{formatInr(parsedQuickAdd.amount)}</span></div>
                    <div>Merchant: <span className="font-semibold">{parsedQuickAdd.merchant}</span></div>
                    <div>Category: {parsedQuickAdd.category} · Method: {parsedQuickAdd.paymentMethod}</div>
                  </div>
                ) : (
                  <div className="space-y-1 text-[#374151] dark:text-[#CBD5E1]">
                    <div>Title: <span className="font-semibold">{parsedQuickAdd.title}</span></div>
                    {parsedQuickAdd.courseLabel && <div>Course: {parsedQuickAdd.courseLabel}</div>}
                    <div>
                      Due:{' '}
                      <span className="font-mono">
                        {parsedQuickAdd.resolvedDate.dateLocal
                          ? `${parsedQuickAdd.resolvedDate.dateLocal}${parsedQuickAdd.resolvedDate.hasDueTime && parsedQuickAdd.resolvedDate.timeLocal ? ` ${parsedQuickAdd.resolvedDate.timeLocal}` : ''}`
                          : 'No due date'}
                      </span>
                    </div>
                    <div>
                      Effort: <span className="capitalize">{parsedQuickAdd.effort}</span>
                      {parsedQuickAdd.weightPct !== null ? ` · Weight: ${parsedQuickAdd.weightPct}%` : ''}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  data-testid="quick-add-save-btn"
                  disabled={isSaving}
                  onClick={() => void handleSaveQuickAdd()}
                  className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-xs font-semibold"
                >
                  {isSaving
                    ? 'Saving…'
                    : parsedQuickAdd.kind === 'payment'
                      ? 'Log Expense'
                      : 'Add Task'}
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] p-3 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Type a task or expense above to preview and save in one tap.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
