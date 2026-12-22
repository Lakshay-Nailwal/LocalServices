import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseAllDocuments } from 'yaml';
import type { PropertyHint, Target } from '../../types.ts';
import type { RuntimeConfig } from '../types.ts';

const GLOBAL_URL = 'SPRING_DATASOURCE_URL';
const GLOBAL_USER = 'SPRING_DATASOURCE_USERNAME';
const GLOBAL_PASSWORD = 'SPRING_DATASOURCE_PASSWORD';
const GLOBAL_KAFKA = 'SPRING_KAFKA_BOOTSTRAP_SERVERS';
/** Global values that are rewritten to each service's own keys and never passed on as they are. */
export const REWRITTEN = [GLOBAL_URL, GLOBAL_USER, GLOBAL_PASSWORD];

/** The shared values, with the local containers in place of what they replace. */
export function sharedValues(rc: RuntimeConfig): Record<string, string> {
  const [host = '', port = ''] = rc.local?.redis?.split(':') ?? [];
  return {
    ...rc.globalEnv,
    ...(rc.local?.kafka ? { [GLOBAL_KAFKA]: rc.local.kafka } : {}),
    ...(rc.local?.redis ? { SPRING_REDIS_HOST: host, SPRING_REDIS_PORT: port } : {}),
  };
}

type Values = Map<string, string>;

function flatten(node: unknown, prefix: string, out: Values): void {
  if (Array.isArray(node)) {
    if (node.every((v) => typeof v !== 'object')) out.set(prefix, node.join(','));
  } else if (typeof node === 'object' && node !== null) {
    for (const [k, v] of Object.entries(node)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (node !== null && node !== undefined) out.set(prefix, String(node));
}

/** The service's own settings. The values stay inside the runner. */
export async function readOwnConfig(moduleDir: string): Promise<{ values: Values; error?: string }> {
  const values: Values = new Map();
  for (const name of ['application.yml', 'application.yaml']) {
    let text: string;
    try { text = await readFile(path.join(moduleDir, 'src/main/resources', name), 'utf8'); } catch { continue; }
    try {
      for (const doc of parseAllDocuments(text, { uniqueKeys: false })) {
        if (doc.errors.length) throw new Error('invalid');
        const own: Values = new Map();
        flatten(doc.toJS(), '', own);
        // Documents for one profile do not describe a plain local start.
        if ([...own.keys()].some((k) => k === 'spring.profiles' || k.startsWith('spring.config.activate'))) continue;
        for (const [k, v] of own) values.set(k, v);
      }
    } catch {
      return { values: new Map(), error: `${name} could not be read, so database and Kafka settings are not detected.` };
    }
  }
  return { values };
}

const leafOf = (key: string) => key.slice(key.lastIndexOf('.') + 1).toLowerCase().replaceAll('-', '');
const isUrlKey = (key: string) => ['url', 'jdbcurl'].includes(leafOf(key));

export function findHints(values: Values): PropertyHint[] {
  const parentOf = (key: string) => key.slice(0, key.lastIndexOf('.') + 1);
  const databases = new Set([...values].filter(([k, v]) => isUrlKey(k) && (v.startsWith('jdbc:') || leafOf(k) === 'jdbcurl')).map(([k]) => parentOf(k)));
  return [...values.keys()].flatMap((key): PropertyHint[] => {
    const leaf = leafOf(key);
    if (leaf.endsWith('bootstrapservers') || (leaf === 'brokers' && /kafka/i.test(key))) return [{ key, group: 'messaging', secret: false }];
    if (/(^|\.)redis\.host$/i.test(key)) return [{ key, group: 'cache', secret: false }];
    const credential = leaf === 'username' || leaf === 'password';
    if (!isUrlKey(key) && !credential) return [];
    const known = databases.has(parentOf(key)) || /datasource/i.test(key);
    return known ? [{ key, group: 'datasource', secret: leaf === 'password' }] : [];
  });
}

/** The variable that sets a property. Spring accepts dashes left out or written as underscores. */
function variableIn(env: Record<string, string>, key: string): string | undefined {
  const names = ['', '_'].map((dash) => key.replaceAll('-', dash).replaceAll('.', '_').toUpperCase());
  return names.find((name) => Object.hasOwn(env, name));
}
/** The same for a variable set for every service, apart from those applyGlobals translates. */
function sharedVariable(shared: Record<string, string>, key: string): string | undefined {
  const name = variableIn(shared, key);
  return name && ![...REWRITTEN, GLOBAL_KAFKA].includes(name) ? name : undefined;
}

function globalHost(url: string): string | null {
  const authority = /\/\/([^/?;]+)/.exec(url)?.[1] ?? (/^[\w.-]+(:\d+)?$/.test(url) ? url : null);
  return authority?.slice(authority.lastIndexOf('@') + 1) || null;
}
const JDBC = /^(jdbc:(?:[a-z0-9]+:)+\/\/)([^/?;]+)(.*)$/i;

/** What the global and per-service values mean for the keys this service really uses. */
export function applyGlobals(values: Values, hints: PropertyHint[], rc: RuntimeConfig): { properties: Record<string, string>; warnings: string[] } {
  const properties: Record<string, string> = {};
  const warnings: string[] = [];
  const all = sharedValues(rc);
  const url = all[GLOBAL_URL]?.trim();
  const host = url ? globalHost(url) : null;
  if (url && !host) warnings.push('The global database URL has no host, so it is not used.');

  for (const { key, group } of hints) {
    if (Object.hasOwn(rc.properties, key) || variableIn(rc.env, key) || sharedVariable(all, key) || group === 'cache') continue;
    if (group === 'messaging') {
      if (all[GLOBAL_KAFKA]) properties[key] = all[GLOBAL_KAFKA];
    } else if (isUrlKey(key)) {
      if (!host) continue;
      const own = JDBC.exec(values.get(key) ?? '');
      if (own) properties[key] = `${own[1]}${host}${own[3]}`;
      else warnings.push(`The global database is not applied to ${key}, because its current value has an unusual format. Set it for this service to change it.`);
    } else {
      const value = all[leafOf(key) === 'password' ? GLOBAL_PASSWORD : GLOBAL_USER];
      if (value) properties[key] = value;
    }
  }
  // One local broker can hold only one copy of a topic.
  if (rc.local?.kafka) for (const key of values.keys()) if (leafOf(key) === 'replicationfactor') properties[key] = '1';
  // Last, so no other setting can undo it.
  return { properties: { ...properties, ...rc.properties, ...(rc.production ? productionProperties(values, hints, rc, host) : {}) }, warnings };
}

/**
 * Makes MySQL itself refuse every write on the connection. The second parameter matters: without it the driver lifts
 * the ban when Spring resets a connection after a read-only transaction.
 */
export function readOnlyUrl(url: string): string {
  const [base = '', query = ''] = url.split(/\?(.*)/s);
  const params = query.split('&').filter((p) => p && !/^readOnlyPropagatesToServer=/i.test(p));
  const session = params.filter((p) => /^sessionVariables=/i.test(p)).map((p) => p.slice(p.indexOf('=') + 1)).filter(Boolean);
  const others = params.filter((p) => !/^sessionVariables=/i.test(p));
  return `${base}?${[...others, `sessionVariables=${[...session, 'transaction_read_only=1'].join(',')}`, 'readOnlyPropagatesToServer=false'].join('&')}`;
}

/** Every database key on prod and read-only, and everything off that would change data or send it on by itself. */
function productionProperties(values: Values, hints: PropertyHint[], rc: RuntimeConfig, host: string | null): Record<string, string> {
  if (!host) throw new Error('The Prod database URL has no host.');
  const keys = new Set(hints.map((h) => h.key));
  const stray = [...Object.entries(rc.properties).filter(([k]) => !keys.has(k)), ...Object.entries(rc.env), ...Object.entries(rc.globalEnv).filter(([k]) => k !== GLOBAL_URL)].find(([, v]) => /jdbc:/i.test(v));
  if (stray) throw new Error(`${stray[0]} holds a database address of its own, which could not be made read-only. Remove it to use Prod.`);
  const forced: Record<string, string> = {
    'spring.flyway.enabled': 'false', 'spring.liquibase.enabled': 'false', 'spring.jpa.hibernate.ddl-auto': 'none', 'spring.jpa.generate-ddl': 'false',
    'spring.sql.init.mode': 'never', 'spring.datasource.initialization-mode': 'never',
    // The outbox would otherwise try to send prod messages to another environment's Kafka.
    'transaction-outbox.relay': 'false',
  };
  for (const { key, group } of hints) {
    if (group !== 'datasource') continue;
    if (!isUrlKey(key)) { forced[key] = rc.globalEnv[leafOf(key) === 'password' ? GLOBAL_PASSWORD : GLOBAL_USER] ?? ''; continue; }
    const own = JDBC.exec(values.get(key) ?? '');
    if (!own || !/^jdbc:mysql:\/\/$/i.test(own[1]!)) throw new Error(`${key} is not a plain MySQL address, so it cannot be made read-only for Prod.`);
    forced[key] = readOnlyUrl(`${own[1]}${host}${own[3]}`);
  }
  return forced;
}

/** Host and database name, or null when the URL has an unusual format. */
function describeUrl(url: string): string | null {
  const m = JDBC.exec(url);
  return m ? m[2]!.slice(m[2]!.lastIndexOf('@') + 1) + m[3]!.replace(/[?;].*$/, '') : null;
}

export function targetsOf(values: Values, hints: PropertyHint[], rc: RuntimeConfig): Target[] {
  const { properties } = applyGlobals(values, hints, rc);
  const all = sharedValues(rc);
  const seen = new Set<string>();
  const targets: Target[] = [];
  for (const { key, group } of hints) {
    if (group === 'datasource' && !isUrlKey(key)) continue;
    const forced = rc.production && group === 'datasource';
    const mine = forced ? undefined : rc.properties[key] ?? rc.env[variableIn(rc.env, key) ?? ''];
    const shared = properties[key] ?? all[sharedVariable(all, key) ?? ''];
    const local = group === 'messaging' ? rc.local?.kafka : group === 'cache' ? rc.local?.redis : undefined;
    const value = mine ?? shared ?? values.get(key) ?? '';
    if (!value) continue;
    const source = mine !== undefined ? 'service' : shared !== undefined ? (local ? 'local' : 'global') : 'own file';
    const label = { messaging: 'Kafka', cache: 'Redis', datasource: 'Database' }[group];
    const shown = group !== 'datasource' ? value : describeUrl(value) ?? 'unusual format, not shown';
    if (seen.has(label + shown)) continue;
    seen.add(label + shown);
    targets.push({ label, value: shown, source });
  }
  return targets.sort((a, b) => a.label.localeCompare(b.label));
}

/** Stands in for a variable nobody set. It is easy to recognise when it turns up in an error. */
export const STAND_IN = 'not-set-locally';

/**
 * Variables the service's settings ask for, as in ${AWS_ACCESS_KEY_ID}, with no default and no value anywhere.
 * Spring refuses to start without them. Names in capitals only: others refer to the service's own settings.
 */
export function unsetVariables(values: Values, given: Record<string, string | undefined>): string[] {
  const asked = [...values.values()].flatMap((v) => [...v.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1]!));
  return [...new Set(asked)].filter((name) => given[name] === undefined && !values.has(name)).sort();
}
