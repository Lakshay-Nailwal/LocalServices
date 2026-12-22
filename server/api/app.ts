import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import express, { type ErrorRequestHandler } from 'express';
import { ConfigError, unmaskInto, type ConfigStore } from '../core/config.ts';
import { LOCAL_NAMES, type LocalContainers } from '../core/containers.ts';
import { ENVIRONMENTS } from '../core/environments.ts';
import { GitError } from '../core/git.ts';
import { StartError, type Orchestrator } from '../core/orchestrator.ts';
import type { DashboardState, Environment, HostRoute, LocalName, ServiceConfig, StartResult } from '../types.ts';
import { isTrusted } from './security.ts';

export interface AppDeps {
  config: ConfigStore;
  orchestrator: Orchestrator;
  containers: LocalContainers;
  trustedPorts: number[];
  /** Settles after the first scan. */
  ready: Promise<void>;
  clientDir: string;
  state(): Promise<DashboardState>;
  changed(): void;
  /** False when the process is not one of the listed survivors. */
  stopSurvivor(pid: number): Promise<boolean>;
}

type Body = Record<string, unknown>;
const isObject = (v: unknown): v is Body => typeof v === 'object' && v !== null && !Array.isArray(v);
const requireObject = (v: unknown, what: string): Body => {
  if (!isObject(v)) throw new ConfigError(`${what} must be an object.`);
  return v;
};
const textMap = (v: unknown, what: string) => requireObject(v, what) as Record<string, string>;
const idList = (body: unknown): string[] => {
  const ids = isObject(body) ? body.ids : undefined;
  if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) throw new ConfigError('"ids" must be a list of service names.');
  return ids;
};
const startOptions = (body: unknown) => ({ skipBuild: isObject(body) && body.skipBuild === true, confirm: isObject(body) && typeof body.confirm === 'string' ? body.confirm : undefined });
const report = (error: unknown) => (error instanceof StartError ? { error: error.message, code: error.code } : { error: error instanceof Error ? error.message : String(error), code: 'ERROR' });

export function createApp(deps: AppDeps): express.Express {
  const { config, orchestrator } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (isTrusted(req, deps.trustedPorts)) next();
    else res.status(403).json({ error: 'Only the dashboard page may use this address.', code: 'FORBIDDEN' });
  });
  app.use('/api', express.json({ limit: '1mb' }), async (_req, _res, next) => { await deps.ready; next(); });

  const known = (id: string) => { orchestrator.logs(id); return id; };
  const reply = async (res: express.Response) => res.json(await deps.state());

  app.get('/api/state', async (_req, res) => { await reply(res); });

  app.put('/api/root', async (req, res) => {
    const rootDir: unknown = isObject(req.body) ? req.body.rootDir : undefined;
    const found = typeof rootDir === 'string' && path.isAbsolute(rootDir) && (await stat(rootDir).catch(() => null))?.isDirectory();
    if (!found) throw new ConfigError('Enter the full path of a folder that exists.');
    await config.update((c) => { c.rootDir = path.normalize(rootDir as string); });
    await orchestrator.rescan();
    await reply(res);
  });
  app.post('/api/rescan', async (_req, res) => { await orchestrator.rescan(); await reply(res); });

  app.patch('/api/config', async (req, res) => {
    const body = requireObject(req.body, 'Settings');
    await config.update((c) => {
      if (body.globalEnv !== undefined) c.globalEnv = unmaskInto(textMap(body.globalEnv, 'Global variables'), c.globalEnv);
      if (body.environments !== undefined) for (const [name, values] of Object.entries(requireObject(body.environments, 'The environments'))) {
        if (!ENVIRONMENTS.includes(name as Environment)) throw new ConfigError(`There is no environment called ${name}.`);
        c.environments[name as Environment] = unmaskInto(textMap(values, 'Addresses'), c.environments[name as Environment]);
      }
      if (body.local !== undefined) c.local = { ...c.local, ...requireObject(body.local, 'The local choices') };
      if (body.envMappings !== undefined) c.envMappings = textMap(body.envMappings, 'Mapped variables');
      if (body.hostRoutes !== undefined) {
        const routes = Object.entries(requireObject(body.hostRoutes, 'Hosts')).map(([host, value]): [string, HostRoute] => {
          const { serviceId, url, stagingUrl } = requireObject(value, `The route for "${host}"`) as HostRoute;
          const real = url ? unmaskInto({ url }, { url: c.hostRoutes[host]?.url ?? '' }).url : undefined;
          const staging = stagingUrl ? unmaskInto({ url: stagingUrl }, { url: c.hostRoutes[host]?.stagingUrl ?? '' }).url : undefined;
          return [host, { ...(serviceId ? { serviceId } : {}), ...(real ? { url: real } : {}), ...(staging ? { stagingUrl: staging } : {}) }];
        });
        c.hostRoutes = Object.fromEntries(routes);
      }
    });
    await orchestrator.refresh({ branches: false });
    await reply(res);
  });

  app.patch('/api/services/:id', async (req, res) => {
    const id = known(req.params.id);
    const body = requireObject(req.body, 'Settings') as Partial<ServiceConfig>;
    await config.update((c) => {
      const s = c.services[id]!;
      if (body.port !== undefined) s.port = body.port;
      if (body.environment !== undefined) s.environment = body.environment;
      if (body.selected !== undefined) s.selected = body.selected;
      for (const key of ['settings', 'env', 'properties'] as const) {
        if (body[key] !== undefined) s[key] = unmaskInto(textMap(body[key], `The ${key}`), s[key]);
      }
      if (body.commandOverride !== undefined) {
        const command = unmaskInto({ command: body.commandOverride }, { command: s.commandOverride ?? '' }).command;
        if (typeof command === 'string' && !command.trim()) delete s.commandOverride;
        else s.commandOverride = command;
      }
    });
    if (Object.keys(body).some((k) => k !== 'selected')) await orchestrator.refresh({ branches: false });
    else deps.changed();
    await reply(res);
  });

  app.post('/api/services/:id/start', async (req, res) => { await orchestrator.start(req.params.id, startOptions(req.body)); res.status(202).json({}); });
  app.post('/api/services/:id/restart', async (req, res) => { await orchestrator.restart(req.params.id, startOptions(req.body)); res.status(202).json({}); });
  app.post('/api/services/:id/stop', (req, res) => { void orchestrator.stop(known(req.params.id)); res.status(202).json({}); });
  app.post('/api/services/:id/pull', async (req, res) => { res.json({ message: await orchestrator.pull(req.params.id) }); });
  app.post('/api/services/:id/switch', async (req, res) => {
    const branch: unknown = isObject(req.body) ? req.body.branch : undefined;
    if (typeof branch !== 'string') throw new ConfigError('Enter a branch name.');
    res.json({ message: await orchestrator.switchBranch(req.params.id, branch) });
  });
  app.delete('/api/services/:id/logs', (req, res) => { orchestrator.logs(req.params.id).clear(); res.status(204).end(); });

  app.post('/api/start', async (req, res) => {
    const results = await Promise.all(idList(req.body).map((id): Promise<StartResult> =>
      orchestrator.start(id, startOptions(req.body)).then(() => ({ id, ok: true }), (error) => ({ id, ok: false, ...report(error) }))));
    res.status(202).json({ results });
  });
  app.post('/api/stop', (req, res) => {
    for (const id of idList(req.body).map(known)) void orchestrator.stop(id);
    res.status(202).json({});
  });
  app.post('/api/stop-all', (_req, res) => { void orchestrator.stopAll(); res.status(202).json({}); });

  const localName = (name: string): LocalName => {
    if (!LOCAL_NAMES.includes(name as LocalName)) throw new ConfigError(`There is no local ${name}.`);
    return name as LocalName;
  };
  // A download may take minutes, so progress and errors show in the state.
  app.post('/api/containers/:name/start', (req, res) => { void deps.containers.ensure(localName(req.params.name)).catch(() => {}); res.status(202).json({}); });
  app.post('/api/containers/:name/stop', (req, res) => { void deps.containers.stop(localName(req.params.name)); res.status(202).json({}); });

  app.post('/api/survivors/:pid/stop', async (req, res) => {
    if (await deps.stopSurvivor(Number(req.params.pid))) res.status(204).end();
    else res.status(404).json({ error: 'That process is already gone.', code: 'NOT_FOUND' });
  });

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Unknown address.', code: 'NOT_FOUND' }); });
  if (existsSync(deps.clientDir)) app.use(express.static(deps.clientDir));

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error instanceof ConfigError ? 400
      : error instanceof GitError ? 409
      : error instanceof StartError ? { CONFIRM_PROD: 409, PORT_IN_USE: 409, CLOSING: 409, UNKNOWN_SERVICE: 404, BAD_CONFIG: 400 }[error.code]
      : error?.type?.startsWith?.('entity.') ? 400 : 500;
    if (status === 500) console.error(error);
    res.status(status).json(error instanceof ConfigError ? { error: error.message, code: 'BAD_CONFIG' } : status === 400 && !(error instanceof StartError) ? { error: 'The request could not be read.', code: 'BAD_REQUEST' } : report(error));
  };
  app.use(onError);
  return app;
}
