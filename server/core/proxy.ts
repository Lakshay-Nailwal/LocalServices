import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Environment } from '../types.ts';
import type { ResolvedRoute } from './discovery.ts';

export type RouteDecision =
  | { kind: 'forward'; target: URL; shared?: boolean }
  | { kind: 'passthrough' }
  | { kind: 'reject'; reason: string };

/** What a page calls under one prefix, as the shared gateway would route it. */
export interface Gateway {
  prefix: string;
  /** The shared gateway of each environment. Prod is left out, so a page can never change live data. */
  shared: Record<Exclude<Environment, 'prod'>, string>;
  paths(): { path: string; serviceId: string; environment: Environment }[];
}
export type GatewayDecision = { base: URL; rest: string; local: string | null } | { reject: string };

/**
 * The longest path wins, and it is cut off, as the shared gateway does. A service that is not running here is
 * reached in the environment chosen for it; a path no service here owns, in QA2.
 */
export function decideGateway(url: string, gateway: Gateway, portOfRunning: (serviceId: string) => number | null): GatewayDecision | null {
  const under = (prefix: string) => url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`);
  if (!under(gateway.prefix)) return null;
  const owner = gateway.paths().filter((p) => under(p.path)).sort((a, b) => b.path.length - a.path.length)[0];
  const port = owner ? portOfRunning(owner.serviceId) : null;
  const cut = (prefix: string) => url.slice(prefix.length).replace(/^(?!\/)/, '/');
  if (owner && port !== null) return { base: new URL(`http://127.0.0.1:${port}/`), rest: cut(owner.path), local: owner.serviceId };
  const environment = owner?.environment ?? 'qa2';
  if (environment === 'prod') return { reject: `${owner!.serviceId} is set to Prod and is not running here. Start it, or choose QA2 or Staging for it.` };
  return { base: new URL(gateway.shared[environment]), rest: cut(gateway.prefix), local: null };
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const HOP_BY_HOP = new Set([
  'connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect',
]);

export function decideRoute(
  host: string,
  routes: Record<string, ResolvedRoute>,
  portOfRunning: (serviceId: string) => number | null,
): RouteDecision {
  const name = host.toLowerCase();
  const route = Object.hasOwn(routes, name) ? routes[name] : undefined;
  if (route?.serviceId) {
    const port = portOfRunning(route.serviceId);
    if (port !== null) return { kind: 'forward', target: new URL(`http://127.0.0.1:${port}/`) };
  }
  if (route?.url) return { kind: 'forward', target: new URL(route.url), ...(route.shared ? { shared: true } : {}) };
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
  getRoutes(): Record<string, ResolvedRoute>;
  portOfRunning(serviceId: string): number | null;
  onReject(message: string): void;
  gateway?: Gateway;
  /** A call left for an address in place of a service here. */
  onAway?(host: string, target: URL): void;
}): Promise<{ port: number; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const fail = (status: number, message: string) => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(`Local dashboard: ${message}\n`);
    };
    const viaGateway = opts.gateway && req.url?.startsWith('/') ? decideGateway(req.url, opts.gateway, opts.portOfRunning) : null;
    if (viaGateway && 'reject' in viaGateway) {
      opts.onReject(`Call blocked: ${req.method} ${req.url!.replace(/\?.*/, '')} - ${viaGateway.reject}`);
      return fail(502, viaGateway.reject);
    }
    if (viaGateway) {
      const { base, rest, local } = viaGateway;
      // The page and this address look the same to the browser, so the service need not judge where the call came from.
      const headers = endToEndHeaders(req.rawHeaders).filter((_, i, all) => !/^(origin|referer)$/i.test(all[i - (i % 2)]!));
      if (req.headers['transfer-encoding']) headers.push('Transfer-Encoding', 'chunked');
      for (let i = 0; i < headers.length; i += 2) if (headers[i]!.toLowerCase() === 'host') headers[i + 1] = base.host;
      return send(base, base.pathname.replace(/\/$/, '') + rest, headers, `${req.method} ${req.url!.replace(/\?.*/, '')}`, local ?? base.hostname);
    }
    const asked = parseAbsolute(req.url);
    if (!asked) return fail(400, 'this address only routes calls between services.');

    const decision = decideRoute(asked.hostname, opts.getRoutes(), opts.portOfRunning);
    if (decision.kind === 'reject') {
      opts.onReject(`Call blocked: ${req.method} ${asked.origin}${asked.pathname} - ${decision.reason}`);
      return fail(502, decision.reason);
    }
    const target = decision.kind === 'forward' ? decision.target : new URL(asked.origin);
    if (LOOPBACK.has(target.hostname) && Number(target.port) === port) return fail(400, 'request loops back to the router.');

    if (decision.kind === 'forward' && !LOOPBACK.has(target.hostname)) opts.onAway?.(asked.hostname.toLowerCase(), target);

    const headers = endToEndHeaders(req.rawHeaders);
    // Node does not frame the body of every method by itself.
    if (req.headers['transfer-encoding']) headers.push('Transfer-Encoding', 'chunked');
    const viaUrl = decision.kind === 'forward' && target.href !== `http://127.0.0.1:${target.port}/`;
    if (viaUrl) {
      for (let i = 0; i < headers.length; i += 2) if (headers[i]!.toLowerCase() === 'host') headers[i + 1] = target.host;
    }
    send(target, target.pathname.replace(/\/$/, '') + asked.pathname + asked.search, headers, `${req.method} ${asked.origin}${asked.pathname}`, asked.hostname, decision.kind === 'forward' && decision.shared);

    function send(to: URL, path: string, headers: string[], call: string, name: string, shared = false): void {
      const secure = to.protocol === 'https:';
      const upstream = (secure ? https : http).request({
        host: to.hostname.replace(/^\[|\]$/g, ''),
        port: to.port || (secure ? 443 : 80),
        method: req.method,
        path,
        headers,
        agent: false,
      });
      upstream.on('response', (reply) => {
        // The shared gateway answers paths it does not know with its web page.
        if (shared && /^text\/html/i.test(reply.headers['content-type'] ?? '')) {
          reply.resume();
          const why = `is not running here, and ${to.hostname} has no copy of it. Start it, or set a URL for it under Hosts.`;
          opts.onReject(`Call failed: ${call} - ${name} ${why}`);
          return fail(502, `${name} ${why}`);
        }
        res.writeHead(reply.statusCode!, reply.statusMessage, endToEndHeaders(reply.rawHeaders));
        reply.pipe(res);
        reply.on('error', () => res.destroy());
      });
      upstream.on('error', (error: NodeJS.ErrnoException) => {
        if (res.destroyed) return;
        const why = error.code === 'ECONNREFUSED' ? 'is not accepting connections yet' : `failed: ${error.message}`;
        opts.onReject(`Call failed: ${call} - ${name} ${why}`);
        fail(502, `${name} ${why}`);
      });
      res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
      req.pipe(upstream);
    }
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
