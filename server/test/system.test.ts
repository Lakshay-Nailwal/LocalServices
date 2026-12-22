import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { LogBuffer } from '../core/logBuffer.ts';
import { launch } from '../core/processes.ts';
import { availableMemoryMb, gitBranch, groupMemoryMb, parseGroupMemory, parseVmStat } from '../core/system.ts';
import { freePort, tree, until } from './helpers.ts';

test('memory of a group is summed', () => {
  const sums = parseGroupMemory('  10  2048\n  10  1024\n  11  4096\n', [10, 12]);
  expect([...sums]).toEqual([[10, 3]]);
});
test.skipIf(process.platform === 'win32')('a real process and its child are measured together', async () => {
  const log = new LogBuffer();
  const p = launch({ command: process.execPath, args: [path.join(import.meta.dirname, 'fixtures/fakeService.mjs'), 'noListen=1', `child=${await freePort()}`], cwd: '.' }, process.env, log);
  await until('child', () => log.since(0).filter((e) => e.line.includes('fake pid')).length === 2);
  expect((await groupMemoryMb([p.pid])).get(p.pid)).toBeGreaterThan(40);
  await p.stop(1000);
  expect((await groupMemoryMb([p.pid])).size).toBe(0);
});
test('available memory counts reclaimable pages', () => {
  expect(parseVmStat(`Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                               25600.
Pages active:                            999999.
Pages inactive:                           51200.
Pages speculative:                        12800.
Pages purgeable:                          12800.`)).toBe(400);
});
test('available memory is a sensible number', async () => {
  expect(await availableMemoryMb()).toBeGreaterThan(10);
});
test('branch names', async () => {
  const dir = tree({ 'r/a': '', 'plain/a': '' }); const repo = path.join(dir, 'r');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'SCS-1'); 
  expect(await gitBranch(repo)).toBe('SCS-1');
  git('add', '.'); git('commit', '-qm', 'x'); git('checkout', '-q', '--detach');
  expect(await gitBranch(repo)).toBe(git('rev-parse', '--short', 'HEAD'));
  expect(await gitBranch(path.join(dir, 'plain'))).toBeNull();
});
