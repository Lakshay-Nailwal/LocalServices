# Adding a runner

A runner teaches the dashboard one kind of service. Nothing outside `server/runners/` knows about build tools.

1. Create a file in `server/runners/` that exports a `ServiceRunner` (see `server/runners/types.ts`).
2. Add it to the list in `server/runners/registry.ts`. The first runner that recognises a folder owns it.

This one runs any Node project that has a `start` script:

```ts runner-example
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ServiceRunner } from './types.ts';

export const nodeRunner: ServiceRunner = {
  type: 'node',

  // Return every service in the folder, or an empty list if it is not yours.
  async detect(dir) {
    const text = await readFile(path.join(dir, 'package.json'), 'utf8').catch(() => '{}');
    if (!JSON.parse(text).scripts?.start) return [];
    const id = path.basename(dir);
    return [{
      id, runnerType: 'node', runnerLabel: 'Node', repoDir: dir, moduleDir: dir,
      hostAliases: [id], defaultSettings: {}, settingFields: [], propertyHints: [],
    }];
  },

  // Prepare steps run first and must succeed. resolveRun gives the long-running command.
  async buildCommand(service) {
    const npm = { command: 'npm', cwd: service.repoDir, shell: process.platform === 'win32' };
    return { prepare: [], resolveRun: async () => ({ ...npm, args: ['start'] }) };
  },

  async getEnv(_service, rc) {
    return { prepare: {}, run: { ...rc.globalEnv, ...rc.env, PORT: String(rc.port) }, warnings: [] };
  },

  // Leave this out to treat an open port as healthy.
  healthPath: () => '/',
};
```

`settingFields` adds fields to the service's settings, and `describeTargets` fills in what the row shows about connections.
