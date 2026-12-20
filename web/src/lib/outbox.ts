/**
 * Durable outbox for score writes.
 *
 * Scoring is local-first: the engine validates and applies an event instantly, then the event is sent to
 * Supabase. If the network drops, items stay queued (and are mirrored to storage so a refresh does not lose
 * them). Because every write carries a client-generated event id and the server RPCs are idempotent,
 * retrying after an ambiguous failure (request sent, response lost) can never double-score.
 */
export interface Storage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export type OutboxStatus = 'idle' | 'syncing' | 'offline' | 'error';

export interface OutboxState {
  status: OutboxStatus;
  pending: number;
  lastError: string | null;
}

export class Outbox<T> {
  private items: T[] = [];
  private listeners = new Set<(s: OutboxState) => void>();
  private flushing: Promise<void> | null = null;
  private _state: OutboxState = { status: 'idle', pending: 0, lastError: null };

  constructor(
    private readonly key: string,
    private readonly send: (item: T) => Promise<void>,
    private readonly storage: Storage | null,
    /** Return true for failures that will never succeed on retry (validation / permission): they are parked, not retried forever. */
    private readonly isPermanent: (err: unknown) => boolean = () => false,
  ) {
    try {
      const raw = storage?.getItem(key);
      if (raw) this.items = JSON.parse(raw) as T[];
    } catch {
      this.items = [];
    }
    this._state.pending = this.items.length;
  }

  get state(): OutboxState {
    return this._state;
  }

  subscribe(fn: (s: OutboxState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<OutboxState>) {
    this._state = { ...this._state, ...patch, pending: this.items.length };
    this.listeners.forEach((l) => l(this._state));
  }

  private persist() {
    try {
      if (this.items.length) this.storage?.setItem(this.key, JSON.stringify(this.items));
      else this.storage?.removeItem(this.key);
    } catch {
      /* storage may be unavailable (private mode); in-memory queue still works */
    }
  }

  enqueue(item: T): void {
    this.items.push(item);
    this.persist();
    this.set({});
  }

  /** Send queued items in order. Stops at the first transient failure so ordering is preserved. */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      try {
        this.set({ status: this.items.length ? 'syncing' : 'idle', lastError: null });
        while (this.items.length) {
          const head = this.items[0];
          try {
            await this.send(head);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (this.isPermanent(err)) {
              // Park it: dropping silently would hide a lost score, so surface it as an error and move on.
              this.items.shift();
              this.persist();
              this.set({ status: 'error', lastError: msg });
              continue;
            }
            this.set({ status: 'offline', lastError: msg });
            return;
          }
          this.items.shift();
          this.persist();
          this.set({});
        }
        this.set({ status: this._state.status === 'error' ? 'error' : 'idle' });
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }
}
