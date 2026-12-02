import type { UndoEntry, UndoEntrySummary } from './types';

export const MAX_UNDO_STACK_SIZE = 20;

/**
 * Bounded 20-item LIFO undo stack with FIFO eviction when full.
 */
export class ActionUndoStack {
  private readonly maxSize: number;
  private entries: UndoEntry[] = [];

  constructor(maxSize: number = MAX_UNDO_STACK_SIZE) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
  }

  push(entry: UndoEntry): UndoEntry[] {
    this.entries = [...this.entries, entry];
    if (this.entries.length > this.maxSize) {
      this.entries = this.entries.slice(this.entries.length - this.maxSize);
    }
    return this.list();
  }

  pop(): UndoEntry | undefined {
    if (this.entries.length === 0) return undefined;
    const last = this.entries[this.entries.length - 1];
    this.entries = this.entries.slice(0, -1);
    return last;
  }

  removeById(id: string): UndoEntry | undefined {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return undefined;
    const found = this.entries[idx];
    this.entries = [...this.entries.slice(0, idx), ...this.entries.slice(idx + 1)];
    return found;
  }

  has(id: string): boolean {
    return this.entries.some((e) => e.id === id);
  }

  peek(): UndoEntry | undefined {
    return this.entries[this.entries.length - 1];
  }

  list(): UndoEntry[] {
    return [...this.entries];
  }

  listSummaries(): UndoEntrySummary[] {
    return [...this.entries]
      .reverse()
      .map(({ id, actionName, summary, riskLevel, executedAtUtc }) => ({
        id,
        actionName,
        summary,
        riskLevel,
        executedAtUtc,
      }));
  }

  size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries = [];
  }
}
