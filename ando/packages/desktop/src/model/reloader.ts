/** Loads one key's data; resolves to a commit that applies it (skipped when a newer load of the key started). */
export type Load<K extends string> = (key: K) => Promise<() => void>;

/**
 * Per-key reloads (copied from the TUI): `schedule` coalesces triggers into one trailing load at most every
 * `delayMs` per key; `now` loads at once. Out-of-order results are dropped (only the newest load of a key
 * commits). Errors go to `onError`.
 */
export class Reloader<K extends string> {
  private readonly timers = new Map<K, ReturnType<typeof setTimeout>>();
  private readonly latest = new Map<K, number>();

  constructor(
    private readonly delayMs: number,
    private readonly load: Load<K>,
    private readonly onError: (err: unknown) => void,
  ) {}

  schedule(...keys: K[]): void {
    for (const key of keys) {
      if (this.timers.has(key)) continue;
      this.timers.set(
        key,
        setTimeout(() => {
          this.timers.delete(key);
          void this.now(key);
        }, this.delayMs),
      );
    }
  }

  /** Loads `keys` now (cancelling their pending trailing loads); never rejects. */
  async now(...keys: K[]): Promise<void> {
    await Promise.all(
      keys.map(async (key) => {
        const timer = this.timers.get(key);
        if (timer !== undefined) clearTimeout(timer);
        this.timers.delete(key);
        const n = (this.latest.get(key) ?? 0) + 1;
        this.latest.set(key, n);
        try {
          const commit = await this.load(key);
          if (this.latest.get(key) === n) commit();
        } catch (err) {
          if (this.latest.get(key) === n) this.onError(err);
        }
      }),
    );
  }

  /** Cancels every pending trailing load and orphans loads in flight (their results are dropped). */
  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const [k, n] of this.latest) this.latest.set(k, n + 1);
  }
}
