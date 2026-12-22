import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import type express from 'express';
import { createApp } from './api/app.ts';
import { attachSocket } from './api/ws.ts';
import { ConfigStore, maskConfig } from './core/config.ts';
import { LocalContainers, type Compose } from './core/containers.ts';
import { Orchestrator, type Timings } from './core/orchestrator.ts';
import { SurvivorStore } from './core/processes.ts';
import { availableMemoryMb, LOW_MEMORY_MB } from './core/system.ts';
import type { ServiceRunner } from './runners/types.ts';
import type { DashboardState } from './types.ts';

export async function startDashboard(options: {
  /** Holds config.json and .runtime/. */
  home: string; port: number; devPort?: number; clientDir?: string; runners: ServiceRunner[]; timings?: Partial<Timings>;
  /** Runs docker compose. Without it, local Kafka and Redis are shown as unavailable. */
  compose?: Compose;
  /** Tells the terminal how the start is going. */
  log?: (message: string) => void;
}) {
  // Requests that arrive while the folder is still being scanned wait for the app.
  const app = Promise.withResolvers<express.Express>();
  const server = createServer((req, res) => void app.promise.then((handle) => handle(req, res)));
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE'
      ? new Error(`Port ${options.port} is already in use. Is the dashboard already running? Set DASHBOARD_PORT to use another port.`) : error));
    server.listen({ port: options.port, host: '127.0.0.1' }, resolve);
  });

  const notices: string[] = [];
  const config = await ConfigStore.open(path.join(options.home, 'config.json'));
  if (config.recoveredFrom) notices.push(`The saved settings could not be read, so the dashboard started with empty ones. The old file is kept at ${config.recoveredFrom}.`);
  const store = new SurvivorStore(path.join(options.home, '.runtime', 'processes.json'));
  let survivors = await store.findSurvivors();
  const containers = new LocalContainers(options.compose ?? (() => Promise.reject(Object.assign(new Error('No Docker'), { code: 'ENOENT' }))));
  void containers.refresh();
  const orchestrator = new Orchestrator({ config, runners: options.runners, survivors: store, timings: options.timings, ensureLocal: (name) => containers.ensure(name) });
  let scanned = () => {};
  /** The page opens at once and shows a skeleton; everything it asks for waits for the first scan. */
  const ready = new Promise<void>((resolve) => { scanned = resolve; });

  const serverId = randomUUID();
  let memory = { mb: 0, at: 0 };
  const state = async (): Promise<DashboardState> => {
    await ready;
    if (Date.now() - memory.at > 3000) memory = { mb: await availableMemoryMb(), at: Date.now() };
    const services = orchestrator.views();
    const masked = maskConfig(config.get());
    return {
      serverId, config: masked, services: services.map((s) => ({ ...s, config: masked.services[s.service.id]! })),
      scanErrors: orchestrator.scanErrors, survivors, notices, containers: containers.view(), freeMemoryMb: memory.mb, lowMemory: memory.mb < LOW_MEMORY_MB,
    };
  };

  const trustedPorts = [options.port, ...(options.devPort ? [options.devPort] : [])];
  const socket = attachSocket(server, { orchestrator, trustedPorts, state });
  app.resolve(createApp({
    config, orchestrator, containers, trustedPorts, ready, state, clientDir: options.clientDir ?? '', changed: socket.broadcast,
    async stopSurvivor(pid) {
      if (!survivors.some((s) => s.pid === pid)) return false;
      await store.stopSurvivor(pid).catch(() => {});
      survivors = survivors.filter((s) => s.pid !== pid);
      socket.broadcast();
      return true;
    },
  }));

  containers.on('change', socket.broadcast);
  const watchDocker = setInterval(() => { if (socket.clients()) void containers.refresh(); }, 5000);

  const log = options.log ?? (() => {});
  const { rootDir } = config.get();
  const began = Date.now();
  if (rootDir) log(`Looking for services in ${rootDir}`);
  await orchestrator.rescan().catch((error: Error) => { notices.push(`The root folder could not be scanned: ${error.message}`); });
  scanned();
  const found = orchestrator.views().length;
  if (rootDir) log(`Found ${found} ${found === 1 ? 'service' : 'services'} in ${((Date.now() - began) / 1000).toFixed(1)}s`);
  for (const notice of notices) log(notice);
  for (const e of orchestrator.scanErrors) log(`${e.dir} could not be scanned: ${e.message}`);
  for (const s of survivors) log(`${s.serviceId} is still running from an earlier session (pid ${s.pid})`);

  let closing: Promise<void> | undefined;
  return {
    config, orchestrator,
    clients: socket.clients,
    close: () => closing ??= (async () => {
      clearInterval(watchDocker);
      // Services first, so they do not lose Kafka or Redis while stopping.
      await orchestrator.close();
      await containers.close();
      socket.close();
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    })(),
  };
}

export type Dashboard = Awaited<ReturnType<typeof startDashboard>>;

/** Stops every service before leaving. A second signal, sent later, stops waiting for them. */
export function stopOnSignals(dashboard: Dashboard): void {
  let first = 0;
  const onSignal = () => {
    if (!first) {
      first = Date.now();
      console.log('Stopping services. Press Ctrl+C again to force.');
      void dashboard.close().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
    } else if (Date.now() - first > 1500) {
      // npm and terminals often deliver one Ctrl+C twice, so an immediate repeat is ignored.
      dashboard.orchestrator.killAll();
      process.exit(1);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, onSignal);
}
