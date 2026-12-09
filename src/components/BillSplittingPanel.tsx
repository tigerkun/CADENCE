import React, { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Download, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import {
  SELF_PERSON_ID,
  buildBillSplitsCsv,
  computeMinimalTransfers,
  computeNetBalancesPaise,
  computeSplitShares,
  formatPaiseInr,
  paiseToRupees,
  rupeesToPaise,
  type SplitParticipantInput,
} from '../lib/billSplits';
import { getLocalDateParts } from '../lib/dates';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION, type SplitMode } from '../types/cadence';

export default function BillSplittingPanel() {
  const {
    splitPeople,
    splitExpenses,
    splitSettlements,
    profile,
    user,
    saveSplitPerson,
    saveSplitExpense,
    deleteSplitExpense,
    recordSplitSettlement,
    savePayment,
    showToast,
  } = useCadence();

  const ownerId = user?.uid ?? profile.ownerId ?? 'local';
  const todayLocal = getLocalDateParts(new Date(), profile.timeZone).dateLocal;

  const [newPersonName, setNewPersonName] = useState('');
  const [title, setTitle] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [category, setCategory] = useState('Food');
  const [paidBy, setPaidBy] = useState<string>(SELF_PERSON_ID);
  const [splitMode, setSplitMode] = useState<SplitMode>('equal');
  const [selectedIds, setSelectedIds] = useState<string[]>([SELF_PERSON_ID]);
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [linkToPayments, setLinkToPayments] = useState(false);
  const [linkSettlementToPayments, setLinkSettlementToPayments] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const allPeople = useMemo(
    () => [{ id: SELF_PERSON_ID, name: 'Me' }, ...splitPeople.map((p) => ({ id: p.id, name: p.name }))],
    [splitPeople]
  );

  const balances = useMemo(
    () => computeNetBalancesPaise(splitPeople, splitExpenses, splitSettlements),
    [splitPeople, splitExpenses, splitSettlements]
  );

  const transfers = useMemo(() => computeMinimalTransfers(balances), [balances]);

  const totalPaise = rupeesToPaise(Number(amountStr) || 0);

  const participantsInput: SplitParticipantInput[] = useMemo(
    () =>
      selectedIds.map((pid) => {
        const rawVal = Number(customValues[pid] ?? '');
        if (splitMode === 'exact') {
          return { personId: pid, exactPaise: rupeesToPaise(Number.isFinite(rawVal) ? rawVal : 0) };
        }
        if (splitMode === 'percentage') {
          return { personId: pid, percentage: Number.isFinite(rawVal) ? rawVal : 0 };
        }
        if (splitMode === 'shares') {
          return { personId: pid, shareWeight: Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 1 };
        }
        return { personId: pid };
      }),
    [selectedIds, customValues, splitMode]
  );

  const liveSplit = useMemo(() => {
    if (totalPaise <= 0 || participantsInput.length === 0) return null;
    return computeSplitShares(totalPaise, splitMode, participantsInput);
  }, [totalPaise, splitMode, participantsInput]);

  const handleAddPerson = async () => {
    const clean = newPersonName.trim();
    if (!clean) return;
    const id = `sp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    await saveSplitPerson({
      ownerId,
      id,
      name: clean,
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    });
    setSelectedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setNewPersonName('');
  };

  const toggleParticipant = (pid: string) => {
    setSelectedIds((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]
    );
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setFormError('Enter a short description for this expense.');
      return;
    }
    const splitRes = computeSplitShares(totalPaise, splitMode, participantsInput);
    if (!splitRes.ok) {
      setFormError(splitRes.error);
      return;
    }

    const nowIso = new Date().toISOString();
    let linkedPaymentId: string | undefined;

    if (linkToPayments && paidBy === SELF_PERSON_ID) {
      linkedPaymentId = `pay_split_${Date.now().toString(36)}`;
      await savePayment({
        ownerId,
        id: linkedPaymentId,
        amount: paiseToRupees(totalPaise),
        currency: 'INR',
        merchant: cleanTitle,
        category,
        paymentMethod: 'UPI',
        source: 'manual',
        notes: 'Linked from Bill Split',
        timestampUtc: nowIso,
        schemaVersion: SCHEMA_VERSION,
      });
    }

    await saveSplitExpense({
      ownerId,
      id: `sexp_${Date.now().toString(36)}`,
      title: cleanTitle,
      totalPaise,
      paidByPersonId: paidBy,
      splitMode,
      shares: splitRes.shares,
      dateLocal: todayLocal,
      category,
      linkedPaymentId,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    });

    setTitle('');
    setAmountStr('');
    setCustomValues({});
    setLinkToPayments(false);
  };

  const handleSettleTransfer = async (t: (typeof transfers)[number]) => {
    const nowIso = new Date().toISOString();
    let linkedPaymentId: string | undefined;
    if (linkSettlementToPayments && t.fromPersonId === SELF_PERSON_ID) {
      linkedPaymentId = `pay_settle_${Date.now().toString(36)}`;
      await savePayment({
        ownerId,
        id: linkedPaymentId,
        amount: paiseToRupees(t.amountPaise),
        currency: 'INR',
        merchant: `Settled with ${t.toName}`,
        category: 'Settlement',
        paymentMethod: 'UPI',
        source: 'manual',
        timestampUtc: nowIso,
        schemaVersion: SCHEMA_VERSION,
      });
    }

    await recordSplitSettlement({
      ownerId,
      id: `sset_${Date.now().toString(36)}`,
      fromPersonId: t.fromPersonId,
      toPersonId: t.toPersonId,
      amountPaise: t.amountPaise,
      dateLocal: todayLocal,
      linkedPaymentId,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    });
  };

  const handleExportCsv = () => {
    const csv = buildBillSplitsCsv(splitPeople, splitExpenses, splitSettlements);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-bill-splits-${todayLocal}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported Bill Splits CSV.');
  };

  const nameFor = (pid: string) => allPeople.find((p) => p.id === pid)?.name ?? pid;

  return (
    <section
      data-testid="bill-splitting-panel"
      className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-4 sm:p-5 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display font-bold text-sm flex items-center gap-2">
            <Users className="w-4 h-4 cadence-accent-text shrink-0" />
            <span>Bill Splitting &amp; Settle-Up</span>
          </h3>
          <p className="text-xs text-[#78716C] dark:text-[#A8A29E] mt-0.5">
            Exact integer-paise splits (equal, exact, %, shares) with minimal settle-up transfers.
          </p>
        </div>
        <button
          type="button"
          data-testid="bill-split-export-csv-btn"
          onClick={handleExportCsv}
          className="min-h-[44px] px-3 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[#F5F3EE] dark:hover:bg-[#292524]"
        >
          <Download className="w-4 h-4" />
          <span>Export CSV</span>
        </button>
      </div>

      {/* Add Person */}
      <div className="space-y-2">
        <div className="text-xs font-semibold">Friends ({splitPeople.length})</div>
        <div className="flex gap-2">
          <input
            type="text"
            data-testid="bill-split-add-person-input"
            value={newPersonName}
            onChange={(e) => setNewPersonName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleAddPerson();
              }
            }}
            placeholder="Add friend (e.g. Aarav, Diya)"
            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-[#F5F3EE] dark:bg-[#131110] px-3 text-base"
          />
          <button
            type="button"
            data-testid="bill-split-add-person-btn"
            onClick={() => void handleAddPerson()}
            className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add</span>
          </button>
        </div>
        {splitPeople.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {allPeople.map((p) => (
              <span
                key={p.id}
                className="px-2.5 py-1 rounded-lg bg-[#F5F3EE] dark:bg-[#292524] text-xs font-medium"
              >
                {p.name}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Net Balances & Minimal Settle-Up */}
      <div className="rounded-xl bg-[#F5F3EE] dark:bg-[#292524] p-3.5 space-y-3">
        <div className="text-xs font-semibold">Balances &amp; Minimal Settle-Up</div>
        {balances.every((b) => b.netPaise === 0) ? (
          <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
            All settled up! Add a friend and split a canteen, cab, or hostel expense below.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {balances.map((b) => (
                <div
                  key={b.personId}
                  className="rounded-xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] px-3 py-2 flex items-center justify-between text-xs"
                >
                  <span className="font-medium truncate">{b.name}</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      b.netPaise > 0
                        ? 'text-[#15803D] dark:text-[#4ADE80]'
                        : b.netPaise < 0
                          ? 'text-[#B91C1C] dark:text-[#F87171]'
                          : 'text-[#78716C]'
                    }`}
                  >
                    {b.netPaise > 0 ? '+' : ''}
                    {formatPaiseInr(b.netPaise)}
                  </span>
                </div>
              ))}
            </div>

            {transfers.length > 0 && (
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-[11px] text-[#57534E] dark:text-[#D6D3D1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={linkSettlementToPayments}
                    onChange={(e) => setLinkSettlementToPayments(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  <span>Also record my settlements in Payments</span>
                </label>
                {transfers.map((t, idx) => (
                  <div
                    key={`${t.fromPersonId}-${t.toPersonId}-${idx}`}
                    data-testid="bill-split-transfer-row"
                    className="rounded-xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span>{t.fromName}</span>
                      <ArrowRight className="w-3.5 h-3.5 text-[#78716C]" />
                      <span>{t.toName}</span>
                      <span className="font-mono font-bold tabular-nums cadence-accent-text">
                        {formatPaiseInr(t.amountPaise)}
                      </span>
                    </span>
                    <button
                      type="button"
                      data-testid="bill-split-settle-btn"
                      onClick={() => void handleSettleTransfer(t)}
                      className="min-h-[40px] px-3 rounded-lg cadence-accent-bg text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Settle up</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Add Split Expense Form */}
      <form onSubmit={(e) => void handleSaveExpense(e)} className="space-y-3 pt-2 border-t border-[#E5E1D8] dark:border-[#2E2A25]">
        <div className="text-xs font-semibold">Add Shared Expense</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <input
            type="text"
            data-testid="bill-split-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (e.g. Night Canteen Pizza)"
            className="w-full min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-[#F5F3EE] dark:bg-[#131110] px-3 text-base"
          />
          <input
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            data-testid="bill-split-amount-input"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            placeholder="Total ₹ (e.g. 450)"
            className="w-full min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-[#F5F3EE] dark:bg-[#131110] px-3 text-base"
          />
          <select
            aria-label="Paid by"
            value={paidBy}
            onChange={(e) => setPaidBy(e.target.value)}
            className="w-full min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-[#F5F3EE] dark:bg-[#131110] px-3 text-base"
          >
            {allPeople.map((p) => (
              <option key={p.id} value={p.id}>
                Paid by: {p.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-[#F5F3EE] dark:bg-[#131110] px-3 text-base"
          >
            {['Food', 'Transport', 'Hostel & Supplies', 'Outing', 'Other'].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        {/* Mode selector */}
        <div className="grid grid-cols-4 gap-1.5">
          {(['equal', 'exact', 'percentage', 'shares'] as SplitMode[]).map((m) => (
            <button
              key={m}
              type="button"
              data-testid={`bill-split-mode-${m}`}
              onClick={() => setSplitMode(m)}
              className={`min-h-[44px] rounded-xl border text-xs font-medium capitalize ${
                splitMode === m
                  ? 'cadence-accent-bg border-transparent'
                  : 'border-[#E5E1D8] dark:border-[#2E2A25]'
              }`}
            >
              {m === 'percentage' ? '%' : m}
            </button>
          ))}
        </div>

        {/* Participants */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-[#78716C] dark:text-[#A8A29E]">
            Split between ({selectedIds.length} selected)
          </div>
          {allPeople.map((p) => {
            const checked = selectedIds.includes(p.id);
            const previewShare =
              liveSplit && liveSplit.ok
                ? liveSplit.shares.find((s) => s.personId === p.id)?.amountPaise
                : undefined;
            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-[#F5F3EE] dark:bg-[#292524] px-3 py-2 text-xs"
              >
                <label className="flex items-center gap-2.5 min-h-[36px] flex-1 cursor-pointer min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleParticipant(p.id)}
                    className="h-4 w-4 rounded shrink-0"
                  />
                  <span className="font-medium truncate">{p.name}</span>
                </label>
                {checked && splitMode !== 'equal' && (
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={customValues[p.id] ?? ''}
                    onChange={(e) =>
                      setCustomValues((prev) => ({ ...prev, [p.id]: e.target.value }))
                    }
                    placeholder={splitMode === 'exact' ? '₹' : splitMode === 'percentage' ? '%' : 'wt'}
                    className="w-24 min-h-[40px] rounded-lg border border-[#D9D4CB] dark:border-[#44403C] bg-white dark:bg-[#1C1917] px-2 text-base"
                  />
                )}
                {checked && previewShare !== undefined && (
                  <span className="font-mono text-[11px] text-[#57534E] dark:text-[#D6D3D1] shrink-0">
                    {formatPaiseInr(previewShare)}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {paidBy === SELF_PERSON_ID && (
          <label className="flex items-center gap-2 text-xs text-[#57534E] dark:text-[#D6D3D1] cursor-pointer min-h-[40px]">
            <input
              type="checkbox"
              checked={linkToPayments}
              onChange={(e) => setLinkToPayments(e.target.checked)}
              className="h-4 w-4 rounded"
            />
            <span>Also link this expense to my Payments tracker</span>
          </label>
        )}

        {(formError || (liveSplit && !liveSplit.ok)) && (
          <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">
            {formError || (liveSplit && !liveSplit.ok ? liveSplit.error : '')}
          </p>
        )}

        <button
          type="submit"
          data-testid="bill-split-save-expense-btn"
          className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center justify-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          <span>Save Split Expense</span>
        </button>
      </form>

      {/* Expense List */}
      {splitExpenses.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-[#E5E1D8] dark:border-[#2E2A25]">
          <div className="text-xs font-semibold">Shared Expenses ({splitExpenses.length})</div>
          <ul className="space-y-2">
            {splitExpenses.map((exp) => (
              <li
                key={exp.id}
                className="rounded-xl bg-[#F5F3EE] dark:bg-[#292524] px-3 py-2.5 flex items-start justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-semibold truncate">{exp.title}</div>
                  <div className="text-[11px] text-[#78716C] dark:text-[#A8A29E]">
                    Paid by {nameFor(exp.paidByPersonId)} · {exp.dateLocal} · {exp.splitMode} ·{' '}
                    <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                      {formatPaiseInr(exp.totalPaise)}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void deleteSplitExpense(exp.id)}
                  aria-label={`Delete split expense ${exp.title}`}
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-[#B91C1C] dark:text-[#F87171] hover:bg-white dark:hover:bg-[#1C1917] shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
