const LIMIT = 2;

/** Runs at most two builds at once, and never two in the same repo. */
export class BuildQueue {
  #running = new Set<string>();
  #waiting: { repoDir: string; begin: () => void }[] = [];

  async run<T>(repoDir: string, signal: AbortSignal, job: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const onAbort = () => { this.#waiting = this.#waiting.filter((w) => w !== entry); reject(signal.reason); };
      const entry = { repoDir, begin: () => { signal.removeEventListener('abort', onAbort); resolve(); } };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#waiting.push(entry);
      this.#next();
    });
    try {
      return await job();
    } finally {
      this.#running.delete(repoDir);
      this.#next();
    }
  }

  #next(): void {
    for (const entry of [...this.#waiting]) {
      if (this.#running.size >= LIMIT) return;
      if (this.#running.has(entry.repoDir)) continue;
      this.#running.add(entry.repoDir);
      this.#waiting = this.#waiting.filter((w) => w !== entry);
      entry.begin();
    }
  }
}
