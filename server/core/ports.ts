import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';

const answers = (port: number, host: string) => new Promise<boolean>((resolve) => {
  const socket = net.connect({ port, host });
  const done = (result: boolean) => { socket.destroy(); resolve(result); };
  socket.setTimeout(300, () => done(false)).once('connect', () => done(true)).once('error', () => done(false));
});

/** False only when the address is in use; a machine without IPv6 must not look busy. */
const canBind = (port: number, host: string) => new Promise<boolean>((resolve) => {
  const server = net.createServer();
  server.once('error', (e: NodeJS.ErrnoException) => resolve(e.code !== 'EADDRINUSE'));
  server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
});

async function holderOf(port: number): Promise<string | null> {
  if (process.platform === 'win32') return null;
  try {
    const { stdout } = await promisify(execFile)('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { timeout: 3000 });
    const pid = /^p(\d+)/m.exec(stdout)?.[1];
    return pid ? `${/^c(.+)/m.exec(stdout)?.[1] ?? 'process'} (pid ${pid})` : null;
  } catch { return null; }
}

export async function checkPort(port: number): Promise<{ free: true } | { free: false; holder: string | null }> {
  // Connecting finds listeners on one address only, which a wildcard bind can miss on macOS.
  let taken = (await Promise.all([answers(port, '127.0.0.1'), answers(port, '::1')])).some(Boolean);
  for (const host of ['0.0.0.0', '::']) taken ||= !(await canBind(port, host));
  return taken ? { free: false, holder: await holderOf(port) } : { free: true };
}
