import type { ClientMessage, DashboardState, LogEntry, ServerMessage } from '../../server/types.ts';

const KEEP = 10_000;
/** Receives added lines, or null when everything shown must be dropped. */
type LogListener = (added: LogEntry[] | null) => void;
interface Log { entries: LogEntry[]; lastSeq: number }

/** The live connection. Reconnects by itself and continues each log where it stopped. */
export class DashboardClient {
  state: DashboardState | null = null;
  connected = false;
  #open: () => WebSocket;
  #socket: WebSocket | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #delay = 500;
  #closed = false;
  #logs = new Map<string, Log>();
  #listeners = new Set<() => void>();
  #logListeners = new Map<string, Set<LogListener>>();

  constructor(open = () => new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)) { this.#open = open; }

  connect(): void {
    const socket = this.#open();
    this.#socket = socket;
    socket.onmessage = (event: { data: string }) => this.#receive(JSON.parse(event.data));
    socket.onclose = () => {
      if (this.#socket !== socket || this.#closed) return;
      this.#socket = null;
      this.connected = false;
      this.#changed();
      this.#timer = setTimeout(() => this.connect(), this.#delay);
      this.#delay = Math.min(this.#delay * 2, 4000);
    };
  }

  close(): void { this.#closed = true; clearTimeout(this.#timer); this.#socket?.close(); }

  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }

  accept(state: DashboardState): void { this.state = state; this.#changed(); }

  follow(id: string): void {
    if (this.#logs.has(id)) return;
    this.#logs.set(id, { entries: [], lastSeq: 0 });
    if (this.connected) this.#send({ type: 'subscribe', serviceId: id, afterSeq: 0 });
  }

  unfollow(id: string): void {
    this.#logs.delete(id);
    if (this.connected) this.#send({ type: 'unsubscribe', serviceId: id });
  }

  entries(id: string): LogEntry[] { return this.#logs.get(id)?.entries ?? []; }

  onLogs(id: string, listener: LogListener): () => void {
    const set = this.#logListeners.get(id) ?? new Set();
    this.#logListeners.set(id, set.add(listener));
    return () => { set.delete(listener); };
  }

  #receive(message: ServerMessage): void {
    if (message.type === 'state') {
      const restarted = this.state !== null && this.state.serverId !== message.state.serverId;
      this.state = message.state;
      if (!this.connected) {
        this.connected = true;
        this.#delay = 500;
        for (const [id, log] of this.#logs) {
          if (restarted) { Object.assign(log, { entries: [], lastSeq: 0 }); this.#tell(id, null); }
          this.#send({ type: 'subscribe', serviceId: id, afterSeq: log.lastSeq });
        }
      }
      this.#changed();
      return;
    }
    const log = this.#logs.get(message.serviceId);
    if (!log) return;
    if (message.type === 'cleared') {
      log.entries = [];
      this.#tell(message.serviceId, null);
    } else {
      log.entries = [...log.entries, ...message.entries].slice(-KEEP);
      log.lastSeq = message.entries.at(-1)?.seq ?? log.lastSeq;
      this.#tell(message.serviceId, message.entries);
    }
  }

  #send(message: ClientMessage): void { this.#socket?.send(JSON.stringify(message)); }
  #tell(id: string, added: LogEntry[] | null): void { for (const l of this.#logListeners.get(id) ?? []) l(added); }
  #changed(): void { for (const l of this.#listeners) l(); }
}
