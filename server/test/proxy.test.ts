import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { decideRoute, startProxy } from '../core/proxy.ts';
import type { HostRoute } from '../types.ts';

describe('decideRoute', () => {
  const routes: Record<string, HostRoute> = {
    'core-service': { serviceId: 'core-service' },
    hercules: { serviceId: 'hercules', url: 'https://staging.example.com/api/hercules' },
    'report-service': { serviceId: 'report-service' },
  };
  const decide = (host: string) => decideRoute(host, routes, (id) => (id === 'core-service' ? 8082 : null));

  test('a running mapped service goes to its port', () => {
    expect(decide('core-service')).toEqual({ kind: 'forward', target: new URL('http://127.0.0.1:8082/') });
  });
  test('host names ignore case', () => {
    expect(decide('Core-Service').kind).toBe('forward');
  });
  test('a stopped service uses its URL when one is set', () => {
    expect(decide('hercules')).toEqual({ kind: 'forward', target: new URL('https://staging.example.com/api/hercules') });
  });
  test.each(['report-service', 'pricing-service'])('%s is rejected by name', (host) => {
    const d = decide(host);
    expect(d.kind).toBe('reject');
    expect(d.kind === 'reject' && d.reason).toContain(host);
  });
  test.each(['api.example.com', '169.254.169.254', 'localhost', '[::1]'])('%s passes through', (host) => {
    expect(decide(host)).toEqual({ kind: 'passthrough' });
  });
  test('names inherited from Object are not routes', () => {
    expect(decide('constructor').kind).toBe('reject');
  });
});

describe('startProxy', () => {
  const closers: (() => unknown)[] = [];
  afterEach(async () => { for (const c of closers.splice(0)) await c(); });

  async function backend(handler: http.RequestListener) {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    closers.push(() => { server.closeAllConnections(); server.close(); });
    return (server.address() as AddressInfo).port;
  }
  async function proxy(routes: Record<string, HostRoute>, ports: Record<string, number>) {
    const rejects: string[] = [];
    const p = await startProxy({ getRoutes: () => routes, portOfRunning: (id) => ports[id] ?? null, onReject: (m) => rejects.push(m) });
    closers.push(() => p.close());
    return { port: p.port, rejects };
  }
  function call(proxyPort: number, url: string, opts: { method?: string; headers?: Record<string, string>; body?: Buffer } = {}) {
    return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxyPort, path: url, method: opts.method ?? 'GET',
        headers: { host: new URL(url).host, ...opts.headers }, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.end(opts.body);
    });
  }

  test('a DELETE body of unknown length arrives', async () => {
    const port = await backend((req, res) => { let text = ''; req.on('data', (c) => { text += c; }).on('end', () => res.end(text)); });
    const p = await proxy({ 'core-service': { serviceId: 'core' } }, { core: port });
    const reply = await call(p.port, 'http://core-service/x', { method: 'DELETE', headers: { 'transfer-encoding': 'chunked' }, body: Buffer.from('hello') });
    expect([reply.status, String(reply.body)]).toEqual([200, 'hello']);
  });
  test('method, path, query, headers and a 5 MB body arrive unchanged', async () => {
    const seen: { method?: string; url?: string; headers?: http.IncomingHttpHeaders; body?: Buffer } = {};
    const port = await backend((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c)).on('end', () => {
        Object.assign(seen, { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
        res.writeHead(201, { 'x-reply': 'yes' }).end('done');
      });
    });
    const p = await proxy({ 'core-service': { serviceId: 'core' } }, { core: port });
    const body = randomBytes(5 * 1024 * 1024);
    const res = await call(p.port, 'http://core-service/a%20b/c?x=1&y=%2F', { method: 'PATCH', headers: { 'x-tenant': 'th001', 'proxy-connection': 'keep-alive' }, body });
    expect(res).toMatchObject({ status: 201, headers: { 'x-reply': 'yes' } });
    expect(res.body.toString()).toBe('done');
    expect(seen).toMatchObject({ method: 'PATCH', url: '/a%20b/c?x=1&y=%2F', headers: { 'x-tenant': 'th001', host: 'core-service' } });
    expect(seen.headers).not.toHaveProperty('proxy-connection');
    expect(seen.body!.equals(body)).toBe(true);
  });

  test('a URL route keeps its path prefix and sends its own host', async () => {
    let seen = '';
    const port = await backend((req, res) => { seen = `${req.headers.host} ${req.url}`; res.end(); });
    const p = await proxy({ 'core-service': { url: `http://127.0.0.1:${port}/api/core/` } }, {});
    await call(p.port, 'http://core-service/users?id=1');
    expect(seen).toBe(`127.0.0.1:${port} /api/core/users?id=1`);
  });

  test('an unavailable service fails at once and is reported', async () => {
    const p = await proxy({}, {});
    const started = Date.now();
    const res = await call(p.port, 'http://pricing-service/x');
    expect(res.status).toBe(502);
    expect(res.body.toString()).toContain('pricing-service');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(p.rejects).toHaveLength(1);
    expect(p.rejects[0]).toContain('GET http://pricing-service/x');
  });

  test('a service that is still booting gives a clear 502', async () => {
    const port = await backend(() => {});
    await closers.pop()!();
    const p = await proxy({ 'core-service': { serviceId: 'core' } }, { core: port });
    const res = await call(p.port, 'http://core-service/x');
    expect(res.status).toBe(502);
    expect(res.body.toString()).toContain('not accepting connections');
    expect(p.rejects).toHaveLength(1);
  });

  test('a route change applies to the next request', async () => {
    const port = await backend((_req, res) => res.end('local'));
    const routes: Record<string, HostRoute> = {};
    const p = await proxy(routes, { core: port });
    expect((await call(p.port, 'http://core-service/')).status).toBe(502);
    routes['core-service'] = { serviceId: 'core' };
    expect((await call(p.port, 'http://core-service/')).body.toString()).toBe('local');
  });

  test('dotted hosts pass through', async () => {
    const port = await backend((req, res) => res.end(`${req.headers.host}${req.url}`));
    const p = await proxy({}, {});
    expect((await call(p.port, `http://127.0.0.1:${port}/y`)).body.toString()).toBe(`127.0.0.1:${port}/y`);
  });

  test('a request to the proxy itself is a 400, not a loop', async () => {
    const p = await proxy({}, {});
    expect((await call(p.port, `http://127.0.0.1:${p.port}/`)).status).toBe(400);
    expect((await call(p.port, `http://localhost:${p.port}/`)).status).toBe(400);
  });

  test('a caller that gives up releases the target', async () => {
    let closed!: () => void;
    const released = new Promise<void>((r) => { closed = r; });
    const port = await backend((req) => { req.socket.on('close', closed); });
    const p = await proxy({ 'core-service': { serviceId: 'core' } }, { core: port });
    const req = http.request({ host: '127.0.0.1', port: p.port, path: 'http://core-service/slow', agent: false });
    req.on('error', () => {});
    req.end();
    setTimeout(() => req.destroy(), 100);
    await released;
  });
});
