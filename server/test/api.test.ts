import http from 'node:http';
import { connect } from 'node:net';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import WebSocket from 'ws';
import { MASK } from '../core/config.ts';
import { startDashboard } from '../main.ts';
import type { DashboardState, ServerMessage } from '../types.ts';
import { fakeRunner } from './fixtures/fakeRunner.ts';
import { freePort, tree, until } from './helpers.ts';

async function dashboard(files: Record<string, string> = { 'a/fake.json': '{"":{}}', 'b/fake.json': '{"":{}}' }, home = tree({})) {
  const root = tree(files);
  const port = await freePort();
  const d = await startDashboard({ home, port, devPort: 4402, runners: [fakeRunner], timings: { pollMs: 30, graceMs: 1000 } });
  onTestFinished(() => d.close());
  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => new Promise<{ status: number; body: any; text: string }>((ok, bad) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, (res) => {
      let text = ''; res.on('data', (c) => { text += c; }).on('end', () => { let json; try { json = JSON.parse(text); } catch { /* text only */ } ok({ status: res.statusCode!, body: json, text }); });
    });
    req.on('error', bad); req.end(typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body));
  });
  const state = async () => (await call('GET', '/api/state')).body as DashboardState;
  const service = async (id: string) => (await state()).services.find((s) => s.service.id === id)!;
  expect((await call('PUT', '/api/root', { rootDir: root })).status).toBe(200);
  for (const { service: s } of (await state()).services) expect((await call('PATCH', `/api/services/${encodeURIComponent(s.id)}`, { port: await freePort() })).status).toBe(200);
  return { d, port, root, home, call, state, service };
}
function socket(port: number, headers: Record<string, string> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
  const got: ServerMessage[] = [];
  let raw = '';
  ws.on('message', (m) => { raw += m; got.push(JSON.parse(String(m))); }).on('error', () => {});
  onTestFinished(() => ws.terminate());
  const lines = (id: string) => got.flatMap((m) => (m.type === 'logs' && m.serviceId === id ? m.entries : []));
  return { ws, got, lines, raw: () => raw, opened: new Promise<boolean>((r) => ws.on('open', () => r(true)).on('close', () => r(false)).on('error', () => r(false))) };
}

test('start, stop and restart, one service or many', async () => {
  const t = await dashboard();
  expect((await t.call('POST', '/api/services/a/start', {})).status).toBe(202);
  await until('healthy', async () => (await t.service('a')).status === 'Healthy');
  expect((await t.call('POST', '/api/services/a/restart', { skipBuild: true })).status).toBe(202);
  await until('healthy again', async () => (await t.service('a')).status === 'Healthy');
  expect((await t.call('POST', '/api/services/a/stop')).status).toBe(202);
  await until('stopped', async () => (await t.service('a')).status === 'Stopped');
  const many = await t.call('POST', '/api/start', { ids: ['a', 'nope', 'b'], skipBuild: true });
  expect(many.body.results).toMatchObject([{ id: 'a', ok: true }, { id: 'nope', ok: false, code: 'UNKNOWN_SERVICE' }, { id: 'b', ok: true }]);
  await until('both', async () => (await t.state()).services.every((s) => s.status === 'Healthy'));
  await t.call('POST', '/api/stop', { ids: ['a'] });
  await until('a stopped', async () => (await t.service('a')).status === 'Stopped');
  expect((await t.service('b')).status).toBe('Healthy');
  await t.call('POST', '/api/stop-all');
  await until('all stopped', async () => (await t.state()).services.every((s) => s.status === 'Stopped'));
});
test('errors have a code and a readable message', async () => {
  const t = await dashboard();
  const { port } = (await t.service('a')).config;
  const blocker = http.createServer().listen(port, '127.0.0.1');
  onTestFinished(() => void blocker.close());
  await new Promise((r) => blocker.once('listening', r));
  expect(await t.call('POST', '/api/services/a/start', {})).toMatchObject({ status: 409, body: { code: 'PORT_IN_USE', error: expect.stringContaining(String(port)) } });
  expect(await t.call('POST', '/api/services/zz/start', {})).toMatchObject({ status: 404, body: { code: 'UNKNOWN_SERVICE' } });
  expect(await t.call('PATCH', '/api/services/zz', { selected: true })).toMatchObject({ status: 404 });
  expect(await t.call('PATCH', '/api/services/b', { port })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/both a and b/) } });
  expect(await t.call('PATCH', '/api/config', { globalEnv: 'x' })).toMatchObject({ status: 400 });
  expect(await t.call('PATCH', '/api/config', { globalEnv: { A: null } })).toMatchObject({ status: 400 });
  expect(await t.call('PATCH', '/api/config', { hostRoutes: { x: null } })).toMatchObject({ status: 400 });
  expect(await t.call('POST', '/api/start', { ids: 'a' })).toMatchObject({ status: 400 });
  expect(await t.call('POST', '/api/start', '{bad')).toMatchObject({ status: 400 });
  expect(await t.call('GET', '/api/nope')).toMatchObject({ status: 404 });
  expect(await t.call('POST', '/api/survivors/999999/stop')).toMatchObject({ status: 404 });
});
test('a root folder that does not exist is refused and the old one stays', async () => {
  const t = await dashboard();
  for (const rootDir of ['/no/such/folder', '', 5, 'relative/path', path.join(t.root, 'a/fake.json')]) expect((await t.call('PUT', '/api/root', { rootDir })).status).toBe(400);
  expect((await t.state()).config.rootDir).toBe(t.root);
  expect((await t.state()).services).toHaveLength(2);
});
test('saved passwords never leave, and sending the mask back keeps them', async () => {
  const t = await dashboard();
  const s = socket(t.port);
  await s.opened;
  await t.call('PATCH', '/api/config', { globalEnv: { DB_PASSWORD: 'hunter2', A: '1' }, hostRoutes: { x: { url: 'http://u:hunter2@h/' } } });
  await t.call('PATCH', '/api/services/a', { env: { TOKEN: 'hunter2' }, properties: { 'p.password': 'hunter2' }, commandOverride: 'x --password=hunter2' });
  const seen = await t.call('GET', '/api/state');
  expect(seen.text).not.toContain('hunter2');
  expect(seen.body.config.globalEnv).toEqual({ DB_PASSWORD: MASK, A: '1' });
  const { config } = seen.body as DashboardState;
  await t.call('PATCH', '/api/config', { globalEnv: { ...config.globalEnv, A: '2' }, hostRoutes: config.hostRoutes });
  const { env, properties, commandOverride } = config.services.a!;
  const reply = await t.call('PATCH', '/api/services/a', { env, properties, commandOverride });
  expect(reply.status).toBe(200);
  expect(reply.text).not.toContain('hunter2');
  const saved = t.d.config.get();
  expect(saved.globalEnv).toEqual({ DB_PASSWORD: 'hunter2', A: '2' });
  expect(saved.hostRoutes.x!.url).toBe('http://u:hunter2@h/');
  expect(saved.services.a).toMatchObject({ env: { TOKEN: 'hunter2' }, properties: { 'p.password': 'hunter2' }, commandOverride: 'x --password=hunter2' });
  await until('state sent', () => s.got.some((m) => m.type === 'state' && m.state.config.globalEnv.A === '2'));
  expect(s.raw()).not.toContain('hunter2');
});
test('clearing the start command removes it', async () => {
  const t = await dashboard();
  await t.call('PATCH', '/api/services/a', { commandOverride: 'x' });
  await t.call('PATCH', '/api/services/a', { commandOverride: '' });
  expect(t.d.config.get().services.a).not.toHaveProperty('commandOverride');
});
test('other sites cannot use the API or the socket', async () => {
  const t = await dashboard();
  const bad: Record<string, string>[] = [{ origin: 'https://evil.example' }, { host: 'evil.example' }, { origin: 'null' }, { origin: 'http://localhost:8081' }, { origin: 'http://localhost.evil.example:4402' }];
  for (const headers of bad) {
    expect((await t.call('GET', '/api/state', undefined, headers)).status, JSON.stringify(headers)).toBe(403);
    expect((await t.call('POST', '/api/stop-all', undefined, headers)).status).toBe(403);
    expect(await socket(t.port, headers).opened).toBe(false);
  }
  for (const origin of [`http://localhost:${t.port}`, 'http://127.0.0.1:4402']) {
    expect((await t.call('GET', '/api/state', undefined, { origin })).status).toBe(200);
    expect(await socket(t.port, { origin }).opened).toBe(true);
  }
});
test('logs: history, live lines, reconnect without gaps or repeats, clear', async () => {
  const t = await dashboard();
  const log = t.d.orchestrator.logs('a');
  log.system('one'); log.system('two');
  const first = socket(t.port); await first.opened;
  first.ws.send(JSON.stringify({ type: 'subscribe', serviceId: 'a', afterSeq: 0 }));
  await until('history', () => first.lines('a').length === 2);
  log.system('three');
  await until('live', () => first.lines('a').length === 3);
  first.ws.terminate();
  log.system('four');
  const second = socket(t.port); await second.opened;
  second.ws.send('garbage'); second.ws.send(JSON.stringify({ type: 'subscribe', serviceId: 'zz', afterSeq: 0 }));
  second.ws.send(JSON.stringify({ type: 'subscribe', serviceId: 'a', afterSeq: first.lines('a').at(-1)!.seq }));
  await until('rest', () => second.lines('a').length === 1);
  log.system('five');
  await until('five', () => second.lines('a').length === 2);
  expect([...first.lines('a'), ...second.lines('a')].map((e) => e.line)).toEqual(['one', 'two', 'three', 'four', 'five']);
  expect((await t.call('DELETE', '/api/services/a/logs')).status).toBe(204);
  await until('cleared', () => second.got.some((m) => m.type === 'cleared'));
  second.ws.send(JSON.stringify({ type: 'unsubscribe', serviceId: 'a' }));
  await new Promise((r) => setTimeout(r, 100));
  log.system('six');
  await new Promise((r) => setTimeout(r, 200));
  expect(second.lines('a')).toHaveLength(2);
});
test('a client that stops reading is disconnected', async () => {
  const t = await dashboard();
  const s = socket(t.port); await s.opened;
  s.ws.send(JSON.stringify({ type: 'subscribe', serviceId: 'a', afterSeq: 0 }));
  await until('state', () => s.got.length > 0);
  s.ws.pause();
  const log = t.d.orchestrator.logs('a');
  const flood = setInterval(() => { for (let i = 0; i < 200; i++) log.system('x'.repeat(10_000)); }, 10);
  onTestFinished(() => clearInterval(flood));
  await until('disconnect', () => t.d.clients() === 0);
});
test('a corrupt config and a lost root folder are reported, not fatal', async () => {
  const t = await dashboard(undefined, tree({ 'config.json': '{broken' }));
  expect((await t.state()).notices.join()).toMatch(/config\.json\.corrupt-/);
  const home = tree({ 'config.json': JSON.stringify({ version: 1, rootDir: '/no/such/folder' }) });
  const port = await freePort();
  const d = await startDashboard({ home, port, runners: [fakeRunner] });
  onTestFinished(() => d.close());
  const body = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json() as DashboardState;
  expect(body.notices.join()).toContain('/no/such/folder');
  expect(body.config.rootDir).toBe('/no/such/folder');
});
test('a second dashboard on the same port is refused with a readable message', async () => {
  const t = await dashboard();
  await expect(startDashboard({ home: tree({}), port: t.port, runners: [] })).rejects.toThrow(`Port ${t.port} is already in use. Is the dashboard already running?`);
});
test('a malformed socket address does not end the dashboard', async () => {
  const t = await dashboard();
  const answer = await new Promise<string>((done) => {
    let text = '';
    const raw = connect(t.port, '127.0.0.1', () => raw.write('GET // HTTP/1.1\r\nHost: evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'));
    raw.on('data', (d) => { text += d; }).on('close', () => done(text));
  });
  expect(answer).toContain('403 Forbidden');
  expect((await t.call('GET', '/api/state')).status).toBe(200);
});
test('nothing can start while the dashboard is closing', async () => {
  const t = await dashboard({ 'slow/fake.json': '{"":{"args":"ignoreTerm=1"}}', 'late/fake.json': '{"":{}}' });
  await t.call('POST', '/api/services/slow/start', {});
  await until('healthy', async () => (await t.service('slow')).status === 'Healthy');
  const closing = t.d.close();
  const late = await t.call('POST', '/api/services/late/start', {});
  expect(late).toMatchObject({ status: 409, body: { code: 'CLOSING' } });
  await closing;
  expect(t.d.orchestrator.views().map((v) => v.status)).toEqual(['Stopped', 'Stopped']);
});
test('local Kafka and Redis: the choice is saved, and Docker trouble shows in the state', async () => {
  const t = await dashboard();
  expect((await t.state()).config.local).toEqual({ kafka: false, redis: false });
  expect((await t.call('PATCH', '/api/config', { local: { kafka: true } })).body.config.local).toEqual({ kafka: true, redis: false });
  expect((await t.call('PATCH', '/api/config', { local: { kafka: 'yes' } })).status).toBe(400);
  expect((await t.call('POST', '/api/containers/mysql/start')).status).toBe(400);
  expect((await t.call('POST', '/api/containers/kafka/start')).status).toBe(202);
  await until('the reason', async () => (await t.state()).containers.kafka.error === 'Docker is not installed.');
});
test('a page opened while the dashboard is still starting gets its answer', async () => {
  const root = tree({ 'a/fake.json': '{"":{}}' });
  const home = tree({ 'config.json': JSON.stringify({ version: 1, rootDir: root }) });
  const port = await freePort();
  let scanning = () => {};
  const started = new Promise<void>((r) => { scanning = r; });
  let finish = () => {};
  const held = new Promise<void>((r) => { finish = r; });
  const slow = { ...fakeRunner, detect: async (dir: string) => { scanning(); await held; return fakeRunner.detect(dir); } };
  const said: string[] = [];
  const starting = startDashboard({ home, port, runners: [slow], clientDir: tree({ 'index.html': 'the page' }), log: (m) => said.push(m) });
  onTestFinished(async () => (await starting).close());
  await started;
  expect(await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(4000) })).text()).toBe('the page');
  const early = fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(4000) });
  await new Promise((r) => setTimeout(r, 200));
  finish();
  expect(((await (await early).json()) as DashboardState).services).toHaveLength(1);
  await starting;
  expect(said).toEqual([`Looking for services in ${root}`, expect.stringMatching(/^Found 1 service in [\d.]+s$/)]);
});
test('git actions answer with a readable reason', async () => {
  const t = await dashboard();
  const pull = await t.call('POST', '/api/services/a/pull');
  expect([pull.status, pull.body.error]).toEqual([409, 'This folder is not a git repo of its own.']);
  expect((await t.call('POST', '/api/services/a/switch', {})).body.error).toBe('Enter a branch name.');
  expect((await t.call('POST', '/api/services/nope/pull')).status).toBe(404);
});
test('environments are saved one at a time, hidden, and chosen per service', async () => {
  const t = await dashboard();
  const patch = (body: unknown) => t.call('PATCH', '/api/config', body);
  await patch({ environments: { prod: { SPRING_DATASOURCE_PASSWORD: 'hunter2' } } });
  const reply = await patch({ environments: { staging: { SPRING_REDIS_HOST: 'r' }, prod: { SPRING_DATASOURCE_PASSWORD: MASK } } });
  expect(reply.text).not.toContain('hunter2');
  expect(t.d.config.get().environments).toEqual({ qa2: {}, staging: { SPRING_REDIS_HOST: 'r' }, prod: { SPRING_DATASOURCE_PASSWORD: 'hunter2' } });
  expect((await patch({ environments: { live: {} } })).status).toBe(400);
  expect((await t.call('PATCH', '/api/services/a', { environment: 'live' })).status).toBe(400);
  expect((await t.call('PATCH', '/api/services/a', { environment: 'prod' })).status).toBe(200);
  expect((await t.call('POST', '/api/services/a/start', {})).status).toBe(400);
  expect((await t.service('b')).config.environment).toBeUndefined();
});
