import net, { type AddressInfo } from 'node:net';
import { expect, onTestFinished, test } from 'vitest';
import { checkPort } from '../core/ports.ts';

async function listen(host: string) {
  const server = net.createServer((s) => s.destroy());
  await new Promise<void>((ok, bad) => server.once('error', bad).listen(0, host, ok));
  onTestFinished(() => void server.close());
  return { server, port: (server.address() as AddressInfo).port };
}
test.each(['0.0.0.0', '127.0.0.1', '::1', '::'])('a port held on %s is taken, and the holder is named', async (host) => {
  const { port } = await listen(host);
  const result = await checkPort(port);
  expect(result.free).toBe(false);
  if (!result.free && process.platform !== 'win32') expect(result.holder).toContain(String(process.pid));
});
test('a released port is free', async () => {
  const { server, port } = await listen('127.0.0.1');
  await new Promise((r) => server.close(r));
  expect(await checkPort(port)).toEqual({ free: true });
});
