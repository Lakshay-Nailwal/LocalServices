import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ConfigError, ConfigStore, isSecretKey, MASK, maskConfig, unmaskInto } from '../core/config.ts';
import type { ServiceConfig } from '../types.ts';

let dir: string, file: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'config-')); file = path.join(dir, 'config.json'); });
afterEach(() => rm(dir, { recursive: true, force: true }));
const service = (port: number, extra: Partial<ServiceConfig> = {}): ServiceConfig =>
  ({ port, selected: false, settings: {}, env: {}, properties: {}, ...extra });

describe('ConfigStore', () => {
  test('a missing file gives empty defaults', async () => {
    const store = await ConfigStore.open(file);
    expect(store.get()).toEqual({ version: 1, rootDir: null, globalEnv: {}, environments: { qa2: {}, staging: {}, prod: {} }, local: { kafka: false, redis: false }, hostRoutes: {}, envMappings: {}, services: {} });
    expect(store.recoveredFrom).toBeNull();
  });
  test('saves are readable by the owner only and survive a reopen', async () => {
    const store = await ConfigStore.open(file);
    await store.update((c) => { c.rootDir = '/x'; });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await ConfigStore.open(file)).get().rootDir).toBe('/x');
  });
  test('concurrent updates all persist and leave no temp files', async () => {
    const store = await ConfigStore.open(file);
    await Promise.all(Array.from({ length: 10 }, (_, i) => store.update((c) => { c.globalEnv[`V${i}`] = String(i); })));
    expect(Object.keys((await ConfigStore.open(file)).get().globalEnv)).toHaveLength(10);
    expect(await readdir(dir)).toEqual(['config.json']);
  });
  test('a rejected update changes nothing, and later updates still work', async () => {
    const store = await ConfigStore.open(file);
    await store.update((c) => { c.services = { a: service(8081), b: service(8082) }; });
    const before = await readFile(file, 'utf8');
    await expect(store.update((c) => { c.services.b!.port = 8081; })).rejects.toThrow(/8081.*a.*b/);
    expect(store.get().services.b!.port).toBe(8082);
    expect(await readFile(file, 'utf8')).toBe(before);
    await store.update((c) => { c.services.b!.port = 8090; });
    expect(store.get().services.b!.port).toBe(8090);
  });
  test.each([80, 65536, 8081.5, NaN])('port %s is rejected', async (port) => {
    const store = await ConfigStore.open(file);
    await expect(store.update((c) => { c.services.a = service(port); })).rejects.toBeInstanceOf(ConfigError);
  });
  test.each([
    ['a blank variable', (c: any) => { c.globalEnv[''] = 'x'; }],
    ['a variable containing =', (c: any) => { c.globalEnv['A=B'] = 'x'; }],
    ['a property with a space', (c: any) => { c.services.a = service(8081, { properties: { 'a b': 'x' } }); }],
    ['a route URL that is not http', (c: any) => { c.hostRoutes.x = { url: 'ftp://x' }; }],
    ['an address among the variables', (c: any) => { c.globalEnv.SPRING_REDIS_HOST = 'x'; }],
    ['Kafka for Prod', (c: any) => { c.environments.prod.SPRING_KAFKA_BOOTSTRAP_SERVERS = 'x'; }],
    ['an unknown environment', (c: any) => { c.services.a = service(8081, { environment: 'live' as never }); }],
    ['a value that is not text', (c: any) => { c.globalEnv.A = 5; }],
  ])('%s is rejected', async (_name, change) => {
    const store = await ConfigStore.open(file);
    await expect(store.update(change)).rejects.toBeInstanceOf(ConfigError);
  });
  test('the returned config cannot be used to change the store', async () => {
    const store = await ConfigStore.open(file);
    store.get().globalEnv.X = '1';
    expect(store.get().globalEnv).toEqual({});
  });
  test.each(['{ broken', '[]', '{"version":1,"services":{"a":{"port":"x"}}}'])('an unusable file is kept as a backup: %s', async (text) => {
    await writeFile(file, text);
    const store = await ConfigStore.open(file);
    expect(store.recoveredFrom).toMatch(/config\.json\.corrupt-/);
    expect(await readFile(store.recoveredFrom!, 'utf8')).toBe(text);
    expect(store.get().services).toEqual({});
  });
});

describe('masking', () => {
  test('knows which names are secret', () => {
    for (const k of ['SPRING_DATASOURCE_PASSWORD', 'spring.master-datasource.hikari.password', 'AWS_SECRET_ACCESS_KEY', 'API_KEY', 'auth.token']) expect(isSecretKey(k), k).toBe(true);
    for (const k of ['SPRING_DATASOURCE_USERNAME', 'spring.datasource.url', 'KEYCLOAK_HOST']) expect(isSecretKey(k), k).toBe(false);
  });
  test('hides secrets everywhere and leaves the original alone', async () => {
    const store = await ConfigStore.open(file);
    const saved = await store.update((c) => {
      c.environments.prod = { SPRING_DATASOURCE_PASSWORD: 'hunter2', SPRING_DATASOURCE_USERNAME: 'bob' };
      c.globalEnv = { A_PASSWORD: 'hunter2', DB: 'jdbc:mysql://bob:hunter2@h/db?password=hunter2&x=1' };
      c.hostRoutes.x = { url: 'https://bob:hunter2@host/' };
      c.services.a = service(8081, { env: { TOKEN: 'hunter2' }, properties: { 'a.password': 'hunter2' }, settings: { args: '-Dkey.password=hunter2 -Dx=1' }, commandOverride: 'run --password=hunter2' });
    });
    const masked = maskConfig(saved);
    expect(JSON.stringify(masked)).not.toContain('hunter2');
    expect(masked.globalEnv).toMatchObject({ DB: `jdbc:mysql://bob:${MASK}@h/db?password=${MASK}&x=1` });
    expect(masked.services.a!.settings.args).toBe(`-Dkey.password=${MASK} -Dx=1`);
    expect(masked.environments.prod).toEqual({ SPRING_DATASOURCE_PASSWORD: MASK, SPRING_DATASOURCE_USERNAME: 'bob' });
    expect(saved.environments.prod.SPRING_DATASOURCE_PASSWORD).toBe('hunter2');
  });
  test('sending the mask back keeps the saved value', () => {
    const saved = { P_PASSWORD: 'old', URL: 'x://u:old@h', KEEP: '1' };
    expect(unmaskInto({ P_PASSWORD: MASK, URL: `x://u:${MASK}@h` }, saved)).toEqual({ P_PASSWORD: 'old', URL: 'x://u:old@h' });
    expect(unmaskInto({ P_PASSWORD: 'new' }, saved)).toEqual({ P_PASSWORD: 'new' });
  });
  test('a half-edited masked value is refused, not saved as dots', () => {
    expect(() => unmaskInto({ URL: `x://other:${MASK}@h` }, { URL: 'x://u:old@h' })).toThrow(ConfigError);
    expect(() => unmaskInto({ NEW_PASSWORD: MASK }, {})).toThrow(ConfigError);
  });
});

test('the example settings file loads as it is, and holds only placeholders', async () => {
  const text = await readFile(new URL('../../config.example.json', import.meta.url), 'utf8');
  await writeFile(file, text);
  const store = await ConfigStore.open(file);
  expect(store.recoveredFrom).toBeNull();
  expect(store.get()).toEqual(JSON.parse(text));
  for (const value of Object.values(store.get().environments).flatMap((e) => Object.values(e))) expect(value).toContain('your-');
});

test('addresses saved before there were environments become QA2, and nothing is lost', async () => {
  await writeFile(file, JSON.stringify({ version: 1, rootDir: '/r', globalEnv: { SPRING_DATASOURCE_PASSWORD: 'p', SPRING_KAFKA_BOOTSTRAP_SERVERS: 'k:1', MINE: '1' } }));
  const store = await ConfigStore.open(file);
  expect(store.recoveredFrom).toBeNull();
  expect(store.get()).toMatchObject({ rootDir: '/r', globalEnv: { MINE: '1' }, environments: { qa2: { SPRING_DATASOURCE_PASSWORD: 'p', SPRING_KAFKA_BOOTSTRAP_SERVERS: 'k:1' }, staging: {}, prod: {} } });
  expect(Object.keys(store.get().globalEnv)).toEqual(['MINE']);
});
