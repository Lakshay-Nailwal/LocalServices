import http from 'node:http';
import net from 'node:net';

export type Probe = 'healthy' | { waiting: string };
const CONNECT_MS = 1500;
/** A health check asks the database and Kafka in turn, which can take many seconds over a VPN. */
const ANSWER_MS = 30_000;
const CLOSED: Probe = { waiting: 'Port is not open yet' };

function downParts(body: string): string {
  try {
    const parts = Object.entries((JSON.parse(body) as { components?: Record<string, { status?: string }> }).components ?? {});
    const down = parts.filter(([, p]) => p.status && p.status !== 'UP').map(([name]) => name);
    return down.length ? ` (down: ${down.join(', ')})` : '';
  } catch { return ''; }
}

export function probe(port: number, path: string | null, { signal, answerMs = ANSWER_MS }: { signal?: AbortSignal; answerMs?: number } = {}): Promise<Probe> {
  if (path === null) {
    return new Promise((resolve) => {
      const socket = net.connect({ port, host: '127.0.0.1' });
      const done = (p: Probe) => { socket.destroy(); resolve(p); };
      socket.setTimeout(CONNECT_MS, () => done(CLOSED)).once('connect', () => done('healthy')).once('error', () => done(CLOSED));
    });
  }
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path, agent: false, signal: AbortSignal.any([AbortSignal.timeout(answerMs), ...(signal ? [signal] : [])]) }, (response) => {
      const status = response.statusCode ?? 0;
      if (status < 500) { response.destroy(); resolve('healthy'); return; }
      let body = '';
      const done = () => resolve({ waiting: `Health check answers ${status}${downParts(body)}` });
      response.on('data', (d) => { if (body.length < 65_536) body += d; }).on('end', done).on('error', done);
    });
    request.on('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ECONNREFUSED' ? CLOSED : { waiting: 'Health check did not answer' }));
  });
}
