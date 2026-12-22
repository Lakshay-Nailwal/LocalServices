import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ServiceRunner } from '../../runners/types.ts';

const here = import.meta.dirname;
/** Services come from a fake.json holding { "<module>": { build, args } }. */
export const fakeRunner: ServiceRunner = {
  type: 'fake',
  async detect(dir) {
    const text = await readFile(path.join(dir, 'fake.json'), 'utf8').catch(() => null);
    if (text === null) return [];
    const repo = path.basename(dir);
    return Object.entries(JSON.parse(text) as Record<string, Record<string, string>>).map(([module, settings]) => ({
      id: module ? `${repo}:${module}` : repo, runnerType: 'fake', runnerLabel: 'Fake', repoDir: dir, moduleDir: dir, hostAliases: module ? [] : [repo],
      defaultSettings: settings, settingFields: [{ key: 'args', label: 'Arguments' }], propertyHints: settings.uses ? [{ key: 'x', group: settings.uses as 'messaging' | 'cache', secret: false }] : [],
    }));
  },
  async buildCommand(service, rc) {
    return {
      prepare: [{ command: process.execPath, cwd: service.repoDir, args: [path.join(here, 'fakeBuild.mjs'), rc.settings.build ?? 'ok', service.id, path.join(service.repoDir, '..', 'builds.log')] }],
      resolveRun: async () => ({ command: process.execPath, cwd: service.repoDir, args: [path.join(here, 'fakeService.mjs'), `proxy=${rc.proxyPort}`, ...(rc.settings.args ?? '').split(' ').filter(Boolean)] }),
    };
  },
  async getEnv(_service, rc) {
    return { prepare: { BUILD_ONLY: '1' }, run: { ...rc.globalEnv, ...rc.env, SERVER_PORT: String(rc.port) }, warnings: [] };
  },
  productionProblem: (service) => (service.defaultSettings.migrates ? 'It only migrates data.' : null),
  healthPath: () => '/health',
  async describeTargets(_s, rc) { return rc.globalEnv.DB ? [{ label: 'Database', value: rc.globalEnv.DB, source: 'global' }] : []; },
};
