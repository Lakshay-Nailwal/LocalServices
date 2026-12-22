import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { automaticRoutes, discover, effectiveRoutes, reconcile, resolveRoutes } from '../core/discovery.ts';
import { runners } from '../runners/registry.ts';
import type { ServiceRunner } from '../runners/types.ts';
import type { DashboardConfig, DetectedService, Environment, HostRoute } from '../types.ts';
import { tree } from './helpers.ts';

const svc = (id: string, hostAliases = [id]): DetectedService => ({ id, hostAliases, runnerType: 't', runnerLabel: 'T', repoDir: '', moduleDir: '', defaultSettings: {}, settingFields: [], propertyHints: [] });
const config = (): DashboardConfig => ({ version: 1, rootDir: null, globalEnv: {}, environments: { qa2: {}, staging: {}, prod: {} }, local: { kafka: false, redis: false }, hostRoutes: {}, envMappings: {}, services: {} });
const fake = (type: string, detect: ServiceRunner['detect']): ServiceRunner => ({ type, detect, buildCommand: async () => { throw new Error(); }, getEnv: async () => ({ prepare: {}, run: {}, warnings: [] }) });

describe('discover', () => {
  test('one failing repo is reported and the rest are still found, in name order', async () => {
    const root = tree({ 'b/x': '', 'a/x': '', 'bad/x': '', '.hidden/x': '', 'node_modules/x': '', 'file.txt': '' });
    const r = fake('t', async (dir) => { if (dir.endsWith('bad')) throw new Error('boom'); return [svc(path.basename(dir))]; });
    const found = await discover(root, [r]);
    expect(found.services.map((s) => s.id)).toEqual(['a', 'b']);
    expect(found.errors).toEqual([{ dir: 'bad', message: 'boom' }]);
  });
  test('the first runner that recognises a folder owns it', async () => {
    const root = tree({ 'a/x': '' });
    const found = await discover(root, [fake('1', async () => []), fake('2', async () => [svc('two')]), fake('3', async () => [svc('three')])]);
    expect(found.services.map((s) => s.id)).toEqual(['two']);
  });
  test('a missing root folder is an error', async () => {
    await expect(discover('/no/such/folder', [])).rejects.toThrow(/\/no\/such\/folder/);
  });
});

describe('reconcile', () => {
  test('ports start at 8081, stay put, and new services take the lowest free one', () => {
    const c = config();
    reconcile(c, [svc('a'), svc('c')]);
    expect([c.services.a!.port, c.services.c!.port]).toEqual([8081, 8082]);
    c.services.a!.port = 9000;
    reconcile(c, [svc('a'), svc('b'), svc('c')]);
    expect([c.services.a!.port, c.services.b!.port, c.services.c!.port]).toEqual([9000, 8081, 8082]);
    expect(c.services.b!.selected).toBe(false);
  });
  test('a repo that is gone keeps its settings and its port', () => {
    const c = config();
    reconcile(c, [svc('a'), svc('b')]);
    c.services.a!.env = { X: '1' };
    reconcile(c, [svc('b'), svc('z')]);
    expect(c.services.a).toMatchObject({ port: 8081, env: { X: '1' } });
    expect(c.services.z!.port).toBe(8083);
  });
});

test('routes are matched automatically and saved ones add exceptions', () => {
  const services = [svc('bookkeeper:api', ['bookkeeper']), svc('bookkeeper:worker', []), svc('core-service')];
  expect(automaticRoutes(services)).toEqual({ bookkeeper: { serviceId: 'bookkeeper:api' }, 'core-service': { serviceId: 'core-service' } });
  const c = config();
  c.hostRoutes = { 'core-service': { url: 'https://staging/core' }, pricing: { url: 'https://staging/p' } };
  expect(effectiveRoutes(c, services)).toEqual({
    bookkeeper: { serviceId: 'bookkeeper:api' }, 'core-service': { serviceId: 'core-service', url: 'https://staging/core' }, pricing: { url: 'https://staging/p' } });
});

const workspace = '/Users/lakshay.nailwal/Desktop/repository';
test.skipIf(!existsSync(workspace))('finds the 27 real backend apps and the UI, read-only', async () => {
  const { services, errors } = await discover(workspace, runners);
  const ids = services.map((s) => s.id);
  expect(errors).toEqual([]);
  expect(services.filter((s) => s.area !== 'ui')).toHaveLength(27);
  expect(services.filter((s) => s.area === 'ui').map((s) => s.id)).toEqual(['mercury-nebula']);
  // No two services may claim one path.
  const paths = services.flatMap((s) => s.gatewayPaths ?? []);
  expect(new Set(paths).size).toBe(paths.length);
  expect(ids.filter((i) => i.includes(':'))).toEqual(['bookkeeper:api', 'bookkeeper:migration', 'bookkeeper:worker', 'mercury-inventory-service:api', 'mercury-inventory-service:worker']);
  expect(ids).not.toContain('scm-utils');
  expect(automaticRoutes(services)['inventory-service']).toEqual({ serviceId: 'mercury-inventory-service:api' });
  expect(services.filter((s) => s.warning).map((s) => s.id)).toEqual(['bookkeeper:migration']);
  const count = (key: string) => services.filter((s) => s.propertyHints.some((h) => h.key === key)).length;
  expect([count('spring.cloud.stream.kafka.binder.brokers'), count('transaction-outbox.kafka-bootstrap-servers')]).toEqual([25, 11]);
});

test('a host is replaced by its shared copy in the environment chosen for the service, never by Prod', () => {
  const c = config();
  const service = (id: string, gatewayPaths: string[]) => ({ id, gatewayPaths }) as DetectedService;
  const services = [service('store', ['/api/store']), service('inventory:api', ['/api/inventory']), service('live', ['/api/live']), service('nopath', [])];
  for (const [id, environment] of [['store', undefined], ['inventory:api', 'staging'], ['live', 'prod'], ['nopath', undefined]] as const) c.services[id] = { port: 1, selected: false, settings: {}, env: {}, properties: {}, ...(environment ? { environment } : {}) };
  const gateway = { prefix: '/api', shared: { qa2: 'https://qa2/api', staging: 'https://st/api' } };
  const both = { url: 'https://q', stagingUrl: 'https://s' };
  const at = (route: HostRoute, caller: Environment = 'qa2', g: typeof gateway | null = gateway) => resolveRoutes({ h: route }, c, services, caller, g).h;
  expect(at({ serviceId: 'store' }, 'staging')).toEqual({ serviceId: 'store', url: 'https://qa2/api/store', shared: true });
  expect(at({ serviceId: 'inventory:api' })).toEqual({ serviceId: 'inventory:api', url: 'https://st/api/inventory', shared: true });
  expect(at({ serviceId: 'store', ...both })).toEqual({ serviceId: 'store', url: 'https://q' });
  expect(at({ serviceId: 'inventory:api', ...both })).toEqual({ serviceId: 'inventory:api', url: 'https://s' });
  expect(at({ serviceId: 'inventory:api', url: 'https://q' })!.url).toBe('https://st/api/inventory');
  for (const id of ['live', 'nopath']) expect(at({ serviceId: id })).toEqual({ serviceId: id });
  expect(at({ serviceId: 'store' }, 'qa2', null)).toEqual({ serviceId: 'store' });
  // Not in the folder: the caller decides.
  expect([at(both)!.url, at(both, 'staging')!.url, at({ url: 'https://q' }, 'staging')!.url, at({ stagingUrl: 'https://s' })!.url]).toEqual(['https://q', 'https://s', 'https://q', undefined]);
});
