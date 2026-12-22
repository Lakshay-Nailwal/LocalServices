import { expect, test, vi } from 'vitest';
import { setup } from './fixtures/setup.ts';

test('only what the service uses, and only when switched to local', async () => {
  const ensure = vi.fn(async () => {});
  const t = await setup({ a: { '': { uses: 'messaging' } }, b: { '': {} } }, {}, ensure);
  await t.o.start('a'); await t.reach('a', 'Healthy');
  expect(ensure).not.toHaveBeenCalled();
  await t.store.update((c) => { c.local = { kafka: true, redis: true }; });
  expect(t.view('a').restartNeeded).toBe(true);
  await t.o.restart('a'); await t.o.start('b');
  await t.reach('a', 'Healthy'); await t.reach('b', 'Healthy');
  expect(ensure.mock.calls).toEqual([['kafka']]);
});
test('a container that cannot start ends the run with its reason; a stop does not wait for it', async () => {
  const t = await setup({ a: { '': { uses: 'cache' } } }, {}, vi.fn().mockRejectedValueOnce(new Error('Docker is not running.')).mockReturnValue(new Promise(() => {})));
  await t.store.update((c) => { c.local.redis = true; });
  await t.o.start('a'); await t.reach('a', 'Crashed');
  expect(t.view('a').detail).toBe('Docker is not running.');
  await t.o.start('a');
  await vi.waitFor(() => expect(t.view('a').detail).toBe('Waiting for local Redis'));
  await t.o.stop('a');
  expect(t.view('a').status).toBe('Stopped');
});
