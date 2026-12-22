export type CacheEntry<T> = { value: T; expiryMs: number };

export class AiCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();
  constructor(private readonly ttlMs: number) {}
  get(key: string): T | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiryMs) {
      this.map.delete(key);
      return null;
    }
    return entry.value;
  }
  set(key: string, value: T): void {
    this.map.set(key, { value, expiryMs: Date.now() + this.ttlMs });
  }
  has(key: string): boolean {
    return this.get(key) !== null;
  }
  size(): number {
    // prune expired on size check
    let count = 0;
    const now = Date.now();
    for (const [k, v] of this.map) {
      if (now >= v.expiryMs) { this.map.delete(k); continue; }
      count += 1;
    }
    return count;
  }
  clear(): void {
    this.map.clear();
  }
}

/** Consultant calls cached once per day per unique input blob. */
export const consultantCache = new AiCache<unknown>(24 * 60 * 60 * 1000);
/** Groq classify calls cached once per day per unique input. */
export const classifyCache = new AiCache<unknown>(24 * 60 * 60 * 1000);

export function sha1Like(input: string): string {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) - h + input.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}
