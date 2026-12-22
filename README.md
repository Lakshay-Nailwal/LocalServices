# Local service dashboard

Find, configure, start and watch several backend services on your own machine, from one page. Gradle Spring Boot services work today. Other kinds can be added as [runners](#adding-a-runner).

The dashboard never changes a service's files. Everything is passed in when a service starts.

## Start

You need Node 24 or newer, and a JDK that suits your services.

```bash
npm install
npm run build
npm start
```

Open <http://localhost:4400>, enter the folder that holds your repos, tick the services you want and choose **Start selected**.

To work on the dashboard itself, run `npm run dev` and open <http://127.0.0.1:4402>. `npm test` and `npm run typecheck` check it.

| Variable | Default | Use |
|---|---|---|
| `DASHBOARD_PORT` | 4400 | Server and page |
| `DASHBOARD_DEV_PORT` | 4402 | Page during `npm run dev` |
| `DASHBOARD_HOME` | this folder | Where `config.json` is kept |

`Ctrl+C` stops the dashboard and every service it started. Press it again after a moment to force.

## Before you start a real service

**A service uses the database and Kafka from its own config unless you override them.** A worker that points to a shared environment will consume real messages. Each row shows its database and Kafka, so check them before you start. Other connections, such as Redis, are not shown. To change Redis for every service, add `SPRING_REDIS_HOST` under **Settings > Global**.

## Settings

**Global** applies to every service:

- **Kafka brokers** go to the keys each service really uses, not only the standard variable.
- **Database URL** supplies the host and port only. Each service keeps its own database name and URL parameters, because the names differ.
- **Database username and password** go to every database key. The login needs access to every database you use.
- **Variables** are passed to every service as they are.

**Service** holds values for one service: Java version, JVM arguments, its own database and Kafka keys, any other property by its exact name, variables, and a start command. These win over the global ones. A database URL entered here is used in full.

When a running service needs a restart to pick up a change, its row says so.

Services get a 768 MB heap limit by default. Change `-Xmx768m` in **JVM arguments** if one needs more.

## How calls between services work

Most Feign clients name a host directly, such as `url = "core-service"`, which a variable cannot change. So each service is started with an HTTP proxy that sends `http://core-service` to your local copy. Hosts are matched by repo name, with nothing to set up.

If the target is not running, the call fails at once with a 502, and the caller's log names the service. It never goes to another environment by itself. To allow that for one host, give it a URL under **Settings > Hosts**.

Clients whose address is a setting, such as `${app.user.url}`, are covered by **Settings > Variables**. Map `APP_USER_URL` to a service and it becomes `http://localhost:<port>`.

HTTPS calls do not use the proxy.

A custom **start command** does not get the proxy by itself. Its port is in `LOCAL_PROXY_PORT`, for example:

```bash
java -Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=$LOCAL_PROXY_PORT -jar build/libs/app.jar
```

## Keeping it off GitHub

This repo is local only. It has no remote, a hook blocks every push, and another blocks commits of `config.json`, which can hold passwords in plain text. That file is readable only by you. The hooks are switched on by `npm install`.

## If something goes wrong

| You see | Do this |
|---|---|
| Port is already in use | Stop the named process, or change the port in the row |
| No Java found | Choose another JDK in the service's settings |
| No runnable jar | Turn off **Skip build** and start again |
| Build failed | Read the service's log. The build output is there |
| Slow start | The log and the row show what the health check is waiting for |
| Still running from an earlier session | The dashboard was killed. Use the button in the notice |

## Adding a runner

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
