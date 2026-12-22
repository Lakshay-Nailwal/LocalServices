import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';
import { checkPort } from '../core/ports.ts';
import type { DashboardState } from '../types.ts';
import { alive, freePort, tree, until } from './helpers.ts';

async function running(args: string, home = tree({}), grace = 1000) {
  const root = tree({ 'a/fake.json': JSON.stringify({ '': { args } }) });
  const port = await freePort(); const servicePort = await freePort();
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'fixtures/dashboardProcess.ts'), home, String(port), String(grace)], { stdio: ['ignore', 'pipe', 'inherit'] });
  onTestFinished(() => void p.kill('SIGKILL'));
  await new Promise((r) => p.stdout.once('data', r));
  const api = (method: string, url: string, body?: unknown) => fetch(`http://127.0.0.1:${port}/api/${url}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const state = async () => (await (await api('GET', 'state')).json()) as DashboardState;
  const start = async () => {
    await api('PUT', 'root', { rootDir: root }); await api('PATCH', 'services/a', { port: servicePort }); await api('POST', 'services/a/start', {});
    await until('healthy', async () => (await state()).services[0]!.status === 'Healthy');
    return ((await (await fetch(`http://127.0.0.1:${servicePort}/env`)).json()) as { pid: number }).pid;
  };
  const gone = new Promise<number | null>((r) => p.once('exit', r));
  return { p, api, state, start, gone, servicePort, home };
}
describe.skipIf(process.platform === 'win32')('ending the dashboard', () => {
  test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('%s stops services and what they started', async (signal) => {
    const child = await freePort();
    const t = await running(`child=${child}`);
    const pid = await t.start();
    t.p.kill(signal); t.p.kill(signal);
    expect(await t.gone).toBe(0);
    expect(alive(pid)).toBe(false);
    expect([await checkPort(child), await checkPort(t.servicePort)]).toEqual([{ free: true }, { free: true }]);
  });
  test('a second, later signal does not wait', async () => {
    const t = await running('ignoreTerm=1', undefined, 60_000);
    const pid = await t.start();
    t.p.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 1700));
    expect(alive(pid)).toBe(true);
    t.p.kill('SIGINT');
    await t.gone;
    await until('killed', () => !alive(pid));
  });
  test('after a hard crash the next dashboard offers to stop what is left', async () => {
    const first = await running('');
    const pid = await first.start();
    first.p.kill('SIGKILL'); await first.gone;
    expect(alive(pid)).toBe(true);
    const second = await running('', first.home);
    expect((await second.state()).survivors).toEqual([{ serviceId: 'a', pid }]);
    expect((await second.api('POST', `survivors/${pid}/stop`)).status).toBe(204);
    expect(alive(pid)).toBe(false);
    expect((await second.state()).survivors).toEqual([]);
  });
});
