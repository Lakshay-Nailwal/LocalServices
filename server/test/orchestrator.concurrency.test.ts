import { expect, test } from 'vitest';
import { setup } from './fixtures/setup.ts';
import { alive, until } from './helpers.ts';

test('stop cancels a running build and a queued one', async () => {
  const t = await setup({ r: { x: { build: '20000' }, y: { build: '20000' } } });
  await t.o.start('r:x'); await t.o.start('r:y');
  await until('first build', () => { try { return t.builds().length === 1; } catch { return false; } });
  const started = Date.now();
  await Promise.all([t.o.stop('r:x'), t.o.stop('r:y')]);
  expect(Date.now() - started).toBeLessThan(3000);
  expect([t.view('r:x').status, t.view('r:y').status]).toEqual(['Stopped', 'Stopped']);
  expect(t.builds()).toHaveLength(1);
});
test('stop then start at once ends with one healthy process', async () => {
  const t = await setup({ a: { '': {} } });
  await t.o.start('a');
  await t.reach('a', 'Healthy');
  const first = (await t.env('a')).pid;
  const stopping = t.o.stop('a');
  await t.o.start('a');
  await stopping;
  await t.reach('a', 'Healthy');
  expect((await t.env('a')).pid).not.toBe(first);
  expect(alive(first)).toBe(false);
});
test('start then stop at once ends stopped', async () => {
  const t = await setup({ a: { '': {} } });
  const starting = t.o.start('a');
  await t.o.stop('a');
  await starting;
  expect(t.view('a').status).toBe('Stopped');
  await new Promise((r) => setTimeout(r, 300));
  expect(t.view('a').status).toBe('Stopped');
});
test('restart gives a new process', async () => {
  const t = await setup({ a: { '': {} } });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  const { pid } = await t.env('a');
  await t.o.restart('a', { skipBuild: true });
  await t.reach('a', 'Healthy');
  expect((await t.env('a')).pid).not.toBe(pid);
  expect(t.builds()).toHaveLength(2);
});
test('builds: two at once, never two in one repo; six services run together', async () => {
  const b = { build: '250' };
  const t = await setup({ a: { x: b, y: b }, b: { '': b }, c: { '': b }, d: { '': b }, e: { '': b } });
  const ids = t.o.views().map((v) => v.service.id);
  await Promise.all(ids.map((id) => t.o.start(id)));
  for (const id of ids) await t.reach(id, 'Healthy');
  let now: string[] = []; let most = 0;
  for (const line of t.builds()) {
    const [what, name] = line.split(' ') as [string, string];
    now = what === 'start' ? [...now, name] : now.filter((n) => n !== name);
    most = Math.max(most, now.length);
    expect(now.filter((n) => n.startsWith('a:')).length).toBeLessThan(2);
  }
  expect(most).toBe(2);
  expect(t.o.views().filter((v) => v.status === 'Healthy')).toHaveLength(6);
  await t.o.stopAll();
  expect(t.o.views().every((v) => v.status === 'Stopped')).toBe(true);
});
test('a slow start is flagged but stays Starting, with the reason', async () => {
  const t = await setup({ a: { '': { args: 'status=503' } } }, { slowStartMs: 100 });
  await t.o.start('a');
  await until('slow', () => t.view('a').slowStart);
  await until('reason', () => t.view('a').detail?.includes('503'));
  expect(t.view('a').status).toBe('Starting');
});
