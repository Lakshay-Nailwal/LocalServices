import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { LogBuffer } from '../core/logBuffer.ts';
import { launch, SurvivorStore } from '../core/processes.ts';
import { alive, freePort, tree, until } from './helpers.ts';

const fake = path.join(import.meta.dirname, 'fixtures/fakeService.mjs');
const run = (args: string[], log = new LogBuffer()) => ({ log, p: launch({ command: process.execPath, args: [fake, ...args], cwd: import.meta.dirname }, process.env, log) });
const pidIn = (log: LogBuffer, word: string) => until(`${word} pid`, () => Number(new RegExp(`${word} pid=(\\d+)`).exec(log.since(0).map((e) => e.line).join('\n'))?.[1]));

describe('launch', () => {
  test('output reaches the log and the exit code is reported', async () => {
    const { p, log } = run(['noListen=1', 'exit=3']);
    expect(await p.exited).toBe(3);
    expect(log.since(0)[0]!.line).toContain('INFO fake pid=');
  });
  test('stop ends a grandchild even after its parent has exited', async () => {
    const child = await freePort();
    const { p, log } = run(['noListen=1', `child=${child}`, 'exit=0', 'after=300']);
    const pid = await pidIn(log, 'child');
    await p.exited;
    expect(alive(pid)).toBe(true);
    await p.stop(2000);
    expect(alive(pid)).toBe(false);
  });
  test('a process that ignores the polite signal is forced', async () => {
    const { p, log } = run([`port=${await freePort()}`, 'ignoreTerm=1']);
    const pid = await pidIn(log, 'fake');
    await until('listening', () => alive(pid));
    await new Promise((r) => setTimeout(r, 200));
    const started = Date.now();
    await p.stop(300);
    expect(alive(pid)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(await p.exited).toBeNull();
  });
  test.each([['missing command', '/no/such/program', '.'], ['missing folder', process.execPath, '/no/such/folder']])('%s is reported, not thrown', async (_n, command, cwd) => {
    const log = new LogBuffer();
    const p = launch({ command, args: [], cwd }, process.env, log);
    expect(await p.exited).toBe(127);
    expect(log.since(0).at(-1)!.line).toMatch(/Could not start/);
    await p.stop(100);
  });
  test('shell commands work', async () => {
    const log = new LogBuffer();
    expect(await launch({ command: 'echo one && echo two', args: [], cwd: '.', shell: true }, process.env, log).exited).toBe(0);
    expect(log.since(0).map((e) => e.line)).toEqual(['one', 'two']);
  });
});

describe('SurvivorStore', () => {
  test('lists a process that outlived the dashboard, and can stop it', async () => {
    const file = path.join(tree({}), 'run/processes.json');
    const { p, log } = run([`port=${await freePort()}`]);
    await pidIn(log, 'fake');
    await new SurvivorStore(file).add('svc', p.pid);
    const next = new SurvivorStore(file);
    expect(await next.findSurvivors()).toEqual([{ serviceId: 'svc', pid: p.pid }]);
    await next.stopSurvivor(p.pid);
    expect(alive(p.pid)).toBe(false);
    expect(await next.findSurvivors()).toEqual([]);
  });
  test('a reused pid with another start time is not listed and not stopped', async () => {
    const file = path.join(tree({}), 'processes.json');
    const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    await new SurvivorStore(file).add('svc', other.pid!);
    writeFileSync(file, readFileSync(file, 'utf8').replace(/"startedAt":\s*"[^"]*"/, '"startedAt":"Mon Jan  1 00:00:00 2024"'));
    const next = new SurvivorStore(file);
    expect(await next.findSurvivors()).toEqual([]);
    await expect(next.stopSurvivor(other.pid!)).rejects.toThrow();
    expect(alive(other.pid!)).toBe(true);
    other.kill();
  });
  test('a damaged record file is ignored', async () => {
    const dir = tree({ 'processes.json': '{oops' });
    expect(await new SurvivorStore(path.join(dir, 'processes.json')).findSurvivors()).toEqual([]);
  });
});
