import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { decideGateway, startProxy } from '../core/proxy.ts';
import { reconcile } from '../core/discovery.ts';
import { angularCliRunner } from '../runners/angularCli/index.ts';
import { gatewayPaths } from '../runners/gradleSpringBoot/detect.ts';
import type { RuntimeConfig } from '../runners/types.ts';
import type { DashboardConfig, Environment } from '../types.ts';
import { tree } from './helpers.ts';

const NODES = ['/n/v24.1.0/bin/node', '/n/v22.3.0/bin/node', '/n/v18.0.0/bin/node'];
const runner = angularCliRunner({ listNodes: async () => NODES });
const project = (extra: Record<string, string> = {}) => path.join(tree({
  'web/.angular-cli.json': JSON.stringify({ apps: [{ root: 'src', environments: { local: 'environments/local.ts', qa2: 'environments/qa2.ts', staging: 'environments/st.ts' } }] }),
  'web/src/environments/qa2.ts': "export const environment = {\n  // apiUrl: 'https://old/api',\n  apiUrl: 'https://qa2.example/api',\n};", 'web/src/environments/st.ts': "export const environment = {\n  apiUrl: 'https://st.example/api',\n};", ...extra,
}), 'web');
const rc = (over: Partial<RuntimeConfig> = {}): RuntimeConfig => ({ port: 4200, proxyPort: 5555, settings: { node: NODES[1]!, nodeArgs: '-x' }, globalEnv: {}, env: {}, properties: {}, ...over });

test('found as a UI on its usual port, with a Node that suits it and no environment of its own', async () => {
  const [s] = await runner.detect(project());
  expect(s).toMatchObject({ id: 'web', area: 'ui', followsServices: true, defaultSettings: { node: NODES[1] }, propertyHints: [] });
  expect(s!.warning).toBeUndefined();
  expect(runner.productionProblem!(s!)).toMatch(/no environment of its own/);
  expect(await runner.detect(tree({ 'package.json': '{}' }))).toEqual([]);
  const config = { services: { a: { port: 8081 } } } as unknown as DashboardConfig;
  reconcile(config, [s!, { ...s!, id: 'second' }]);
  expect([config.services.web!.port, config.services.second!.port]).toEqual([4200, 8082]);
});
test('the dev server sends /api to the dashboard; packages are installed only when missing', async () => {
  const [bare] = await runner.detect(project());
  const plan = await runner.buildCommand(bare!, rc());
  expect(plan.prepare).toMatchObject([{ command: 'npm' }]);
  await expect(plan.resolveRun()).rejects.toThrow(/not installed/);
  await expect(runner.buildCommand(bare!, rc({ settings: { node: NODES[0]! } }))).rejects.toThrow(/Node 22 or older/);
  const [s] = await runner.detect(project({ 'web/node_modules/@angular/cli/bin/ng': '' }));
  const ready = await runner.buildCommand(s!, rc());
  expect(ready.prepare).toEqual([]);
  const step = await ready.resolveRun();
  expect(step.command).toBe(NODES[1]);
  expect(step.args).toEqual(expect.arrayContaining(['-x', 'serve', '--env=local', '--port=4200']));
  expect(JSON.parse(readFileSync(step.args.find((a) => a.startsWith('--proxy-config='))!.split('=')[1]!, 'utf8'))).toEqual({ '/api': { target: 'http://127.0.0.1:5555', secure: false } });
});
test('the shared gateway comes from the project itself', async () => {
  const [s] = await runner.detect(project());
  expect(await runner.gateway!(s!, rc())).toEqual({ prefix: '/api', shared: { qa2: 'https://qa2.example/api', staging: 'https://st.example/api' } });
  const [bad] = await runner.detect(project({ 'web/src/environments/st.ts': '' }));
  await expect(runner.gateway!(bad!, rc())).rejects.toThrow(/No apiUrl was found for staging/);
});
test('gateway paths are read from the deployment settings', async () => {
  const dir = tree({ 'k8s/qa2/vars.yml': 'env: qa2\nroute: "/api/inward/"\n---\nroute: /api/order-service\nother_route: "/x"\n' });
  expect(await gatewayPaths(dir)).toEqual(['/api/inward', '/api/order-service']);
  expect(await gatewayPaths(tree({}))).toEqual([]);
});
test('a call goes to the service here when it runs, and otherwise to the environment chosen for that service', () => {
  let environment: Environment = 'qa2';
  const gateway = { prefix: '/api', shared: { qa2: 'https://qa2.example/api', staging: 'https://st.example/api' }, paths: () => [{ path: '/api/order', serviceId: 'o', environment }, { path: '/api/order/special', serviceId: 's', environment }] };
  const go = (url: string, up: string[] = ['o', 's']) => { const d = decideGateway(url, gateway, (id) => (up.includes(id) ? 9000 : null)); return d && ('reject' in d ? d.reject : [d.local, d.base.href, d.rest]); };
  expect(go('/api/order/1?x=/api')).toEqual(['o', 'http://127.0.0.1:9000/', '/1?x=/api']);
  expect(go('/api/order?a=1')).toEqual(['o', 'http://127.0.0.1:9000/', '/?a=1']);
  expect(go('/api/order/special/2')).toEqual(['s', 'http://127.0.0.1:9000/', '/2']);
  expect(go('/api/orders/1')).toEqual([null, 'https://qa2.example/api', '/orders/1']);
  expect(go('/api/order/1', [])).toEqual([null, 'https://qa2.example/api', '/order/1']);
  expect(go('/apix')).toBeNull();
  environment = 'staging';
  expect(go('/api/order/1', [])).toEqual([null, 'https://st.example/api', '/order/1']);
  expect(go('/api/unknown/1', [])).toEqual([null, 'https://qa2.example/api', '/unknown/1']);
  environment = 'prod';
  expect(go('/api/order/1')).toEqual(['o', 'http://127.0.0.1:9000/', '/1']);
  expect(go('/api/order/1', [])).toMatch(/o is set to Prod and is not running here/);
});
test('method, body and login reach the service; where the page came from does not', async () => {
  const service = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => r.end(JSON.stringify({ url: q.url, method: q.method, b, h: q.headers }))); }).listen(0, '127.0.0.1');
  onTestFinished(() => void service.close());
  await new Promise((r) => service.once('listening', r));
  const port = (service.address() as AddressInfo).port;
  const p = await startProxy({ getRoutes: () => ({}), portOfRunning: () => port, onReject: () => {}, gateway: { prefix: '/api', shared: { qa2: 'http://nowhere.invalid', staging: 'http://nowhere.invalid' }, paths: () => [{ path: '/api/inward', serviceId: 'i', environment: 'qa2' }] } });
  onTestFinished(() => p.close());
  const reply = await (await fetch(`http://127.0.0.1:${p.port}/api/inward/a?b=1`, { method: 'POST', body: 'hello', headers: { authorization: 'token', origin: 'http://localhost:4200' } })).json() as { url: string; method: string; b: string; h: Record<string, string> };
  expect(reply).toMatchObject({ url: '/a?b=1', method: 'POST', b: 'hello', h: { authorization: 'token', host: `127.0.0.1:${port}` } });
  expect(reply.h.origin).toBeUndefined();
  expect((await fetch(`http://127.0.0.1:${p.port}/other`)).status).toBe(400);
});
