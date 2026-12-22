import { expect, test } from 'vitest';
import type { DashboardConfig } from '../types.ts';
import { setup } from './fixtures/setup.ts';

const login = { SPRING_DATASOURCE_URL: 'jdbc:mysql://p', SPRING_DATASOURCE_USERNAME: 'u', SPRING_DATASOURCE_PASSWORD: 'p' };
const fill = (c: DashboardConfig) => { c.environments = { qa2: { SPRING_REDIS_HOST: 'qa-redis' }, staging: { SPRING_REDIS_HOST: 'st-redis', SPRING_DATASOURCE_URL: 'st-db' }, prod: { ...login } }; };

test('each service gets the values of its own environment; QA2 unless chosen', async () => {
  const t = await setup({ a: { '': {} }, b: { '': {} } });
  await t.store.update((c) => { fill(c); c.services.b!.environment = 'staging'; });
  await t.o.start('a'); await t.o.start('b'); await t.reach('a', 'Healthy'); await t.reach('b', 'Healthy');
  expect([(await t.env('a')).env.SPRING_REDIS_HOST, (await t.env('b')).env.SPRING_REDIS_HOST]).toEqual(['qa-redis', 'st-redis']);
  expect([t.view('a').runsOn, t.view('b').runsOn]).toEqual(['qa2', 'staging']);
  await t.store.update((c) => { c.services.a!.environment = 'staging'; });
  expect(t.view('a')).toMatchObject({ runsOn: 'qa2', restartNeeded: true });
  expect(t.view('b').restartNeeded).toBe(false);
});
test('prod needs the typed word, and a refused restart leaves the service running', async () => {
  const t = await setup({ a: { '': {} } });
  await t.store.update(fill);
  await t.o.start('a'); await t.reach('a', 'Healthy');
  await t.store.update((c) => { c.services.a!.environment = 'prod'; });
  await expect(t.o.restart('a')).rejects.toMatchObject({ code: 'CONFIRM_PROD' });
  await expect(t.o.restart('a', { confirm: 'prod' })).rejects.toMatchObject({ code: 'CONFIRM_PROD' });
  expect(t.view('a')).toMatchObject({ status: 'Healthy', runsOn: 'qa2' });
  await t.o.restart('a', { confirm: 'PROD' }); await t.reach('a', 'Healthy');
  expect((await t.env('a')).env).toMatchObject({ SPRING_DATASOURCE_URL: 'jdbc:mysql://p', SPRING_REDIS_HOST: 'st-redis' });
});
test('prod refuses what is not ready or not safe, even with the word', async () => {
  const t = await setup({ a: { '': { uses: 'messaging' } }, m: { '': { migrates: 'yes' } as never } });
  const start = (id: string) => t.o.start(id, { confirm: 'PROD' });
  await t.store.update((c) => { for (const s of Object.values(c.services)) s.environment = 'prod'; });
  await expect(start('a')).rejects.toThrow(/Enter the database URL, username and password for Prod/);
  await t.store.update(fill);
  await expect(start('a')).rejects.toThrow(/Prod uses the Kafka of Staging/);
  await expect(start('m')).rejects.toThrow('It only migrates data.');
  await t.store.update((c) => { c.local.kafka = true; c.services.a!.commandOverride = 'run'; });
  await expect(start('a')).rejects.toThrow(/custom start command/);
  expect(t.view('a').status).toBe('Stopped');
});
