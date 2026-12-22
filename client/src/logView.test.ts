import { expect, test } from 'vitest';
import type { LogEntry, LogLevel } from '../../server/types.ts';
import { toTerminal, visible } from './logView.ts';
const e = (level: LogLevel | null, stream: LogEntry['stream'] = 'stdout', line = 'x'): LogEntry => ({ seq: 1, level, stream, line });
test('each filter shows its own level; ALL shows everything; system lines always show', () => {
  const all = [e('DEBUG'), e('INFO'), e('WARN'), e('ERROR'), e(null), e(null, 'system')];
  expect(visible(all, 'ALL')).toHaveLength(6);
  expect(visible(all, 'INFO')).toEqual([all[1], all[5]]);
  expect(visible(all, 'WARN')).toEqual([all[2], all[5]]);
  expect(visible(all, 'ERROR')).toEqual([all[3], all[5]]);
});
test('colours do not leak into the next line, and system lines stand out', () => {
  expect(toTerminal([e('INFO', 'stdout', '\x1b[31mred')])).toBe('\x1b[31mred\x1b[0m\r\n');
  expect(toTerminal([e(null, 'system', 'note')])).toBe('\x1b[36m» note\x1b[0m\r\n');
});
