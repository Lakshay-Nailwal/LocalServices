import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, onTestFinished, test } from 'vitest';
import { probe } from '../core/health.ts';
import { freePort } from './helpers.ts';

async function serve(handler: http.RequestListener) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  return (server.address() as AddressInfo).port;
}
test.each([200, 401, 403, 404, 302])('%i counts as healthy', async (status) => {
  expect(await probe(await serve((_q, r) => r.writeHead(status).end()), '/health')).toBe('healthy');
});
test('503 waits and names the parts that are down', async () => {
  const port = await serve((_q, r) => r.writeHead(503).end('{"status":"DOWN","components":{"db":{"status":"DOWN"},"ping":{"status":"UP"}}}'));
  expect(await probe(port, '/health')).toEqual({ waiting: 'Health check answers 503 (down: db)' });
});
test('503 without details still waits', async () => {
  expect(await probe(await serve((_q, r) => r.writeHead(503).end('nope')), '/health')).toEqual({ waiting: 'Health check answers 503' });
});
test('a closed port waits', async () => {
  expect(await probe(await freePort(), '/health')).toEqual({ waiting: 'Port is not open yet' });
  expect(await probe(await freePort(), null)).toEqual({ waiting: 'Port is not open yet' });
});
test('an endpoint that never answers is given up on', async () => {
  const started = Date.now();
  expect(await probe(await serve(() => {}), '/health', { answerMs: 200 })).toEqual({ waiting: 'Health check did not answer' });
  expect(Date.now() - started).toBeLessThan(1500);
});
test('a slow answer counts, and stopping does not wait for it', async () => {
  const port = await serve((_q, r) => { setTimeout(() => r.end('{"status":"UP"}'), 2200); });
  expect(await probe(port, '/health')).toBe('healthy');
  const started = Date.now();
  await probe(port, '/health', { signal: AbortSignal.timeout(100) });
  expect(Date.now() - started).toBeLessThan(1000);
});
test('without a path an open port is enough', async () => {
  expect(await probe(await serve(() => {}), null)).toBe('healthy');
});
