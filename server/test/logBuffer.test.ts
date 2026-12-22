import { expect, test } from 'vitest';
import { LogBuffer } from '../core/logBuffer.ts';

const lines = (b: LogBuffer) => b.since(0).map((e) => e.line);
const levels = (b: LogBuffer) => b.since(0).map((e) => e.level);

test('a line split over chunks is one entry, and an unfinished line waits for flush', () => {
  const b = new LogBuffer();
  b.write('stdout', Buffer.from('hel'));
  expect(lines(b)).toEqual([]);
  b.write('stdout', Buffer.from('lo\r\nnext\nlast'));
  expect(lines(b)).toEqual(['hello', 'next']);
  b.flush(); b.flush();
  expect(lines(b)).toEqual(['hello', 'next', 'last']);
});
test('a character split between chunks stays intact', () => {
  const b = new LogBuffer(); const bytes = Buffer.from('né 日本\n');
  for (const byte of bytes) b.write('stdout', Buffer.from([byte]));
  expect(lines(b)).toEqual(['né 日本']);
});
test('stdout and stderr parts do not mix', () => {
  const b = new LogBuffer();
  b.write('stdout', Buffer.from('out')); b.write('stderr', Buffer.from('err\n')); b.write('stdout', Buffer.from('put\n'));
  expect(b.since(0).map((e) => [e.stream, e.line])).toEqual([['stderr', 'err'], ['stdout', 'output']]);
});
test('levels: colours ignored, first word wins, continuation lines inherit', () => {
  const b = new LogBuffer();
  b.write('stdout', Buffer.from([
    'banner', '2026-12-22 10:00 \x1b[33m WARN\x1b[0;39m 1 --- INFO was expected', '2026-12-22 ERROR 1 --- failed', 'java.lang.IllegalStateException: x',
    '\tat com.x.INFO.run(A.kt)', '2026-12-22 INFO ok', '{"level":"DEBUG","m":"x"}', '',
  ].join('\n')));
  expect(levels(b)).toEqual([null, 'WARN', 'ERROR', 'ERROR', 'ERROR', 'INFO', 'DEBUG']);
  expect(lines(b)[1]).toContain('\x1b[33m');
});
test('system lines have no level and do not affect the lines after them', () => {
  const b = new LogBuffer();
  b.write('stdout', Buffer.from('ERROR x\n')); b.system('note'); b.write('stdout', Buffer.from(' trace\n'));
  expect(levels(b)).toEqual(['ERROR', null, 'ERROR']);
});
test('the oldest line is dropped at 10,000, and since() returns newer ones only', () => {
  const b = new LogBuffer();
  b.write('stdout', Buffer.from(Array.from({ length: 10_001 }, (_, i) => `${i}\n`).join('')));
  const all = b.since(0);
  expect([all.length, all[0]!.line, all.at(-1)!.line]).toEqual([10_000, '1', '10000']);
  expect(b.since(all.at(-2)!.seq).map((e) => e.line)).toEqual(['10000']);
});
test('a very long line is cut into pieces, with or without its end', () => {
  const b = new LogBuffer();
  b.write('stdout', Buffer.from('x'.repeat(40_000)));
  expect(lines(b).map((l) => l.length)).toEqual([16_384, 16_384]);
  b.write('stdout', Buffer.from('\n'));
  expect(lines(b).join('')).toHaveLength(40_000);
});
test('clear empties the buffer but numbering continues', () => {
  const b = new LogBuffer(); const events: string[] = [];
  b.on('entry', () => events.push('entry')).on('clear', () => events.push('clear'));
  b.system('a'); b.clear(); b.system('b');
  expect(b.since(0).map((e) => [e.seq, e.line])).toEqual([[2, 'b']]);
  expect(events).toEqual(['entry', 'clear', 'entry']);
});
