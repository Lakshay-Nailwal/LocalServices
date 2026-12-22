import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CommandStep, RuntimeConfig, ServiceRunner } from '../runners/types.ts';
import type { DashboardConfig, DetectedService, Environment, LocalName, Phase, ServiceStatus, ServiceView, Target } from '../types.ts';
import { BuildQueue } from './buildQueue.ts';
import { maskValue, type ConfigStore } from './config.ts';
import { LOCAL_ADDRESS, LOCAL_LABEL, LOCAL_NAMES } from './containers.ts';
import { discover, effectiveRoutes, reconcile, resolveRoutes, type SharedGateway } from './discovery.ts';
import { GitError, pull, switchBranch, type GitResult } from './git.ts';
import { DB_KEYS, environmentOf, environmentValues, KAFKA_KEY, PROD_CONFIRMATION, REDIS_KEY } from './environments.ts';
import { probe } from './health.ts';
import { LogBuffer } from './logBuffer.ts';
import { checkPort } from './ports.ts';
import { killNow, launch, type Running, type SurvivorStore } from './processes.ts';
import { startProxy } from './proxy.ts';
import { gitBranch, groupMemoryMb } from './system.ts';

export interface Timings { pollMs: number; graceMs: number; slowStartMs: number }
/** `confirm` must hold what the user typed to allow the prod database. */
export type StartOptions = { skipBuild?: boolean; confirm?: string };
type StartErrorCode = 'CONFIRM_PROD' | 'PORT_IN_USE' | 'UNKNOWN_SERVICE' | 'BAD_CONFIG' | 'CLOSING';
export class StartError extends Error {
  code: StartErrorCode;
  constructor(code: StartErrorCode, message: string) { super(message); this.code = code; }
}

/** Why a run ended, in words for the user. */
class RunFailure extends Error {
  exitCode: number | null;
  constructor(message: string, exitCode: number | null = null) { super(message); this.exitCode = exitCode; }
}

interface Run { environment: Environment; abort: AbortController; port: number; fingerprint: string; pid: number | null; done: Promise<void> }
interface Entry {
  service: DetectedService; log: LogBuffer; queue: Promise<unknown>;
  status: ServiceStatus; phase?: Phase; detail?: string; exitCode?: number | null; slowStart: boolean;
  run: Run | null; branch: string | null; memoryMb: number | null; targets: Target[];
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const LOCAL_GROUP: Record<LocalName, string> = { kafka: 'messaging', redis: 'cache' };
const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));

/** The dashboard's own variables, and those npm adds, are not the services' business. */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const base = Object.entries(process.env).filter(([k]) => !/^(DASHBOARD_|npm_|INIT_CWD$)/i.test(k));
  return { ...Object.fromEntries(base), ...extra };
}

/** Owns every service process. Emits 'change' when anything in views() may differ. */
export class Orchestrator extends EventEmitter<{ change: [] }> {
  #config: ConfigStore;
  #runners: ServiceRunner[];
  #survivors: SurvivorStore;
  #timings: Timings;
  #ensureLocal: (name: LocalName) => Promise<void>;
  #entries = new Map<string, Entry>();
  #builds = new BuildQueue();
  /** The git action under way in each repo. Builds there wait for it. */
  #git = new Map<string, { doing: string; done: Promise<void> }>();
  #timers: NodeJS.Timeout[];
  #scan: Promise<void> = Promise.resolve();
  #closing = false;
  scanErrors: { dir: string; message: string }[] = [];

  constructor(deps: { config: ConfigStore; runners: ServiceRunner[]; survivors: SurvivorStore; timings?: Partial<Timings>; ensureLocal?: (name: LocalName) => Promise<void> }) {
    super();
    this.#config = deps.config;
    this.#runners = deps.runners;
    this.#survivors = deps.survivors;
    this.#ensureLocal = deps.ensureLocal ?? (async () => {});
    this.#timings = { pollMs: 2000, graceMs: 10_000, slowStartMs: 180_000, ...deps.timings };
    this.#timers = [setInterval(() => void this.#measure(), 5000)];
    for (const t of this.#timers) t.unref();
  }

  /** Stops every service and accepts no new starts, so nothing outlives the dashboard. */
  async close(): Promise<void> {
    this.#closing = true;
    for (const t of this.#timers) clearInterval(t);
    await this.stopAll();
  }

  rescan(): Promise<void> {
    const next = this.#scan.then(async () => {
      const { rootDir } = this.#config.get();
      const { services, errors } = rootDir ? await discover(rootDir, this.#runners) : { services: [], errors: [] };
      this.scanErrors = errors;
      await this.#config.update((c) => reconcile(c, services));
      const found = new Map(services.map((s) => [s.id, s]));
      for (const [id, entry] of this.#entries) if (!found.has(id) && !entry.run) this.#entries.delete(id);
      for (const service of services) {
        const entry = this.#entries.get(service.id);
        if (entry) entry.service = service;
        else this.#entries.set(service.id, { service, log: new LogBuffer(), queue: Promise.resolve(), status: 'Stopped', slowStart: false, run: null, branch: null, memoryMb: null, targets: [] });
      }
      await this.refresh();
    });
    this.#scan = next.catch(() => {});
    return next;
  }

  /** Re-reads branches and connection targets. Call after a settings change. */
  async refresh(opts: { branches: boolean } = { branches: true }): Promise<void> {
    const config = this.#config.get();
    const branches = new Map<string, Promise<string | null>>();
    await Promise.all([...this.#entries.values()].map(async (e) => {
      const dir = e.service.repoDir;
      if (opts.branches) {
        if (!branches.has(dir)) branches.set(dir, gitBranch(dir));
        e.branch = await branches.get(dir)!;
      }
      e.targets = (await this.#runnerOf(e.service).describeTargets?.(e.service, this.#runtime(e.service, config, 0)).catch(() => [])) ?? [];
    }));
    this.emit('change');
  }

  views(): ServiceView[] {
    const config = this.#config.get();
    return [...this.#entries.values()].filter((e) => config.services[e.service.id]).map((e) => ({
      service: e.service, config: config.services[e.service.id]!,
      status: e.status, phase: e.phase, detail: e.detail, slowStart: e.slowStart, exitCode: e.exitCode,
      runsOn: e.run?.environment,
      restartNeeded: e.run !== null && e.run.fingerprint !== this.#fingerprint(e.service, config),
      branch: e.branch, git: this.#git.get(e.service.repoDir)?.doing, memoryMb: e.memoryMb, targets: e.targets,
    })).sort((a, b) => a.service.id.localeCompare(b.service.id));
  }

  logs(id: string): LogBuffer { return this.#entry(id).log; }

  /** Resolves once the start is accepted. Progress then shows in views(). */
  async start(id: string, opts: StartOptions = {}): Promise<void> {
    const entry = this.#entry(id);
    return this.#inOrder(entry, async () => {
      if (entry.run) return;
      if (this.#closing) throw new StartError('CLOSING', 'The dashboard is closing.');
      const config = this.#config.get();
      this.#requireProductionReady(entry.service, config, opts);
      const port = config.services[id]!.port;
      await this.#requireFreePort(port);
      const run: Run = { environment: environmentOf(config, id), abort: new AbortController(), port, fingerprint: this.#fingerprint(entry.service, config), pid: null, done: Promise.resolve() };
      entry.run = run;
      Object.assign(entry, { exitCode: undefined, slowStart: false });
      this.#set(entry, 'Starting', { phase: 'building' });
      run.done = this.#live(entry, run, config, opts);
    });
  }

  /** Resolves once the processes are gone. */
  async stop(id: string): Promise<void> {
    const entry = this.#entry(id);
    if (entry.run) {
      entry.run.abort.abort();
      this.#set(entry, entry.status, { phase: entry.phase, detail: 'Stopping' });
    }
    return this.#inOrder(entry, async () => {
      entry.run?.abort.abort();
      await entry.run?.done;
      if (entry.status === 'Crashed') this.#set(entry, 'Stopped');
    });
  }

  async restart(id: string, opts: StartOptions = {}): Promise<void> {
    // Refused before the stop, so a missing confirmation does not cost a running service.
    this.#requireProductionReady(this.#entry(id).service, this.#config.get(), opts);
    const stopped = this.stop(id);
    const started = this.start(id, opts);
    await Promise.all([stopped, started]);
  }

  async stopAll(): Promise<void> { await Promise.all([...this.#entries.keys()].map((id) => this.stop(id))); }

  pull(id: string): Promise<string> { return this.#onRepo(id, 'Pulling from origin', pull); }
  switchBranch(id: string, branch: string): Promise<string> { return this.#onRepo(id, 'Switching branch', (dir) => switchBranch(dir, branch)); }

  /** Changes the source of every service in the repo, so never while one of them is being built. */
  async #onRepo(id: string, doing: string, job: (dir: string) => Promise<GitResult>): Promise<string> {
    const { service: { repoDir }, log } = this.#entry(id);
    const same = () => [...this.#entries.values()].filter((e) => e.service.repoDir === repoDir);
    if (this.#closing) throw new GitError('The dashboard is closing.');
    if (this.#git.has(repoDir)) throw new GitError('Git is still busy in this repo.');
    if (same().some((e) => e.run && e.phase === 'building')) throw new GitError('This repo is being built. Wait for the build, or stop it first.');
    let finish = () => {};
    this.#git.set(repoDir, { doing, done: new Promise((resolve) => { finish = resolve; }) });
    this.emit('change');
    try {
      const { message, moved } = await job(repoDir);
      log.system(message);
      // What runs was built from the old source. Starts that wait for this will build the new one.
      if (moved) for (const e of same()) if (e.run && e.phase !== 'building') e.run.fingerprint = 'source changed';
      // Another branch may hold other modules, ports or settings.
      await this.rescan().catch((error) => log.system(`The folder could not be scanned: ${messageOf(error)}`));
      return message;
    } catch (error) {
      for (const line of messageOf(error).split('\n')) log.system(line);
      throw error;
    } finally {
      this.#git.delete(repoDir);
      finish();
      this.emit('change');
    }
  }

  /** Last resort when the user will not wait: ends everything at once. */
  killAll(): void {
    for (const { run } of this.#entries.values()) if (run?.pid) killNow(run.pid);
  }

  /** One whole run, from build to exit. Never rejects. */
  async #live(entry: Entry, run: Run, config: DashboardConfig, opts: StartOptions): Promise<void> {
    let { service } = entry;
    const { log } = entry;
    const { signal } = run.abort;
    const saved = config.services[service.id]!;
    let running: Running | null = null;
    let proxy: Awaited<ReturnType<typeof startProxy>> | null = null;
    let slow: NodeJS.Timeout | undefined;
    let failure: RunFailure | null = null;
    // Ends whatever is running now, so waiting for its exit also ends.
    signal.addEventListener('abort', () => void running?.stop(this.#timings.graceMs));

    const execute = async (step: CommandStep, env: Record<string, string>): Promise<number | null> => {
      signal.throwIfAborted();
      log.system(`$ ${maskValue('command', [step.command, ...step.args].join(' '))}`);
      const current = launch(step, childEnv(env), log);
      running = current;
      run.pid = current.pid > 0 ? current.pid : null;
      if (run.pid) await this.#survivors.add(service.id, run.pid).catch(() => {});
      try {
        const code = await current.exited;
        return code;
      } finally {
        await current.stop(this.#timings.graceMs);
        running = null;
        if (run.pid) await this.#survivors.remove(run.pid).catch(() => {});
        run.pid = null;
      }
    };

    try {
      const git = this.#git.get(service.repoDir);
      if (git) {
        this.#set(entry, 'Starting', { phase: 'building', detail: 'Waiting for git' });
        await Promise.race([git.done, aborted(signal)]);
        service = entry.service;
        run.fingerprint = this.#fingerprint(service, config);
      }
      const gateway = await this.#runnerOf(service).gateway?.(service, this.#runtime(service, config, 0));
      // Prod data must not flow into the shared services of another environment.
      const shared = run.environment === 'prod' ? null : await this.#sharedGateway(config);
      const away = new Map<string, string>();
      proxy = await startProxy({
        gateway: gateway && { ...gateway, paths: () => [...this.#entries.values()].flatMap((e) => (e.service.gatewayPaths ?? []).map((path) => ({ path, serviceId: e.service.id, environment: environmentOf(this.#config.get(), e.service.id) }))) },
        getRoutes: () => {
          const services = [...this.#entries.values()].map((e) => e.service);
          return resolveRoutes(effectiveRoutes(this.#config.get(), services), this.#config.get(), services, run.environment, shared);
        },
        onAway: (host, target) => {
          if (away.get(host) === target.href) return;
          away.set(host, target.href);
          log.system(`${host} is not running here, so calls to it go to ${target.host}${target.pathname}`);
        },
        portOfRunning: (id) => this.#entries.get(id)?.run?.port ?? null,
        onReject: (message) => log.system(message),
      });
      const runner = this.#runnerOf(service);
      const rc = this.#runtime(service, config, proxy.port);
      const env = await runner.getEnv(service, rc);
      for (const warning of env.warnings) log.system(`Warning: ${warning}`);

      for (const name of LOCAL_NAMES) {
        if (!config.local[name] || !service.propertyHints.some((h) => h.group === LOCAL_GROUP[name])) continue;
        signal.throwIfAborted();
        this.#set(entry, 'Starting', { phase: 'building', detail: `Waiting for local ${LOCAL_LABEL[name]}` });
        await Promise.race([this.#ensureLocal(name), aborted(signal)]);
      }
      this.#set(entry, 'Starting', { phase: 'building' });

      let step: CommandStep;
      if (saved.commandOverride?.trim()) {
        step = { command: saved.commandOverride, args: [], cwd: service.repoDir, shell: true };
        env.run.LOCAL_PROXY_PORT = String(proxy.port);
      } else {
        const plan = await runner.buildCommand(service, rc);
        if (!opts.skipBuild) {
          await this.#builds.run(service.repoDir, signal, async () => {
            for (const prepare of plan.prepare) {
              const code = await execute(prepare, env.prepare);
              signal.throwIfAborted();
              if (code !== 0) throw new RunFailure(`Build failed (exit code ${code ?? 'none'})`, code);
            }
          });
        }
        step = await plan.resolveRun();
      }
      signal.throwIfAborted();
      // The build may have taken minutes, long enough for something else to take the port.
      await this.#requireFreePort(run.port);
      signal.throwIfAborted();
      this.#set(entry, 'Starting', { phase: 'booting' });
      slow = setTimeout(() => { entry.slowStart = true; this.emit('change'); }, this.#timings.slowStartMs);
      const booting = Date.now();
      const ended = new AbortController();
      const exit = execute(step, env.run);
      void this.#watchHealth(entry, run, AbortSignal.any([signal, ended.signal]), () => {
        clearTimeout(slow);
        log.system(`${service.id} loaded successfully in ${Math.round((Date.now() - booting) / 1000)}s. Open http://localhost:${run.port}`);
      });
      const code = await exit.finally(() => ended.abort());
      if (!signal.aborted) throw new RunFailure(code === null ? 'Ended by a signal' : `Exited with code ${code}`, code);
    } catch (error) {
      if (!signal.aborted) failure = error instanceof RunFailure ? error : new RunFailure(messageOf(error));
    } finally {
      clearTimeout(slow);
      await proxy?.close();
      for (let i = 0; signal.aborted && i < 40 && !(await checkPort(run.port)).free; i++) await sleep(50);
      Object.assign(entry, { run: null, memoryMb: null, slowStart: false, exitCode: failure?.exitCode });
      if (failure) log.system(failure.message);
      this.#set(entry, failure ? 'Crashed' : 'Stopped', { detail: failure?.message });
    }
  }

  /** Known from a UI project, whose settings hold the address. Without one, nothing is replaced. */
  async #sharedGateway(config: DashboardConfig): Promise<SharedGateway | null> {
    for (const { service } of this.#entries.values()) {
      const gateway = await this.#runnerOf(service).gateway?.(service, this.#runtime(service, config, 0)).catch(() => null);
      if (gateway) return gateway;
    }
    return null;
  }

  async #watchHealth(entry: Entry, run: Run, signal: AbortSignal, onHealthy: () => void): Promise<void> {
    const path = this.#runnerOf(entry.service).healthPath?.(entry.service) ?? null;
    while (!signal.aborted) {
      const result = await probe(run.port, path, { signal });
      if (signal.aborted) return;
      if (result === 'healthy') {
        onHealthy();
        entry.slowStart = false;
        this.#set(entry, 'Healthy');
        return;
      }
      if (entry.detail !== result.waiting) this.#set(entry, 'Starting', { phase: 'booting', detail: result.waiting });
      await sleep(this.#timings.pollMs, undefined, { signal }).catch(() => {});
    }
  }

  #set(entry: Entry, status: ServiceStatus, more: { phase?: Phase; detail?: string } = {}): void {
    entry.status = status;
    entry.phase = more.phase;
    entry.detail = more.detail;
    this.emit('change');
  }

  /** Runs one service's operations one after another. */
  #inOrder(entry: Entry, job: () => Promise<void>): Promise<void> {
    const next = entry.queue.then(job);
    entry.queue = next.catch(() => {});
    return next;
  }

  #entry(id: string): Entry {
    const entry = this.#entries.get(id);
    if (!entry) throw new StartError('UNKNOWN_SERVICE', `There is no service called ${id}.`);
    return entry;
  }

  #runnerOf(service: DetectedService): ServiceRunner {
    const runner = this.#runners.find((r) => r.type === service.runnerType);
    if (!runner) throw new StartError('BAD_CONFIG', `No runner handles ${service.runnerType}.`);
    return runner;
  }

  #requireProductionReady(service: DetectedService, config: DashboardConfig, opts: StartOptions): void {
    if (environmentOf(config, service.id) !== 'prod') return;
    const refuse = (why: string): never => { throw new StartError('BAD_CONFIG', why); };
    const runner = this.#runnerOf(service);
    const problem = runner.productionProblem ? runner.productionProblem(service) : `${service.runnerLabel} services cannot be kept from writing to the prod database.`;
    if (problem) refuse(problem);
    if (config.services[service.id]!.commandOverride?.trim()) refuse('A custom start command cannot be used with Prod.');
    const values = environmentValues(config, 'prod');
    if (DB_KEYS.some((k) => !values[k]?.trim())) refuse('Enter the database URL, username and password for Prod in Global settings.');
    for (const [name, key] of [['kafka', KAFKA_KEY], ['redis', REDIS_KEY]] as const) {
      const used = service.propertyHints.some((h) => h.group === LOCAL_GROUP[name]);
      if (used && !config.local[name] && !values[key]?.trim()) refuse(`Prod uses the ${LOCAL_LABEL[name]} of Staging. Enter it in Global settings, or switch ${LOCAL_LABEL[name]} to Local.`);
    }
    if (opts.confirm !== PROD_CONFIRMATION) throw new StartError('CONFIRM_PROD', `Type ${PROD_CONFIRMATION} to start ${service.id} on the prod database.`);
  }

  async #requireFreePort(port: number): Promise<void> {
    const result = await checkPort(port);
    if (!result.free) throw new StartError('PORT_IN_USE', `Port ${port} is already in use${result.holder ? ` by ${result.holder}` : ''}. Stop it, or choose another port.`);
  }

  #runtime(service: DetectedService, config: DashboardConfig, proxyPort: number): RuntimeConfig {
    const saved = config.services[service.id]!;
    const environment = environmentOf(config, service.id);
    const mapped: Record<string, string> = {};
    for (const [name, target] of Object.entries(config.envMappings)) {
      const port = config.services[target]?.port;
      if (port) mapped[name] = `http://localhost:${port}`;
    }
    return {
      port: saved.port, proxyPort,
      settings: { ...service.defaultSettings, ...saved.settings },
      environment, production: environment === 'prod',
      globalEnv: { ...config.globalEnv, ...Object.fromEntries(Object.entries(environmentValues(config, environment)).filter(([, v]) => v.trim())) }, local: Object.fromEntries(LOCAL_NAMES.filter((n) => config.local[n]).map((n) => [n, LOCAL_ADDRESS[n]])), env: { ...mapped, ...saved.env }, properties: saved.properties,
    };
  }

  #fingerprint(service: DetectedService, config: DashboardConfig): string {
    const effective = [this.#runtime(service, config, 0), config.services[service.id]!.commandOverride?.trim() || null];
    const sorted = JSON.stringify(effective, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
    return createHash('sha256').update(sorted).digest('hex');
  }

  async #measure(): Promise<void> {
    const running = [...this.#entries.values()].filter((e) => e.run?.pid);
    if (!running.length) return;
    const memory = await groupMemoryMb(running.map((e) => e.run!.pid!));
    for (const e of running) e.memoryMb = (e.run?.pid && memory.get(e.run.pid)) || null;
    this.emit('change');
  }
}
