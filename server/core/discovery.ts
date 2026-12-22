import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ServiceRunner } from '../runners/types.ts';
import type { DashboardConfig, DetectedService, HostRoute } from '../types.ts';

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
