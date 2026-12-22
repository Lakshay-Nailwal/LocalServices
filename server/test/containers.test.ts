import { expect, test, vi } from 'vitest';
import { LocalContainers } from '../core/containers.ts';

const failure = (over: object) => Object.assign(new Error('Command failed'), over);
const OFF = failure({ stderr: 'failed to connect to the docker API at unix:///x/docker.sock' });

test.each([
  ['lines', '{"Service":"kafka","State":"running","Health":"healthy"}\n{"Service":"redis","State":"exited","Health":""}\n'],
  ['a list', '[{"Service":"kafka","State":"running","Health":"healthy"},{"Service":"redis","State":"exited"}]'],
])('reads the state from %s', async (_name, text) => {
  const c = new LocalContainers(async () => text);
  await c.refresh();
  expect(c.view()).toEqual({ docker: 'ready', kafka: { status: 'running', address: 'localhost:9092' }, redis: { status: 'stopped', address: 'localhost:6379' } });
});
test('Docker missing, or not open', async () => {
  const missing = new LocalContainers(() => Promise.reject(failure({ code: 'ENOENT' })));
  await missing.refresh();
  expect(missing.view().docker).toBe('missing');
  const off = new LocalContainers(() => Promise.reject(OFF));
  await expect(off.ensure('kafka')).rejects.toThrow('Local Kafka could not start. Docker is not running. Open Docker Desktop, then try again.');
  expect(off.view()).toMatchObject({ docker: 'off', kafka: { status: 'stopped', error: expect.stringContaining('Open Docker Desktop') } });
});
test('two callers share one start, and a taken port is named', async () => {
  let refuse = (_: Error) => {};
  const compose = vi.fn((args: string[]) => (args[0] === 'up' ? new Promise<string>((_, no) => { refuse = no; }) : Promise.resolve('')));
  const c = new LocalContainers(compose);
  const both = Promise.allSettled([c.ensure('redis'), c.ensure('redis')]);
  expect(c.view().redis.status).toBe('starting');
  refuse(failure({ stderr: 'Error: Bind for 127.0.0.1:6379 failed: port is already allocated' }));
  expect((await both).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  expect(compose.mock.calls.filter(([a]) => a[0] === 'up')).toHaveLength(1);
  expect(c.view().redis.error).toMatch(/Port 6379 is already in use/);
});
test('closing stops what runs, and gives up a start that is still going', async () => {
  const calls: string[] = [];
  const c = new LocalContainers((args, signal) => {
    calls.push(args[0]!);
    if (args[0] === 'up') return new Promise((_, no) => signal!.addEventListener('abort', () => no(new Error('aborted'))));
    return Promise.resolve('');
  });
  const start = c.ensure('kafka').catch((e: Error) => e.message);
  await c.close();
  expect(await start).toMatch(/could not start/);
  expect(calls.at(-1)).toBe('stop');
  await expect(c.ensure('redis')).rejects.toThrow('closing');
});
test('closing leaves Docker alone when nothing runs, and survives a failure', async () => {
  const idle = vi.fn(async (_: string[]) => '');
  await new LocalContainers(idle).close();
  expect(idle.mock.calls.map(([a]) => a[0])).toEqual(['ps']);
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  await new LocalContainers(async (args) => { if (args[0] === 'stop') throw OFF; return '{"Service":"redis","State":"running"}'; }).close();
  expect(said).toHaveBeenCalledOnce();
  said.mockRestore();
});
