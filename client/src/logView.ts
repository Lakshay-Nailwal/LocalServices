import type { LogEntry } from '../../server/types.ts';

export const FILTERS = ['ALL', 'INFO', 'WARN', 'ERROR'] as const;
export type LevelFilter = (typeof FILTERS)[number];

/** Each filter shows exactly its own level. Notes from the dashboard itself always show. */
export function visible(entries: LogEntry[], filter: LevelFilter): LogEntry[] {
  return filter === 'ALL' ? entries : entries.filter((e) => e.level === filter || e.stream === 'system');
}

export function toTerminal(entries: LogEntry[]): string {
  return entries.map((e) => (e.stream === 'system' ? `\x1b[36m» ${e.line}\x1b[0m\r\n` : `${e.line}\x1b[0m\r\n`)).join('');
}
