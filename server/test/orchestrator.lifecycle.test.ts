import http from 'node:http';
import { expect, onTestFinished, test } from 'vitest';
import { StartError } from '../core/orchestrator.ts';
import { setup } from './fixtures/setup.ts';
import { alive, freePort, until } from './helpers.ts';

test('building, booting, healthy, stopped, in that order', async () => {
  const t = await setup({ a: { '': { args: 'delay=150' } } });
  const seen: string[] = [];
  t.o.on('change', () => { const v = t.view('a'); const s = [v.status, v.phase].filter(Boolean).join(' '); if (seen.at(-1) !== s) seen.push(s); });
  await t.o.start('a');
  await t.reach('a', 'Healthy');
  const { pid } = await t.env('a');
  await t.o.stop('a');
  expect(alive(pid)).toBe(false);
  expect(seen).toEqual(['Starting building', 'Starting booting', 'Healthy', 'Stopped']);
});
test('a failed build is a crash and nothing is run', async () => {
  const t = await setup({ a: { '': { build: 'fail' } } });
  await t.o.start('a');
  await t.reach('a', 'Crashed');
  expect(t.view('a')).toMatchObject({ detail: 'Build failed (exit code 1)', exitCode: 1 });
  expect(t.text('a')).not.toContain('fake pid');
});
test('an unexpected exit is a crash, and it can be started again', async () => {
  const t = await setup({ a: { '': { args: 'exit=7 after=400' } } });
  await t.o.start('a');
  await t.reach('a', 'Healthy');
  await t.reach('a', 'Crashed');
  expect(t.view('a')).toMatchObject({ exitCode: 7, detail: 'Exited with code 7' });
  await t.o.start('a');
  await t.reach('a', 'Healthy');
});
test('a crash also ends the processes it left behind', async () => {
  const child = await freePort();
  const t = await setup({ a: { '': { args: `child=${child} exit=1 after=500` } } });
  await t.o.start('a');
  const pid = await until('child', () => Number(/child pid=(\d+)/.exec(t.text('a'))?.[1]));
  await t.reach('a', 'Crashed');
  expect(alive(pid)).toBe(false);
});
test('a taken port is refused with the holder, and nothing starts', async () => {
  const t = await setup({ a: { '': {} } });
  const server = http.createServer().listen(t.view('a').config.port, '127.0.0.1');
  onTestFinished(() => void server.close());
  await new Promise((r) => server.once('listening', r));
  const error = await t.o.start('a').catch((e) => e);
  expect(error).toBeInstanceOf(StartError);
  expect(error.code).toBe('PORT_IN_USE');
  expect(error.message).toContain(String(t.view('a').config.port));
  expect(error.message).toContain(String(process.pid));
  expect(t.view('a').status).toBe('Stopped');
  expect(() => t.builds()).toThrow();
});
test('an unknown service is refused', async () => {
  const t = await setup({});
  await expect(t.o.start('zz')).rejects.toMatchObject({ code: 'UNKNOWN_SERVICE' });
});
test('two starts at once launch one process', async () => {
  const t = await setup({ a: { '': {} } });
  await Promise.all([t.o.start('a'), t.o.start('a')]);
  await t.reach('a', 'Healthy');
  await t.o.start('a');
  expect(t.builds()).toEqual(['start a', 'end a']);
  expect(t.text('a').match(/fake pid/g)).toHaveLength(1);
});
test('the log says when the service is ready, once', async () => {
  const t = await setup({ a: { '': {} } });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  expect(t.text('a').match(/a loaded successfully in \d+s\. Open http:\/\/localhost:\d+/g)).toHaveLength(1);
});
