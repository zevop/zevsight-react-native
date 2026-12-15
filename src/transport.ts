import type { Storage, ZevSightEvent } from './types';

const MAX_QUEUE = 100;
const BATCH = 20;
const DELAY = 1000;
const STORE_KEY = 'zevsight.queue.v1';
// Events older than this are not worth sending on a later launch: the
// engine re-stamps anything over 7 days old.
const MAX_AGE_MS = 7 * 24 * 3600_000;

function id(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Batches events to /v1/ingest/client: up to 20 a request, a second after
 * the first one queued. 429 and 503 wait (Retry-After) and retry; offline
 * waits with backoff; other refusals drop the batch. The queue holds at
 * most 100 events and is kept in storage, so what was not sent before the
 * app closed or crashed goes on the next launch. Nothing here throws.
 */
export class Transport {
  private queue: ZevSightEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending: Promise<void> | null = null;
  private pausedUntil = 0;
  private backoff = 5000;
  private saving: Promise<void> = Promise.resolve();
  private readonly url: string;

  constructor(
    endpoint: string,
    private readonly key: string,
    private readonly fetchFn: typeof fetch | undefined,
    private readonly storage: Storage | null,
    private readonly appId?: string,
  ) {
    this.url = endpoint.replace(/\/+$/, '') + '/v1/ingest/client';
  }

  /** Puts back what an earlier launch left unsent, then sends it. */
  async restore(): Promise<void> {
    if (!this.storage) return;
    try {
      const raw = await this.storage.getItem(STORE_KEY);
      if (!raw) return;
      const old = (JSON.parse(raw) as ZevSightEvent[]).filter((e) => Date.now() - Date.parse(e.ts) < MAX_AGE_MS);
      this.queue = [...old, ...this.queue].slice(-MAX_QUEUE);
      if (this.queue.length) this.schedule(DELAY);
    } catch {
      /* unreadable: start empty */
    }
  }

  push(e: ZevSightEvent): void {
    this.queue.push(e);
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    void this.save();
    if (this.queue.length >= BATCH) void this.flush();
    else this.schedule(DELAY);
  }

  /** Writes the queue to storage; resolves when written (never rejects). */
  save(): Promise<void> {
    if (!this.storage) return Promise.resolve();
    const st = this.storage;
    // One write at a time, each with the queue as it is then.
    this.saving = this.saving.then(async () => {
      try {
        if (this.queue.length) await st.setItem(STORE_KEY, JSON.stringify(this.queue));
        else await st.removeItem(STORE_KEY);
      } catch {
        /* storage full or gone: the memory queue still sends */
      }
    });
    return this.saving;
  }

  private schedule(ms: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, ms);
  }

  /** Sends everything queued; resolves when done (never rejects). */
  async flush(): Promise<void> {
    if (this.sending) await this.sending;
    while (this.queue.length && Date.now() >= this.pausedUntil) {
      const batch = this.queue.splice(0, BATCH);
      this.sending = this.send(batch);
      await this.sending;
      this.sending = null;
    }
    await this.save();
    if (this.queue.length) this.schedule(Math.max(DELAY, this.pausedUntil - Date.now()));
  }

  private async send(batch: ZevSightEvent[]): Promise<void> {
    if (!this.fetchFn) return;
    const headers: Record<string, string> = { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', 'Idempotency-Key': id() };
    if (this.appId) headers['X-ZevSight-App'] = this.appId;
    try {
      const res = await this.fetchFn(this.url, { method: 'POST', headers, body: JSON.stringify({ events: batch }) });
      if (res.status === 429 || res.status === 503 || res.status >= 500) {
        const after = Number(res.headers.get('Retry-After'));
        this.retry(batch, after > 0 ? after * 1000 : this.backoff);
        return;
      }
      this.backoff = 5000;
    } catch {
      // Offline: keep it for later (and for the next launch).
      this.retry(batch, this.backoff);
    }
  }

  private retry(batch: ZevSightEvent[], ms: number): void {
    this.pausedUntil = Date.now() + ms;
    this.backoff = Math.min(this.backoff * 2, 60_000);
    this.queue.unshift(...batch);
    if (this.queue.length > MAX_QUEUE) this.queue.length = MAX_QUEUE;
  }

  /** For tests. */
  get size(): number {
    return this.queue.length;
  }
}
