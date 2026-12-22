import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import type { ContainersView, LocalName } from '../types.ts';

export const LOCAL_ADDRESS: Record<LocalName, string> = { kafka: 'localhost:9092', redis: 'localhost:6379' };
export const LOCAL_LABEL: Record<LocalName, string> = { kafka: 'Kafka', redis: 'Redis' };
export const LOCAL_NAMES = Object.keys(LOCAL_ADDRESS) as LocalName[];

/** Runs one docker compose command and returns what it printed. */
export type Compose = (args: string[], signal?: AbortSignal) => Promise<string>;
export const composeFor = (file: string): Compose => async (args, signal) =>
  (await promisify(execFile)('docker', ['compose', '-f', file, ...args], { maxBuffer: 16 * 1024 * 1024, signal })).stdout;

type Failure = Error & { code?: unknown; stderr?: string };
const dockerIsOff = (e: Failure) => /docker API|docker daemon|docker\.sock|dockerDesktop/i.test(`${e.stderr ?? ''}${e.message}`);
function readable(error: unknown, name: LocalName): string {
  const e = error as Failure;
  const text = `${e.stderr ?? ''}`;
  if (e.code === 'ENOENT') return 'Docker is not installed.';
  if (dockerIsOff(e)) return 'Docker is not running. Open Docker Desktop, then try again.';
  if (/already allocated|already in use/i.test(text)) return `Port ${LOCAL_ADDRESS[name].split(':')[1]} is already in use by something else on this machine.`;
  return text.trim().split('\n').at(-1) || e.message;
}

/** The local Kafka and Redis. They stop with the dashboard. Emits 'change'. */
export class LocalContainers extends EventEmitter<{ change: [] }> {
  #compose: Compose;
  #starts = new Map<LocalName, Promise<void>>();
  #errors = new Map<LocalName, string>();
  #running = new Map<LocalName, 'starting' | 'running'>();
  #docker: ContainersView['docker'] = 'off';
  #closing = new AbortController();

  constructor(compose: Compose) { super(); this.#compose = compose; }

  view(): ContainersView {
    const one = (name: LocalName) => {
      const status = this.#starts.has(name) ? 'starting' : this.#running.get(name) ?? 'stopped';
      return { status, address: LOCAL_ADDRESS[name], ...(status === 'stopped' && this.#errors.has(name) ? { error: this.#errors.get(name)! } : {}) } as const;
    };
    return { docker: this.#docker, kafka: one('kafka'), redis: one('redis') };
  }

  async refresh(): Promise<void> {
    const before = JSON.stringify(this.view());
    try {
      const text = (await this.#compose(['ps', '-a', '--format', 'json'])).trim();
      // Older versions print one list, newer ones a line for each container.
      const list = (text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter(Boolean).map((l) => JSON.parse(l))) as { Service: string; State: string; Health?: string }[];
      this.#docker = 'ready';
      this.#running = new Map(list.filter((c) => c.State === 'running').map((c) => [c.Service as LocalName, c.Health === 'starting' ? 'starting' : 'running']));
    } catch (error) {
      this.#docker = (error as Failure).code === 'ENOENT' ? 'missing' : 'off';
      this.#running.clear();
    }
    if (JSON.stringify(this.view()) !== before) this.emit('change');
  }

  /** Resolves once it accepts connections. The first time, Docker downloads it. */
  ensure(name: LocalName): Promise<void> {
    const current = this.#starts.get(name);
    if (current) return current;
    if (this.#closing.signal.aborted) return Promise.reject(new Error('The dashboard is closing.'));
    this.#errors.delete(name);
    const start = this.#compose(['up', '-d', '--wait', '--wait-timeout', '120', name], this.#closing.signal).then(() => {}, (error) => {
      const message = readable(error, name);
      this.#errors.set(name, message);
      throw new Error(`Local ${LOCAL_LABEL[name]} could not start. ${message}`);
    }).finally(async () => {
      this.#starts.delete(name);
      await this.refresh();
      this.emit('change');
    });
    this.#starts.set(name, start);
    this.emit('change');
    return start;
  }

  /** Stops both and accepts no new starts. Trouble with Docker must not keep the dashboard open. */
  async close(): Promise<void> {
    this.#closing.abort();
    const interrupted = this.#starts.size > 0;
    await Promise.allSettled(this.#starts.values());
    await this.refresh();
    if (interrupted || this.#running.size) await this.#compose(['stop']).catch((error: Error) => console.error(`Local Kafka and Redis could not be stopped: ${error.message}`));
  }

  async stop(name: LocalName): Promise<void> {
    await this.#compose(['stop', name]).catch((error) => { this.#errors.set(name, readable(error, name)); });
    await this.refresh();
    this.emit('change');
  }
}
