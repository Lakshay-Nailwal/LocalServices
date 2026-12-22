import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { HostRoute } from '../types.ts';

export type RouteDecision =
  | { kind: 'forward'; target: URL }
  | { kind: 'passthrough' }
  | { kind: 'reject'; reason: string };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const HOP_BY_HOP = new Set([
  'connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect',
]);

export function decideRoute(
  host: string,
  routes: Record<string, HostRoute>,
  portOfRunning: (serviceId: string) => number | null,
): RouteDecision {
  const name = host.toLowerCase();
  const route = Object.hasOwn(routes, name) ? routes[name] : undefined;
  if (route?.serviceId) {
    const port = portOfRunning(route.serviceId);
    if (port !== null) return { kind: 'forward', target: new URL(`http://127.0.0.1:${port}/`) };
  }
  if (route?.url) return { kind: 'forward', target: new URL(route.url) };
  if (route?.serviceId) return { kind: 'reject', reason: `${name} is not running (${route.serviceId}). Start it, or set a URL for it under Hosts.` };
  if (LOOPBACK.has(name) || name.includes('.') || name.startsWith('[')) return { kind: 'passthrough' };
  return { kind: 'reject', reason: `${name} is not a service on this machine. Set a URL for it under Hosts if you need it.` };
}

/** Drops hop-by-hop headers, including any named by the Connection header. Keeps order and case. */
function endToEndHeaders(raw: string[]): string[] {
  const drop = new Set(HOP_BY_HOP);
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i]!.toLowerCase() === 'connection') for (const h of raw[i + 1]!.split(',')) drop.add(h.trim().toLowerCase());
  }
  const kept: string[] = [];
  for (let i = 0; i < raw.length; i += 2) if (!drop.has(raw[i]!.toLowerCase())) kept.push(raw[i]!, raw[i + 1]!);
  return kept;
}

function parseAbsolute(url: string | undefined): URL | null {
  if (!url?.toLowerCase().startsWith('http://')) return null;
  try { return new URL(url); } catch { return null; }
}

export async function startProxy(opts: {
  getRoutes(): Record<string, HostRoute>;
  portOfRunning(serviceId: string): number | null;
  onReject(message: string): void;
}): Promise<{ port: number; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const fail = (status: number, message: string) => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(`Local dashboard: ${message}\n`);
    };
    const asked = parseAbsolute(req.url);
    if (!asked) return fail(400, 'this address only routes calls between services.');

    const decision = decideRoute(asked.hostname, opts.getRoutes(), opts.portOfRunning);
    if (decision.kind === 'reject') {
      opts.onReject(`Call blocked: ${req.method} ${asked.origin}${asked.pathname} - ${decision.reason}`);
      return fail(502, decision.reason);
    }
    const target = decision.kind === 'forward' ? decision.target : new URL(asked.origin);
    if (LOOPBACK.has(target.hostname) && Number(target.port) === port) return fail(400, 'request loops back to the router.');

    const headers = endToEndHeaders(req.rawHeaders);
    // Node does not frame the body of every method by itself.
    if (req.headers['transfer-encoding']) headers.push('Transfer-Encoding', 'chunked');
    const viaUrl = decision.kind === 'forward' && target.href !== `http://127.0.0.1:${target.port}/`;
    if (viaUrl) {
      for (let i = 0; i < headers.length; i += 2) if (headers[i]!.toLowerCase() === 'host') headers[i + 1] = target.host;
    }
    const secure = target.protocol === 'https:';
    const upstream = (secure ? https : http).request({
      host: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port || (secure ? 443 : 80),
      method: req.method,
      path: target.pathname.replace(/\/$/, '') + asked.pathname + asked.search,
      headers,
      agent: false,
    });
    upstream.on('response', (reply) => {
      res.writeHead(reply.statusCode!, reply.statusMessage, endToEndHeaders(reply.rawHeaders));
      reply.pipe(res);
      reply.on('error', () => res.destroy());
    });
    upstream.on('error', (error: NodeJS.ErrnoException) => {
      if (res.destroyed) return;
      const why = error.code === 'ECONNREFUSED' ? 'is not accepting connections yet' : `failed: ${error.message}`;
      opts.onReject(`Call failed: ${req.method} ${asked.origin}${asked.pathname} - ${asked.hostname} ${why}`);
      fail(502, `${asked.hostname} ${why}`);
    });
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });
  // Callers apply their own timeouts; a long upload or a paused debugger must not be cut off here.
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
