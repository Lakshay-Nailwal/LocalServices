import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { DetectedService } from '../../types.ts';
import type { ServiceRunner } from '../types.ts';
import { splitArgs } from '../gradleSpringBoot/index.ts';

interface CliFile { apps?: { root?: string; environments?: Record<string, string> }[] }

const readCli = async (dir: string): Promise<CliFile | null> => {
  const text = await readFile(path.join(dir, '.angular-cli.json'), 'utf8').catch(() => null);
  return text === null ? null : JSON.parse(text) as CliFile;
};

/** The gateway a UI build for that environment would call, read from the project's own files. */
async function apiUrlOf(dir: string, environment: string): Promise<string> {
  const app = (await readCli(dir))?.apps?.[0];
  const file = app?.environments?.[environment];
  const text = file ? await readFile(path.join(dir, app?.root ?? 'src', file), 'utf8').catch(() => '') : '';
  const url = /^\s*apiUrl\s*:\s*['"`](https?:\/\/[^'"`]+)['"`]/m.exec(text)?.[1];
  if (!url) throw new Error(`No apiUrl was found for ${environment} in this project's environment files.`);
  return url;
}

/** The last Node with the internals this dev server is built on. */
const NEWEST_NODE = 22;
const majorOf = (node: string) => Number(/\/v(\d+)\.[^/]*\/bin\/node$/.exec(node)?.[1] ?? NaN);

/** Node versions installed with nvm, newest first, and the one the dashboard runs on. */
async function listNodes(): Promise<string[]> {
  const home = path.join(process.env.NVM_DIR ?? path.join(homedir(), '.nvm'), 'versions/node');
  const names = await readdir(home).catch(() => []);
  const nodes = names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((n) => path.join(home, n, 'bin/node')).filter((n) => existsSync(n));
  return [...new Set([...nodes, process.execPath])];
}

/**
 * Older Angular projects, with an .angular-cli.json. The page calls /api on its own address, and the dev server
 * hands those calls to the dashboard, which knows what runs here.
 */
export function angularCliRunner(deps: { listNodes?: () => Promise<string[]> } = {}): ServiceRunner {
  const cli = (s: DetectedService) => path.join(s.repoDir, 'node_modules/@angular/cli/bin/ng');
  return {
    type: 'angular-cli',

    async detect(dir) {
      const app = (await readCli(dir))?.apps?.[0];
      if (!app) return [];
      const nodes = await (deps.listNodes ?? listNodes)();
      const node = nodes.find((n) => majorOf(n) <= NEWEST_NODE) ?? nodes[0] ?? process.execPath;
      return [{
        area: 'ui',
        id: path.basename(dir), runnerType: 'angular-cli', runnerLabel: 'Angular', repoDir: dir, moduleDir: dir,
        hostAliases: [], propertyHints: [], preferredPort: 4200, followsServices: true,
        defaultSettings: { node, nodeArgs: '--max-old-space-size=4096' }, settingFields: [{ key: 'node', label: 'Node', options: nodes }, { key: 'nodeArgs', label: 'Node arguments' }],
        ...(app.environments?.local ? {} : { warning: 'It has no "local" environment, so it cannot use services on this machine' }),
      }];
    },

    productionProblem: () => 'A UI has no environment of its own. It follows the services it calls.',

    gateway: async (service) => ({ prefix: '/api', shared: { qa2: await apiUrlOf(service.repoDir, 'qa2'), staging: await apiUrlOf(service.repoDir, 'staging') } }),

    async buildCommand(service, rc) {
      const node = rc.settings.node ?? process.execPath;
      if (majorOf(node) > NEWEST_NODE) throw new Error(`This project needs Node ${NEWEST_NODE} or older. Install it with "nvm install ${NEWEST_NODE}", choose Rescan, and pick it under Edit.`);
      return {
        // Installing changes nothing that git tracks. It is needed only once, or after node_modules is removed.
        prepare: existsSync(cli(service)) ? [] : [{ command: 'npm', args: ['install', '--legacy-peer-deps', '--no-package-lock', '--no-audit', '--no-fund'], cwd: service.repoDir, shell: process.platform === 'win32' }],
        resolveRun: async () => {
          if (!existsSync(cli(service))) throw new Error('The packages are not installed. Start it once without "skip build".');
          const file = path.join(await mkdtemp(path.join(tmpdir(), 'dashboard-ui-')), 'proxy.json');
          await writeFile(file, JSON.stringify({ '/api': { target: `http://127.0.0.1:${rc.proxyPort}`, secure: false } }));
          return {
            command: node, cwd: service.repoDir,
            args: [...splitArgs(rc.settings.nodeArgs ?? ''), cli(service), 'serve', '--env=local', '--host=127.0.0.1', `--port=${rc.port}`, `--proxy-config=${file}`, '--progress=false'],
          };
        },
      };
    },

    // Its webpack version needs a hash that newer Node versions only offer in this mode.
    getEnv: async (_service, rc) => ({ prepare: {}, run: { NODE_OPTIONS: '--openssl-legacy-provider', ...rc.env }, warnings: [] }),

    // Answers once the first compile is done.
    healthPath: () => '/',
  };
}
