import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import type { LogEntry, LogLevel } from '../types.ts';

const MAX_LINE = 16_384;
const LEVEL = /\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|SEVERE)\b/;
const CONTINUES = /^(\s|Caused by:|Suppressed:|$)/;
const NAMES: Record<string, LogLevel> = { WARNING: 'WARN', FATAL: 'ERROR', SEVERE: 'ERROR' };

/** The last lines of one service. Emits 'entry' and 'clear'. */
export class LogBuffer extends EventEmitter<{ entry: [LogEntry]; clear: [] }> {
  #entries: LogEntry[] = [];
  #seq = 0;
  #level: LogLevel | null = null;
  #streams = {
    stdout: { decoder: new StringDecoder('utf8'), rest: '' },
    stderr: { decoder: new StringDecoder('utf8'), rest: '' },
  };
  #capacity: number;

  constructor(capacity = 10_000) { super(); this.#capacity = capacity; }

  write(stream: 'stdout' | 'stderr', chunk: Buffer): void {
    const s = this.#streams[stream];
    const parts = (s.rest + s.decoder.write(chunk)).split('\n');
    s.rest = parts.pop()!;
    for (const part of parts) this.#line(stream, part.endsWith('\r') ? part.slice(0, -1) : part);
    while (s.rest.length > MAX_LINE) {
      this.#line(stream, s.rest.slice(0, MAX_LINE));
      s.rest = s.rest.slice(MAX_LINE);
    }
  }

  system(line: string): void { this.#push('system', null, line); }

  flush(): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const s = this.#streams[stream];
      const last = s.rest + s.decoder.end();
      s.rest = '';
      if (last) this.#line(stream, last);
    }
  }

  get lastSeq(): number { return this.#seq; }

  since(seq: number): LogEntry[] {
    const kept = this.#entries.slice(-this.#capacity);
    return kept.slice(Math.max(0, seq - (kept[0]?.seq ?? 0) + 1));
  }

  clear(): void { this.#entries = []; this.emit('clear'); }

  #line(stream: 'stdout' | 'stderr', line: string): void {
    const plain = stripVTControlCharacters(line.slice(0, 400));
    const found = CONTINUES.test(plain) ? undefined : LEVEL.exec(plain.slice(0, 160))?.[1];
    if (found) this.#level = NAMES[found] ?? (found as LogLevel);
    for (let i = 0; i === 0 || i < line.length; i += MAX_LINE) this.#push(stream, this.#level, line.slice(i, i + MAX_LINE));
  }

  #push(stream: LogEntry['stream'], level: LogLevel | null, line: string): void {
    const entry = { seq: ++this.#seq, stream, level, line };
    this.#entries.push(entry);
    // Trimmed in blocks, since removing one item per line is slow.
    if (this.#entries.length > this.#capacity + 1000) this.#entries = this.#entries.slice(-this.#capacity);
    this.emit('entry', entry);
  }
}
