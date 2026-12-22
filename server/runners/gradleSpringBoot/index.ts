import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DetectedService, Jdk } from '../../types.ts';
import type { ServiceRunner } from '../types.ts';
import { dockerTimeZone, findApps, gatewayPaths, IRREGULAR_HOSTS } from './detect.ts';
import { defaultJdk, listJdks } from './jdk.ts';
import { applyGlobals, findHints, readOwnConfig, REWRITTEN, sharedValues, STAND_IN, targetsOf, unsetVariables } from './springConfig.ts';

/** Splits on spaces, keeping quoted parts together. */
export function splitArgs(text: string): string[] {
  return [...text.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map((m) => m[0].replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));
}

async function newestJar(libs: string): Promise<string> {
  const names = (await readdir(libs).catch(() => [])).filter((n) => n.endsWith('.jar') && !/-(plain|sources|javadoc)\.jar$/.test(n));
  const jars = await Promise.all(names.map(async (n) => ({ file: path.join(libs, n), time: (await stat(path.join(libs, n))).mtimeMs })));
  const newest = jars.sort((a, b) => b.time - a.time)[0];
  if (!newest) throw new Error(`No runnable jar in ${libs}. Start it once without "skip build".`);
  return newest.file;
}

export function gradleSpringBootRunner(deps: {
  platform?: NodeJS.Platform; listJdks?: () => Promise<Jdk[]>; jdkExists?: (home: string) => boolean;
} = {}): ServiceRunner {
  const windows = (deps.platform ?? process.platform) === 'win32';
  const jdkExists = deps.jdkExists ?? ((home) => existsSync(path.join(home, 'bin', windows ? 'java.exe' : 'java')));
  let jdks: Promise<Jdk[]> | undefined;
  const moduleOf = (s: DetectedService) => path.relative(s.repoDir, s.moduleDir).split(path.sep).filter(Boolean);

  const isMigration = (s: DetectedService) => moduleOf(s).at(-1) === 'migration';

  return {
    type: 'gradle-spring-boot',

    async detect(dir) {
      const apps = await findApps(dir);
      if (!apps.length) return [];
      const repo = path.basename(dir);
      jdks ??= (deps.listJdks ?? listJdks)();
      const installed = await jdks;
      const zone = await dockerTimeZone(dir);
      const paths = await gatewayPaths(dir);
      const aliases = [repo, ...(IRREGULAR_HOSTS[repo] ?? [])];
      return Promise.all(apps.map(async (module): Promise<DetectedService> => {
        const moduleDir = path.join(dir, ...module.split(':'));
        const own = await readOwnConfig(moduleDir);
        const warnings = [module.split(':').at(-1) === 'migration' ? 'Runs database migrations' : null, own.error].filter(Boolean);
        return {
          id: module ? `${repo}:${module}` : repo,
          runnerType: 'gradle-spring-boot', runnerLabel: 'Gradle',
          repoDir: dir, moduleDir,
          hostAliases: !module || module === 'api' ? aliases : [],
          gatewayPaths: !module || module === 'api' ? paths : [],
          // Without a heap limit, each JVM may take a quarter of the machine's memory.
          defaultSettings: { jdkHome: defaultJdk(installed), jvmArgs: ['-Xmx768m', zone && `-Duser.timezone=${zone}`].filter(Boolean).join(' ') },
          settingFields: [{ key: 'jdkHome', label: 'Java', options: installed.map((j) => j.home) }, { key: 'jvmArgs', label: 'JVM arguments' }],
          propertyHints: findHints(own.values),
          ...(warnings.length ? { warning: warnings.join('. ') } : {}),
        };
      }));
    },

    async buildCommand(service, rc) {
      const home = rc.settings.jdkHome ?? '';
      if (!home || !jdkExists(home)) throw new Error(`No Java found at ${home || '(not set)'}. Choose one in this service's settings.`);
      const task = [...moduleOf(service).map((m) => `:${m}`), moduleOf(service).length ? ':bootJar' : 'bootJar'].join('');
      return {
        prepare: [{
          command: windows ? 'gradlew.bat' : path.join(service.repoDir, 'gradlew'),
          // A one-off Gradle process exits with the build, so it can be cancelled and gives its memory back.
          args: ['--no-daemon', task], cwd: service.repoDir, ...(windows ? { shell: true } : {}),
        }],
        resolveRun: async () => ({
          command: windows ? path.join(home, 'bin', 'java.exe') : `${home}/bin/java`,
          args: [...splitArgs(rc.settings.jvmArgs ?? ''), '-Dhttp.proxyHost=127.0.0.1', `-Dhttp.proxyPort=${rc.proxyPort}`,
            '-jar', await newestJar(path.join(service.moduleDir, 'build', 'libs'))],
          cwd: service.repoDir,
        }),
      };
    },

    async getEnv(service, rc) {
      const { values } = await readOwnConfig(service.moduleDir);
      const { properties, warnings } = applyGlobals(values, service.propertyHints, rc);
      const java: Record<string, string> = rc.settings.jdkHome ? { JAVA_HOME: rc.settings.jdkHome } : {};
      const shared = Object.fromEntries(Object.entries(sharedValues(rc)).filter(([k]) => !REWRITTEN.includes(k)));
      const unset = unsetVariables(values, { ...process.env, ...shared, ...rc.env, ...rc.properties });
      if (unset.length) warnings.push(`No value is set for ${unset.join(', ')}, so "${STAND_IN}" is used. Calls that need the real value will fail. Set it under Edit if you need it.`);
      return {
        prepare: java,
        run: {
          SPRING_OUTPUT_ANSI_ENABLED: 'ALWAYS', ...java, ...Object.fromEntries(unset.map((name) => [name, STAND_IN])), ...shared, ...rc.env,
          SERVER_PORT: String(rc.port),
          // Outranks plain variables, so the port is repeated here. It also keeps passwords off the command line.
          SPRING_APPLICATION_JSON: JSON.stringify({ ...properties, 'server.port': String(rc.port) }),
        },
        warnings,
      };
    },

    productionProblem: (service) => (isMigration(service) ? `${service.id} exists to change data, so it cannot run on Prod.` : null),

    healthPath: () => '/actuator/health',

    async describeTargets(service, rc) {
      return targetsOf((await readOwnConfig(service.moduleDir)).values, service.propertyHints, rc);
    },
  };
}
