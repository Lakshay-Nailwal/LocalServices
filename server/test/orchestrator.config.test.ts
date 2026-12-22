import path from 'node:path';
import { expect, test } from 'vitest';
import { setup } from './fixtures/setup.ts';
import { tree } from './helpers.ts';

test('precedence: global, mapping, service, assigned port', async () => {
  const t = await setup({ a: { '': {} }, b: { '': {} } });
  await t.store.update((c) => {
    c.globalEnv = { G: 'global', M: 'global', S: 'global', SERVER_PORT: '1' };
    c.envMappings = { M: 'b', S: 'b', GONE: 'missing' };
    c.services.a!.env = { S: 'service', SERVER_PORT: '2', MY_PASSWORD: 'hunter2' };
  });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  const { env } = await t.env('a');
  expect(env).toMatchObject({ G: 'global', M: `http://localhost:${t.view('b').config.port}`, S: 'service', SERVER_PORT: String(t.view('a').config.port), MY_PASSWORD: 'hunter2' });
  expect(env).not.toHaveProperty('GONE');
  expect(t.text('a')).toContain('BUILD_ONLY');
  expect(t.text('a')).not.toContain('hunter2');
});
test('a start command replaces every step', async () => {
  const t = await setup({ a: { '': {} } });
  const script = path.join(import.meta.dirname, 'fixtures/fakeService.mjs');
  await t.store.update((c) => { c.services.a!.commandOverride = `"${process.execPath}" "${script}"`; c.services.a!.env = { X: '1' }; });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  const e = await t.env('a');
  expect(e.cwd).toBe(path.join(t.root, 'a'));
  expect(e.env).toMatchObject({ X: '1', LOCAL_PROXY_PORT: expect.stringMatching(/^\d+$/) });
  expect(() => t.builds()).toThrow();
});
test('restart needed appears when an effective setting changes, and clears when it is changed back', async () => {
  const t = await setup({ a: { '': {} }, b: { '': {} } });
  await t.store.update((c) => { c.envMappings = { M: 'b' }; });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  expect(t.view('a').restartNeeded).toBe(false);
  const port = t.view('b').config.port;
  await t.store.update((c) => { c.services.b!.port = 20_001; });
  expect(t.view('a').restartNeeded).toBe(true);
  await t.store.update((c) => { c.services.b!.port = port; c.services.a!.selected = true; });
  expect(t.view('a').restartNeeded).toBe(false);
});
test('calls reach a running service, and a blocked call is logged by its caller', async () => {
  const t = await setup({ a: { '': { args: 'host=b' } }, b: { '': {} } });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  expect(await t.get('a', '/call')).toBe('502');
  expect(t.text('a')).toMatch(/Call blocked: GET http:\/\/b\/env - b is not running/);
  await t.o.start('b'); await t.reach('b', 'Healthy');
  expect(await t.get('a', '/call')).toBe('200');
});
test('targets follow the saved settings', async () => {
  const t = await setup({ a: { '': {} } });
  await t.store.update((c) => { c.globalEnv = { DB: 'here' }; });
  await t.o.refresh();
  expect(t.view('a').targets).toEqual([{ label: 'Database', value: 'here', source: 'global' }]);
});
test('a running service whose folder is gone from the scan stays listed', async () => {
  const t = await setup({ a: { '': {} } });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  const other = tree({ 'z/fake.json': '{"":{}}' });
  await t.store.update((c) => { c.rootDir = other; });
  await t.o.rescan();
  expect(t.o.views().map((v) => v.service.id)).toEqual(['a', 'z']);
  await t.o.stop('a');
  await t.o.rescan();
  expect(t.o.views().map((v) => v.service.id)).toEqual(['z']);
});
test('the dashboard keeps its own variables to itself', async () => {
  process.env.DASHBOARD_TEST = '1'; process.env.npm_test_x = '1';
  const t = await setup({ a: { '': {} } });
  await t.o.start('a'); await t.reach('a', 'Healthy');
  const { env } = await t.env('a');
  expect(env).not.toHaveProperty('DASHBOARD_TEST');
  expect(env).not.toHaveProperty('npm_test_x');
});
