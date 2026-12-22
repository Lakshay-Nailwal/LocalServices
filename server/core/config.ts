import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DashboardConfig } from '../types.ts';
import { ENVIRONMENT_LABEL, ENVIRONMENTS, keysOf } from './environments.ts';

export const MASK = '••••••••';
export class ConfigError extends Error {}

const SECRET = /password|passwd|(^|[^a-z])pass($|[^a-z])|secret|token|credential|api[-_.]?key|access[-_.]?key|private[-_.]?key/i;
export const isSecretKey = (key: string): boolean => SECRET.test(key);

const empty = (): DashboardConfig => ({ version: 1, rootDir: null, globalEnv: {}, environments: { qa2: {}, staging: {}, prod: {} }, local: { kafka: false, redis: false }, hostRoutes: {}, envMappings: {}, services: {} });

function check(ok: unknown, message: string): asserts ok { if (!ok) throw new ConfigError(message); }
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkMap(map: unknown, what: string, name: RegExp): void {
  check(isObject(map), `${what} must be a list of names and values.`);
  for (const [key, value] of Object.entries(map)) {
    check(name.test(key), `"${key}" is not a valid name for ${what}.`);
    check(typeof value === 'string' && !value.includes('\0'), `The value of "${key}" must be text.`);
  }
}

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const PROPERTY = /^[^\s=]+$/;

/** Before there were environments, one set of addresses was kept with the variables. It becomes QA2. */
function moveAddresses(c: DashboardConfig): void {
  c.environments = { ...empty().environments, ...c.environments };
  for (const key of keysOf('qa2')) {
    if (!Object.hasOwn(c.globalEnv, key)) continue;
    c.environments.qa2 = { [key]: c.globalEnv[key]!, ...c.environments.qa2 };
    delete c.globalEnv[key];
  }
}

function validate(c: DashboardConfig): void {
  check(isObject(c) && c.version === 1, 'Unknown config format.');
  check(c.rootDir === null || typeof c.rootDir === 'string', 'The root folder must be a path.');
  checkMap(c.globalEnv, 'global variables', VARIABLE);
  const misplaced = Object.keys(c.globalEnv).find((k) => keysOf('qa2').includes(k));
  check(!misplaced, `${misplaced} belongs to an environment. Set it under QA2, Staging or Prod.`);
  check(isObject(c.environments) && Object.keys(c.environments).length === ENVIRONMENTS.length, 'The environments are not valid.');
  for (const name of ENVIRONMENTS) {
    checkMap(c.environments[name], `${ENVIRONMENT_LABEL[name]} addresses`, VARIABLE);
    const unknown = Object.keys(c.environments[name]).find((k) => !keysOf(name).includes(k));
    check(!unknown, `${unknown} cannot be set for ${ENVIRONMENT_LABEL[name]}.`);
  }
  check(isObject(c.local) && typeof c.local.kafka === 'boolean' && typeof c.local.redis === 'boolean', 'The local Kafka and Redis choices are not valid.');
  checkMap(c.envMappings, 'mapped variables', VARIABLE);
  check(isObject(c.hostRoutes), 'Hosts must be a list.');
  for (const [host, route] of Object.entries(c.hostRoutes)) {
    check(/^[a-z0-9._-]+$/.test(host), `"${host}" is not a valid host name.`);
    check(isObject(route), `The route for "${host}" is not valid.`);
    check(route.serviceId === undefined || typeof route.serviceId === 'string', `The service for "${host}" is not valid.`);
    for (const url of [route.url, route.stagingUrl]) {
      if (url === undefined) continue;
      check(typeof url === 'string' && /^https?:\/\//i.test(url) && URL.canParse(url), `The URL for "${host}" must start with http:// or https://.`);
    }
  }
  check(isObject(c.services), 'Services must be a list.');
  const byPort = new Map<number, string>();
  for (const [id, s] of Object.entries(c.services)) {
    check(isObject(s), `Settings for ${id} are not valid.`);
    check(Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535, `The port for ${id} must be a whole number from 1024 to 65535.`);
    const other = byPort.get(s.port);
    check(!other, `Port ${s.port} is assigned to both ${other} and ${id}.`);
    byPort.set(s.port, id);
    check(typeof s.selected === 'boolean', `Settings for ${id} are not valid.`);
    check(s.environment === undefined || ENVIRONMENTS.includes(s.environment), `Choose QA2, Staging or Prod for ${id}.`);
    checkMap(s.settings, `${id} settings`, PROPERTY);
    checkMap(s.env, `${id} variables`, VARIABLE);
    checkMap(s.properties, `${id} properties`, PROPERTY);
    check(s.commandOverride === undefined || typeof s.commandOverride === 'string', `The start command for ${id} must be text.`);
  }
}

export class ConfigStore {
  #file: string;
  #config: DashboardConfig;
  #queue: Promise<unknown> = Promise.resolve();
  readonly recoveredFrom: string | null;

  private constructor(file: string, config: DashboardConfig, recoveredFrom: string | null) {
    this.#file = file;
    this.#config = config;
    this.recoveredFrom = recoveredFrom;
  }

  static async open(file: string): Promise<ConfigStore> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return new ConfigStore(file, empty(), null);
    }
    try {
      const parsed: unknown = JSON.parse(text);
      check(isObject(parsed), 'The config file must hold an object.');
      const config = { ...empty(), ...parsed } as DashboardConfig;
      moveAddresses(config);
      validate(config);
      return new ConfigStore(file, config, null);
    } catch {
      const backup = `${file}.corrupt-${Date.now()}`;
      await rename(file, backup);
      return new ConfigStore(file, empty(), backup);
    }
  }

  get(): DashboardConfig { return structuredClone(this.#config); }

  update(change: (draft: DashboardConfig) => void): Promise<DashboardConfig> {
    const run = this.#queue.then(async () => {
      const draft = this.get();
      change(draft);
      validate(draft);
      const temp = `${this.#file}.${randomUUID()}.tmp`;
      await mkdir(path.dirname(this.#file), { recursive: true });
      try {
        await writeFile(temp, `${JSON.stringify(draft, null, 2)}\n`, { mode: 0o600 });
        await rename(temp, this.#file);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
      this.#config = draft;
      return this.get();
    });
    this.#queue = run.catch(() => {});
    return run;
  }
}

export function maskValue(key: string, value: string): string {
  if (!value) return value;
  if (isSecretKey(key)) return MASK;
  return value
    .replace(/(:\/\/[^\s/:@?]*:)[^\s/@]+(@)/g, `$1${MASK}$2`)
    .replace(/((?:password|passwd|secret|token)=)("[^"]*"|'[^']*'|[^\s&;]+)/gi, `$1${MASK}`);
}

const maskMap = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, maskValue(k, v)]));

export function maskConfig(c: DashboardConfig): DashboardConfig {
  const out = structuredClone(c);
  out.globalEnv = maskMap(out.globalEnv);
  for (const name of ENVIRONMENTS) out.environments[name] = maskMap(out.environments[name]);
  for (const route of Object.values(out.hostRoutes)) for (const key of ['url', 'stagingUrl'] as const) if (route[key]) route[key] = maskValue('url', route[key]);
  for (const s of Object.values(out.services)) {
    s.env = maskMap(s.env);
    s.properties = maskMap(s.properties);
    s.settings = maskMap(s.settings);
    if (s.commandOverride) s.commandOverride = maskValue('command', s.commandOverride);
  }
  return out;
}

/** Replaces masked values the client sent back with the saved ones. */
export function unmaskInto(incoming: Record<string, string>, saved: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(incoming).map(([key, value]) => {
    const old = Object.hasOwn(saved, key) ? saved[key] : undefined;
    if (old !== undefined && value === maskValue(key, old)) return [key, old];
    if (typeof value === 'string' && value.includes(MASK)) throw new ConfigError(`Type the full value of "${key}" again, including its password.`);
    return [key, value];
  }));
}
