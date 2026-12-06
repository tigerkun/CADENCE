import type {
  SplitExpense,
  SplitMode,
  SplitPerson,
  SplitSettlement,
  SplitShareEntry,
} from '../types/cadence';

export const SELF_PERSON_ID = 'me';

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) return 0;
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

/**
 * Formats integer paise in Indian en-IN currency grouping (e.g., ₹1,24,500 or ₹1,250.50).
 */
export function formatPaiseInr(paise: number): string {
  const intPaise = Math.round(paise);
  const hasPaise = Math.abs(intPaise % 100) !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: hasPaise ? 2 : 0,
  }).format(intPaise / 100);
}

export interface SplitParticipantInput {
  personId: string;
  exactPaise?: number;
  percentage?: number;
  shareWeight?: number;
}

export type ComputeSplitResult =
  | { ok: true; shares: SplitShareEntry[] }
  | { ok: false; error: string };

/**
 * Computes exact integer-paise split shares across equal, exact, percentage, or share-weight modes.
 * Guarantee: when `ok === true`, sum(shares.amountPaise) === totalPaise to the exact paisa.
 */
export function computeSplitShares(
  totalPaiseRaw: number,
  mode: SplitMode,
  participants: SplitParticipantInput[]
): ComputeSplitResult {
  const totalPaise = Math.round(totalPaiseRaw);
  if (!Number.isInteger(totalPaise) || totalPaise <= 0) {
    return { ok: false, error: 'Expense amount must be greater than ₹0.' };
  }
  if (!participants || participants.length === 0) {
    return { ok: false, error: 'Select at least one person in the split.' };
  }

  // Deduplicate by personId preserving order
  const unique: SplitParticipantInput[] = [];
  const seen = new Set<string>();
  for (const p of participants) {
    if (!p.personId || seen.has(p.personId)) continue;
    seen.add(p.personId);
    unique.push(p);
  }
  if (unique.length === 0) {
    return { ok: false, error: 'Select at least one valid person.' };
  }

  if (mode === 'equal') {
    const base = Math.floor(totalPaise / unique.length);
    const rem = totalPaise - base * unique.length;
    const shares: SplitShareEntry[] = unique.map((p, idx) => ({
      personId: p.personId,
      amountPaise: base + (idx < rem ? 1 : 0),
    }));
    return { ok: true, shares };
  }

  if (mode === 'exact') {
    const shares: SplitShareEntry[] = unique.map((p) => ({
      personId: p.personId,
      amountPaise: Math.max(0, Math.round(p.exactPaise ?? 0)),
    }));
    const sum = shares.reduce((acc, s) => acc + s.amountPaise, 0);
    if (sum !== totalPaise) {
      return {
        ok: false,
        error: `Exact split adds up to ${formatPaiseInr(sum)} instead of ${formatPaiseInr(totalPaise)}.`,
      };
    }
    return { ok: true, shares };
  }

  if (mode === 'percentage') {
    const pcts = unique.map((p) => Number(p.percentage ?? 0));
    if (pcts.some((v) => !Number.isFinite(v) || v < 0)) {
      return { ok: false, error: 'Percentages must be non-negative numbers.' };
    }
    const pctSum = pcts.reduce((acc, v) => acc + v, 0);
    if (Math.abs(pctSum - 100) > 0.05) {
      return { ok: false, error: `Percentages must sum to 100% (currently ${pctSum.toFixed(1)}%).` };
    }

    // Largest-remainder method in integer paise so sum === totalPaise exactly
    const rawItems = unique.map((p, idx) => {
      const exact = (totalPaise * pcts[idx]) / 100;
      const floored = Math.floor(exact);
      return { personId: p.personId, percentage: pcts[idx], floored, frac: exact - floored, idx };
    });
    let rem = totalPaise - rawItems.reduce((acc, x) => acc + x.floored, 0);
    const ranked = [...rawItems].sort((a, b) => b.frac - a.frac || a.idx - b.idx);
    const extraByIdx = new Set<number>();
    for (let i = 0; i < rem && i < ranked.length; i++) {
      extraByIdx.add(ranked[i].idx);
    }

    const shares: SplitShareEntry[] = rawItems.map((item) => ({
      personId: item.personId,
      percentage: item.percentage,
      amountPaise: item.floored + (extraByIdx.has(item.idx) ? 1 : 0),
    }));
    return { ok: true, shares };
  }

  // mode === 'shares'
  const weights = unique.map((p) => Number(p.shareWeight ?? 0));
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
    return { ok: false, error: 'Share weights must be non-negative numbers.' };
  }
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight <= 0) {
    return { ok: false, error: 'Total share weight must be greater than 0.' };
  }

  const rawItems = unique.map((p, idx) => {
    const exact = (totalPaise * weights[idx]) / totalWeight;
    const floored = Math.floor(exact);
    return { personId: p.personId, shareWeight: weights[idx], floored, frac: exact - floored, idx };
  });
  let rem = totalPaise - rawItems.reduce((acc, x) => acc + x.floored, 0);
  const ranked = [...rawItems].sort((a, b) => b.frac - a.frac || a.idx - b.idx);
  const extraByIdx = new Set<number>();
  for (let i = 0; i < rem && i < ranked.length; i++) {
    extraByIdx.add(ranked[i].idx);
  }

  const shares: SplitShareEntry[] = rawItems.map((item) => ({
    personId: item.personId,
    shareWeight: item.shareWeight,
    amountPaise: item.floored + (extraByIdx.has(item.idx) ? 1 : 0),
  }));
  return { ok: true, shares };
}

export interface PersonBalance {
  personId: string;
  name: string;
  netPaise: number; // > 0 means others owe this person; < 0 means this person owes others
}

export interface SettleUpTransfer {
  fromPersonId: string;
  fromName: string;
  toPersonId: string;
  toName: string;
  amountPaise: number;
}

/**
 * Computes net integer-paise balances across all expenses and recorded settlements.
 * Invariant: sum(netPaise across all participants) === 0.
 */
export function computeNetBalancesPaise(
  people: SplitPerson[],
  expenses: SplitExpense[],
  settlements: SplitSettlement[]
): PersonBalance[] {
  const nameMap = new Map<string, string>();
  nameMap.set(SELF_PERSON_ID, 'Me');
  for (const p of people) {
    nameMap.set(p.id, p.name);
  }

  const net = new Map<string, number>();
  const addNet = (personId: string, delta: number) => {
    net.set(personId, (net.get(personId) ?? 0) + delta);
  };

  for (const p of people) {
    if (!net.has(p.id)) net.set(p.id, 0);
  }

  for (const exp of expenses) {
    addNet(exp.paidByPersonId, exp.totalPaise);
    for (const share of exp.shares) {
      addNet(share.personId, -share.amountPaise);
    }
  }

  for (const st of settlements) {
    // When `fromPerson` pays `toPerson`, `fromPerson`'s debt shrinks (+amount) and `toPerson`'s credit shrinks (-amount)
    addNet(st.fromPersonId, st.amountPaise);
    addNet(st.toPersonId, -st.amountPaise);
  }

  const result: PersonBalance[] = [];
  for (const [personId, netPaise] of net.entries()) {
    result.push({
      personId,
      name: nameMap.get(personId) ?? personId,
      netPaise,
    });
  }

  return result.sort((a, b) => {
    if (a.personId === SELF_PERSON_ID) return -1;
    if (b.personId === SELF_PERSON_ID) return 1;
    return b.netPaise - a.netPaise || a.name.localeCompare(b.name);
  });
}

/**
 * Greedy minimal settle-up transfers (at most N - 1 transfers) in exact integer paise.
 */
export function computeMinimalTransfers(balances: PersonBalance[]): SettleUpTransfer[] {
  const creditors = balances
    .filter((b) => b.netPaise > 0)
    .map((b) => ({ personId: b.personId, name: b.name, amount: b.netPaise }))
    .sort((a, b) => b.amount - a.amount || a.personId.localeCompare(b.personId));

  const debtors = balances
    .filter((b) => b.netPaise < 0)
    .map((b) => ({ personId: b.personId, name: b.name, amount: -b.netPaise }))
    .sort((a, b) => b.amount - a.amount || a.personId.localeCompare(b.personId));

  const transfers: SettleUpTransfer[] = [];
  let ci = 0;
  let di = 0;

  while (ci < creditors.length && di < debtors.length) {
    const cred = creditors[ci];
    const debt = debtors[di];
    const pay = Math.min(cred.amount, debt.amount);
    if (pay > 0) {
      transfers.push({
        fromPersonId: debt.personId,
        fromName: debt.name,
        toPersonId: cred.personId,
        toName: cred.name,
        amountPaise: pay,
      });
    }
    cred.amount -= pay;
    debt.amount -= pay;
    if (cred.amount === 0) ci++;
    if (debt.amount === 0) di++;
  }

  return transfers;
}

function escapeCsvCell(value: string): string {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula injection
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildBillSplitsCsv(
  people: SplitPerson[],
  expenses: SplitExpense[],
  settlements: SplitSettlement[]
): string {
  const nameMap = new Map<string, string>([[SELF_PERSON_ID, 'Me']]);
  for (const p of people) nameMap.set(p.id, p.name);
  const label = (id: string) => nameMap.get(id) ?? id;

  const header = ['Type', 'Date', 'Title', 'Category', 'Paid By', 'Mode', 'Amount (INR)', 'Breakdown', 'Linked Payment'];
  const rows: string[][] = [header];

  for (const exp of expenses) {
    const breakdown = exp.shares
      .map((s) => `${label(s.personId)}: ${(s.amountPaise / 100).toFixed(2)}`)
      .join(' | ');
    rows.push([
      'Expense',
      exp.dateLocal,
      exp.title,
      exp.category,
      label(exp.paidByPersonId),
      exp.splitMode,
      (exp.totalPaise / 100).toFixed(2),
      breakdown,
      exp.linkedPaymentId || '',
    ]);
  }

  for (const st of settlements) {
    rows.push([
      'Settlement',
      st.dateLocal,
      `${label(st.fromPersonId)} -> ${label(st.toPersonId)}`,
      'Settlement',
      label(st.fromPersonId),
      'settlement',
      (st.amountPaise / 100).toFixed(2),
      st.notes || '',
      st.linkedPaymentId || '',
    ]);
  }

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
}
