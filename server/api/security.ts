import type { IncomingMessage } from 'node:http';

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The dashboard can run commands, so only its own page may use it. Other sites, and other local apps, may not. */
export function isTrusted(request: IncomingMessage, ports: number[]): boolean {
  const { host, origin } = request.headers;
  if (!host || !URL.canParse(`http://${host}`) || !LOCAL.has(new URL(`http://${host}`).hostname)) return false;
  if (origin === undefined) return true;
  if (!URL.canParse(origin)) return false;
  const from = new URL(origin);
  return from.protocol === 'http:' && LOCAL.has(from.hostname) && ports.includes(Number(from.port || 80));
}
