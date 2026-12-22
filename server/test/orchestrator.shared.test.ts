import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, onTestFinished, test } from 'vitest';
import { fakeRunner } from './fixtures/fakeRunner.ts';
import { setup } from './fixtures/setup.ts';

test('a stopped service is replaced by its shared copy, a running one is not, and Prod never is', async () => {
  const away = http.createServer((q, r) => { if (q.url!.endsWith('/page')) r.setHeader('content-type', 'text/html'); r.end(`shared ${q.url} host=${q.headers.host}`); }).listen(0, '127.0.0.1');
  await new Promise((ok) => away.once('listening', ok));
  onTestFinished(() => void away.close());
  const at = `http://127.0.0.1:${(away.address() as AddressInfo).port}/api`;
  const plain = fakeRunner.detect;
  fakeRunner.detect = async (dir) => (await plain(dir)).map((s) => ({ ...s, gatewayPaths: [`/api/${s.id}`] }));
  fakeRunner.gateway = async () => ({ prefix: '/api', shared: { qa2: at, staging: `${at}/st` } });
  onTestFinished(() => { fakeRunner.detect = plain; delete fakeRunner.gateway; });

  const t = await setup({ a: { '': {} }, b: { '': {} } });
  await t.o.start('a');
  await t.reach('a', 'Healthy');
  const proxy = Number(/proxy=(\d+)/.exec(t.text('a'))![1]);
  const call = (path = '/x?y=1') => new Promise<string>((ok) => http.get({ host: '127.0.0.1', port: proxy, path: `http://b${path}`, agent: false }, (r) => { let s = ''; r.on('data', (d) => { s += d; }).on('end', () => ok(s)); }));
  expect(await call()).toMatch(/^shared \/api\/b\/x\?y=1 host=127/);
  expect(await call('/page')).toMatch(/has no copy of it/);
  await t.store.update((c) => { c.services.b!.environment = 'staging'; });
  expect(await call()).toMatch(/^shared \/api\/st\/b\/x\?y=1/);
  await t.store.update((c) => { c.services.b!.environment = 'prod'; });
  expect(await call()).toMatch(/b is not running/);
  await t.store.update((c) => { delete c.services.b!.environment; });
  await t.o.start('b');
  await t.reach('b', 'Healthy');
  expect(await call()).not.toMatch(/^shared/);
});
