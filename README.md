# Local service dashboard

Run several backend services on your own machine from one page. The dashboard finds the services in your repos folder, builds and starts them, sends calls between them to your local copies, and shows their logs side by side.

It never changes a service's source or config files. All settings are passed in when a service starts.

- [What you can do](#what-you-can-do)
- [Set up](#set-up)
- [Start your first services](#start-your-first-services)
- [Before you start a real service](#before-you-start-a-real-service)
- [Settings](#settings)
- [How calls between services work](#how-calls-between-services-work)
- [Everyday use](#everyday-use)
- [If something goes wrong](#if-something-goes-wrong)
- [Your saved settings and passwords](#your-saved-settings-and-passwords)
- [Working on the dashboard](#working-on-the-dashboard)

## What you can do

| Area | What it does |
|---|---|
| Find services | Scans a folder for Gradle Spring Boot apps, including repos that hold several, such as an api and a worker |
| Run | Start, stop and restart one service or all the ticked ones. There is no limit except your machine's memory |
| Watch | Status, git branch, port and memory of each service, and the free memory of the machine |
| Read logs | Live logs in tabs or side by side, with search and level filters |
| Connect | Set the database, Kafka and Redis once for every service, or differently for one. Run Kafka and Redis in Docker with one click |
| Route | Calls between services reach your local copies without changing any code |
| Look | Eleven light and dark themes, a search by service name or branch, and a **Running** filter for every service that is not stopped, crashed ones included. It is on when you open the page while something runs |
| Adjust | Port, Java version, JVM arguments, any Spring property, variables and the start command, for each service |

It does not start MySQL for you. Maven, Node and Docker services are not supported yet, but can be added as [runners](#adding-a-runner).

## Set up

You need:

- **Node 24 or newer.** Check with `node -v`.
- **A JDK that suits your services.** The newest installed JDK 11 is chosen by default, or the newest JDK if there is no 11.
- **Your service repos in one folder**, each with its Gradle wrapper (`gradlew`).
- **Docker Desktop**, only if you want local Kafka or Redis.
- **Access to whatever the services need**, such as the company VPN, a database and Kafka.

Then, in this folder:

```bash
npm install
npm run build
npm start
```

When the terminal says **Dashboard loaded successfully**, open <http://localhost:4400>. Run `npm run build` again after you change or update the dashboard's page.

These variables change the defaults, for example `DASHBOARD_PORT=4500 npm start`:

| Variable | Default | Use |
|---|---|---|
| `DASHBOARD_PORT` | 4400 | Server and page |
| `DASHBOARD_DEV_PORT` | 4402 | Page during `npm run dev` |
| `DASHBOARD_HOME` | this folder | Where `config.json` is kept |

## Start your first services

1. Enter the full path of the folder that holds your repos and choose **Scan folder**.
2. Open **Global settings**. Choose **Shared** or **Local** for Kafka and Redis, fill in the addresses and logins, and choose **Save**.
3. Look at the **Database**, **Kafka** and **Redis** lines under the services you want. They show where each one will connect.
4. Tick those services and choose **Start selected**. Their logs open by themselves.
5. Wait for **Healthy**. A moving line on the card shows it is still starting, and its log says **loaded successfully** when it is ready. The first build of a service takes longest.
6. Call a service at `http://localhost:<port>`, using the port in its row.

`Ctrl+C` in the terminal stops the dashboard, every service it started, and local Kafka and Redis. Press it again after a moment to force.

## Before you start a real service

**A service uses the database and Kafka from its own config unless you override them.** A service that listens to Kafka will consume real messages from the broker it connects to. If others use the same topics and consumer groups there, it takes some of their messages. Check the row before you start.

Only the database, Kafka and Redis are shown. Other connections, such as outside HTTPS addresses, still come from the service's own config.

## Settings

**Global settings** is at the top of the page. For one service, choose **Edit** in its row. Choose **Save** in each section you change. A running service keeps its old values, and its row says **Restart to apply changes**.

### Local or shared Kafka and Redis

Each has a switch above the service list, and again in **Global settings**:

- **Shared** uses the address you enter, or each service's own if you leave it empty.
- **Local** uses a container on this machine: Kafka at `localhost:9092`, Redis at `localhost:6379`. Your shared address is kept for when you switch back.

Local containers start by themselves when a service needs them. The first time, Docker downloads them. They stop when the dashboard stops, and keep their data until the containers are removed. If the dashboard is killed or forced to quit, they stay on until you stop them. To remove them:

```bash
docker compose -f docker/compose.yml down
```

Local Kafka starts empty and has none of the messages from a shared one. Topics are created as services need them, with one copy each. A Kafka or Redis address set for one service wins over the switch.

### Addresses and logins: every service

| Setting | What happens |
|---|---|
| Kafka brokers | Sent to the keys each service really uses, not only the standard one |
| Redis host | Sent to every service that uses Redis |
| Database URL | Supplies the host and port only, for example `jdbc:mysql://localhost:3306`. Each service keeps its own database name and URL parameters |
| Database username and password | Sent to every database key. The login needs access to every database you use |
| Variables for every service | Passed on as they are |

### Service: one service

These values win over the global ones.

| Setting | Use |
|---|---|
| Java | The JDK that builds and runs the service |
| JVM arguments | Default `-Xmx768m`, plus the time zone from the repo's Dockerfile. Raise `-Xmx` if the service runs out of memory |
| Database, Kafka and Redis keys | The service's own keys. A database URL entered here is used in full |
| Other properties | Any Spring property by its exact name |
| Variables | Environment variables for this service |
| Start command | Replaces the build and run steps. Runs in the service's folder |

The port is changed in the row itself. Ports are given out from 8081 and then remembered.

Some properties that help on a local machine:

| Property | Value | Effect |
|---|---|---|
| `management.health.redis.enabled` | `false` | The service can become healthy without Redis |
| `logging.level.com.pharmeasy` | `DEBUG` | More detail in the log |

### Hosts and Variables

Both sections are about calls between services, described next.

## How calls between services work

Most Feign clients name a host directly, such as `url = "core-service"`, which a variable cannot change. So each service is started with an HTTP proxy that sends `http://core-service` to your local copy. Hosts are matched by repo name, with nothing to set up.

| The call goes to | What happens |
|---|---|
| A service running here | It reaches your local copy |
| A service that is not running | It fails at once with a 502, and the caller's log names the service |
| The same, with a URL under **Global settings > Hosts** | It goes to that URL, for example a staging address |
| A full address, such as `api.example.com` | It goes there as usual |
| Any HTTPS address | It goes there as usual, without the proxy |

Clients whose address is a setting, such as `${app.user.url}`, are covered by **Global settings > Variables**. Map `APP_USER_URL` to a service and it becomes `http://localhost:<port>`.

A custom **start command** does not get the proxy by itself. Its port is in `LOCAL_PROXY_PORT`, for example:

```bash
java -Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=$LOCAL_PROXY_PORT -jar build/libs/app.jar
```

## Everyday use

| Status | Meaning |
|---|---|
| Stopped | Not running |
| Starting, building | Gradle is building the jar. At most two builds run at once, and the rest wait |
| Starting, booting | The service is running but not ready. The row says what it is waiting for |
| Healthy | It answered its health check. The check is not repeated after that |
| Crashed | It ended by itself. The row shows why |

- **Skip build** starts what was built last time. Use it when the code has not changed.
- **Restart** builds again, so it picks up your code changes, unless **Skip build** is ticked.
- **Rescan** finds repos you have just cloned. **Change** switches to another folder.
- **Search** above the list looks at service names and branches. Ticked services stay ticked while hidden.
- **Theme** at the top changes the colors, and is remembered in this browser.
- **Tabs** and **Split** show one log or several. Click a service's name to open its log.
- **INFO**, **WARN** and **ERROR** each show only that level. Stack traces stay with their error. **ALL** also shows debug lines.
- **Search** in a log: Enter goes to the next match, Shift+Enter to the previous one.
- The last 10,000 log lines of each service are kept in memory, and are gone when the dashboard stops.

## If something goes wrong

| You see | Do this |
|---|---|
| Port is already in use | Stop the named process, or change the port in the row |
| No Java found | Choose another JDK in the service's settings |
| No runnable jar | Turn off **Skip build** and start again |
| Build failed | Read the service's log. The build output is there |
| A service is missing from the list | It needs a Gradle wrapper, the Spring Boot plugin and a `@SpringBootApplication` class. Then choose **Rescan** |
| Slow start | The row and the log show what it is waiting for |
| "Port is not open yet" for minutes, with Kafka timeouts in the log | The brokers cannot be reached. The first address may answer and still send you to brokers your network blocks, so check the VPN, or switch Kafka to **Local** |
| Docker is not running | Open Docker Desktop, wait until it is ready, and start the service again |
| Health check answers 503 | The row names what is down. Fix it, or leave it out of the check as shown under [Service](#service-one-service) |
| Call blocked, in a log | The service it called is not running. Start it, or give it a URL under **Global settings > Hosts** |
| Memory is low | Stop services you do not need, or lower `-Xmx` in **JVM arguments** |
| Still running from an earlier session | The dashboard was killed. Use the button in the notice |
| The page says the connection is lost | Check the terminal where you ran `npm start` |

## Your saved settings and passwords

Settings are saved in `config.json` in this folder. **Passwords in it are plain text.** Only your user account can read the file, and the page never shows a saved password. To start afresh, stop the dashboard and delete the file.

`config.json` never goes into git. `config.example.json` shows its layout with placeholder values and is safe to share. On a new machine you can start from it instead of filling in Global settings by hand:

```
cp -n config.example.json config.json && chmod 600 config.json
```

Do this while the dashboard is stopped, then put your own values in `config.json`. `cp -n` never replaces a `config.json` you already have. The dashboard asks for your repositories folder on the page and adds the services itself. The Kafka and Redis addresses are only used when you switch them to **Shared**. Never put real values in the example file.

A hook blocks commits of `config.json` and generated files. It is switched on by `npm install`. Pushing is allowed, so check what a commit holds before you push it.

The dashboard can run commands, so it answers only on this machine and only to its own page.

## Working on the dashboard

| Command | Use |
|---|---|
| `npm run dev` | Server, and a page that updates as you edit, at <http://127.0.0.1:4402> |
| `npm test` | All tests. They use small fake services, never your real ones |
| `npm run typecheck` | Type checks |

`server/` holds the process, routing and settings code, `client/` the page, `docker/` the local Kafka and Redis, and `docs/` the design and plan.

### Adding a runner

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
