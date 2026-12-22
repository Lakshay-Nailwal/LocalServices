import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { ConfigStore } from '../../core/config.ts';
import { Orchestrator } from '../../core/orchestrator.ts';
import { SurvivorStore } from '../../core/processes.ts';
import type { LocalName, ServiceView } from '../../types.ts';
import { freePort, tree, until } from '../helpers.ts';
import { fakeRunner } from './fakeRunner.ts';

export type Spec = Record<string, { build?: string; args?: string; uses?: string }>;
export async function setup(repos: Record<string, Spec>, timings = {}, ensureLocal?: (name: LocalName) => Promise<void>) {
  const root = tree(Object.fromEntries(Object.entries(repos).map(([n, s]) => [`${n}/fake.json`, JSON.stringify(s)])));
  const store = await ConfigStore.open(path.join(root, '.state/config.json'));
  await store.update((c) => { c.rootDir = root; });
  const o = new Orchestrator({ config: store, runners: [fakeRunner], ensureLocal, survivors: new SurvivorStore(path.join(root, '.state/processes.json')), timings: { pollMs: 30, graceMs: 1500, slowStartMs: 60_000, ...timings } });
  onTestFinished(() => o.close());
  await o.rescan();
  const ids = o.views().map((v) => v.service.id);
  const ports = await Promise.all(ids.map(freePort));
  await store.update((c) => ids.forEach((id, i) => { c.services[id]!.port = ports[i]!; }));
  const view = (id: string) => o.views().find((v) => v.service.id === id)!;
  const reach = (id: string, status: ServiceView['status']) => until(`${id} ${status} (is ${view(id).status}: ${view(id).detail})`, () => view(id).status === status);
  const text = (id: string) => o.logs(id).since(0).map((e) => e.line).join('\n');
  const get = (id: string, url: string) => new Promise<string>((ok, bad) => http.get({ host: '127.0.0.1', port: view(id).config.port, path: url, agent: false }, (r) => { let b = ''; r.on('data', (d) => { b += d; }).on('end', () => ok(b)); }).on('error', bad));
  const env = async (id: string) => JSON.parse(await get(id, '/env')) as { env: Record<string, string>; cwd: string; pid: number };
  const builds = () => readFileSync(path.join(root, 'builds.log'), 'utf8').trim().split('\n');
  return { root, store, o, view, reach, text, get, env, builds };
}
