import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ServiceRunner } from '../runners/types.ts';
import type { DashboardConfig, DetectedService, Environment, HostRoute } from '../types.ts';
import { environmentOf } from './environments.ts';

const FIRST_PORT = 8081;

export async function discover(rootDir: string, runners: ServiceRunner[]): Promise<{ services: DetectedService[]; errors: { dir: string; message: string }[] }> {
  const entries = await readdir(rootDir);
  const errors: { dir: string; message: string }[] = [];
  const found = await Promise.all(entries.filter((n) => !n.startsWith('.') && n !== 'node_modules').map(async (name) => {
    const dir = path.join(rootDir, name);
    try {
      if (!(await stat(dir)).isDirectory()) return [];
      for (const runner of runners) {
        const services = await runner.detect(dir);
        if (services.length) return services;
      }
    } catch (error) {
      errors.push({ dir: name, message: error instanceof Error ? error.message : String(error) });
    }
    return [];
  }));
  return { services: found.flat().sort((a, b) => a.id.localeCompare(b.id)), errors: errors.sort((a, b) => a.dir.localeCompare(b.dir)) };
}

/** Gives new services a port. Settings of services that are gone are kept for when they return. */
export function reconcile(config: DashboardConfig, services: DetectedService[]): void {
  const used = new Set(Object.values(config.services).map((s) => s.port));
  let port = FIRST_PORT;
  for (const { id, preferredPort } of services) {
    if (Object.hasOwn(config.services, id)) continue;
    while (used.has(port)) port++;
    const chosen = preferredPort && !used.has(preferredPort) ? preferredPort : port;
    used.add(chosen);
    config.services[id] = { port: chosen, selected: false, settings: {}, env: {}, properties: {} };
  }
}

export function automaticRoutes(services: DetectedService[]): Record<string, HostRoute> {
  return Object.fromEntries(services.flatMap((s) => s.hostAliases.map((host) => [host.toLowerCase(), { serviceId: s.id }])));
}

export function effectiveRoutes(config: DashboardConfig, services: DetectedService[]): Record<string, HostRoute> {
  const routes = automaticRoutes(services);
  for (const [host, saved] of Object.entries(config.hostRoutes)) routes[host] = { ...routes[host], ...saved };
  return routes;
}

/** The shared gateway of each environment that a stopped service may be replaced with. Never Prod. */
export interface SharedGateway { prefix: string; shared: Record<Exclude<Environment, 'prod'>, string> }

/** A route as the proxy uses it: one address, and whether the dashboard worked it out by itself. */
export interface ResolvedRoute { serviceId?: string; url?: string; shared?: boolean }

/**
 * Picks the address for one environment: the one chosen for the service behind the host, or for a host that is not
 * in the folder, that of the caller. A URL from the settings comes first, then the shared copy.
 */
export function resolveRoutes(routes: Record<string, HostRoute>, config: DashboardConfig, services: DetectedService[], caller: Environment, gateway: SharedGateway | null): Record<string, ResolvedRoute> {
  return Object.fromEntries(Object.entries(routes).map(([host, { serviceId, url, stagingUrl }]): [string, ResolvedRoute] => {
    const environment = serviceId ? environmentOf(config, serviceId) : caller;
    const path = services.find((s) => s.id === serviceId)?.gatewayPaths?.find((p) => gateway && p.startsWith(`${gateway.prefix}/`));
    const base = { ...(serviceId ? { serviceId } : {}) };
    const own = environment === 'qa2' ? url : stagingUrl;
    if (own) return [host, { ...base, url: own }];
    if (gateway && path && environment !== 'prod') return [host, { ...base, url: gateway.shared[environment] + path.slice(gateway.prefix.length), shared: true }];
    return [host, { ...base, ...(url ? { url } : {}) }];
  }));
}
