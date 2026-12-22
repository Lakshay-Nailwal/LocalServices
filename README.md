# Local service dashboard

Build, start and watch several Spring Boot services, and the UI that uses them, on your machine from one page. Calls between them go to your local copies. It never edits a service's config files; settings are passed in at start.

## Set up

You need **Node 24+**, a **JDK** your services support, your **repos in one folder** (each with `gradlew`), and access to their database (VPN if needed). **Docker Desktop** is only for local Kafka and Redis.

```bash
npm install
npm run build
npm start
```

Open <http://localhost:4400>. `Ctrl+C` stops the dashboard, its services, and local Kafka and Redis. After a `git pull` of this repo, run `npm run build` again.

To change the port, use `DASHBOARD_PORT=4500 npm start`. `DASHBOARD_HOME` sets the folder that holds `config.json`.

## First start

1. Enter the folder that holds your repos and choose **Scan folder**.
2. In **Global settings**, fill in the addresses and logins of **QA2**, **Staging** and **Prod**, as far as you need them.
3. Choose each service's environment in its row. It is QA2 until you change it.
4. Tick services, choose **Start selected**, and wait for **Healthy**.
5. Call a service at `http://localhost:<port>`, using the port in its row.

> **Check the Database, Kafka and Redis lines in the row before you start.** Without an override, a service uses its own config. On a shared broker it can take real messages from others who use the same topics and consumer group.

## What you can do

| Control | What it does |
|---|---|
| **Start / Stop / Restart** | For one service, or all selected ones. Restart rebuilds, so it picks up code changes |
| **QA2 / Staging / Prod** | Where this service finds its database, Kafka and Redis |
| **Skip build** | Starts what was built last time |
| **Git pull** | Gets new commits of the current branch from origin. Fast-forward only |
| **Switch branch** | Asks for a name, then checks out that branch from your machine or origin |
| **All / Running** | Running shows everything that is not stopped, crashed services included |
| **Search**, **Any env** | Find services by name or branch, and show only one environment |
| **Edit** | Settings of one service: Java, JVM arguments, properties, variables, start command |
| **Tabs / Split** | One log or several, each with search and level filters. ↓ goes to the latest line, or to the next match while you search. Arrow keys, Home and End work after a click in the log |
| **Rescan / Change** | Finds newly cloned repos, or switches folder |
| **Theme** | Eleven light and dark themes |

Git pull and Switch branch never stash or drop uncommitted changes. If those are in the way, git refuses and nothing changes. Restart a running service afterwards, with **Skip build** off, to run the new code.

## Settings

Values for one service win over global ones. Restart a running service to apply a change.

| Global setting | Effect |
|---|---|
| QA2, Staging, Prod | Addresses and logins, entered once and used by every service set to that environment |
| Kafka, Redis: **Shared** | Uses the address of the service's environment, or the service's own if empty |
| Kafka, Redis: **Local** | Uses Docker on `localhost:9092` and `localhost:6379`, started when needed. Kafka starts with no messages |
| Database URL | Replaces host and port only, such as `jdbc:mysql://localhost:3306`. Each service keeps its database name |
| Database username, password | Need access to every database you use there |
| Hosts | Addresses of services that are not in your folder, or that should not use the shared copy |
| Variables | Points a variable such as `APP_USER_URL` at a local service |

### UI projects

The **UI** screen lists older Angular projects (with an `.angular-cli.json`). They run on `http://localhost:4200`. Calls to `/api/...` go to the service that owns the path **if it runs here**, and otherwise to the environment chosen for that service on the **Backend** screen. So a UI has no environment of its own. Paths come from each repo's `k8s/qa2/vars.yml`.

- The project needs a `local` environment whose `apiUrl` is `/api`.
- It needs Node 22 or older: `nvm install 22`. The dashboard itself still needs Node 24.
- The first start installs the packages and takes a few minutes.
- Calls that no service in your folder owns go to QA2.
- A service set to Prod must be running here. The UI never calls live Prod.

### Prod

Prod means the prod **database** with Staging's Kafka and Redis (or the local ones). To protect live data:

- You type `PROD` each time you start a service on it.
- MySQL refuses every write on the connection, so features that save data fail.
- Migrations, schema updates and the outbox relay are off. Services that exist to migrate data cannot start.
- A service's own database settings are ignored, and a custom start command is refused.

Use a read-only login as well if you can get one. Services still consume Staging's Kafka messages, and cannot save the result.

Local Kafka and Redis keep their data. To remove them: `docker compose -f docker/compose.yml down`.

**Calls between services:** `http://core-service` goes to your local copy through a proxy. If it is not running, the call goes to its URL under **Hosts** (one for QA2, one for Staging), or else to the shared copy in the environment chosen for that service. The shared address comes from the UI project in your folder. A service set to Prod is never replaced, and one running on Prod never calls a shared copy by itself: those calls fail with a 502. HTTPS and full addresses go out as usual. A custom start command must use the proxy itself, on port `LOCAL_PROXY_PORT`.

## Passwords

Settings are saved in `config.json`, with **passwords in plain text**. Git ignores it, and a hook blocks committing it. To set up by hand, with the dashboard stopped:

```bash
cp -n config.example.json config.json && chmod 600 config.json
```

## If something goes wrong

| You see | Do this |
|---|---|
| Port is already in use | Stop the named process, or change the port in the row |
| No Java found | Choose another JDK under **Edit** |
| No runnable jar | Turn off **Skip build** |
| Build failed | Read the service's log |
| Service missing from the list | It needs `gradlew`, the Spring Boot plugin and a `@SpringBootApplication` class. Then **Rescan** |
| Kafka timeouts, "Port is not open yet" | The brokers cannot be reached. Check the VPN, or use **Local** |
| Docker is not running | Open Docker Desktop and start the service again |
| Health check answers 503 | Fix what the row names, or skip it with a property such as `management.health.redis.enabled` = `false` |
| Call blocked | Start the service it called, or give it a URL under **Hosts** |
| Memory is low | Stop services, or lower `-Xmx` in **JVM arguments** |
| Permission denied on Git pull or Switch branch | `git fetch` must work without asking for a password. Try `ssh-add` |
| A call fails with `not-set-locally` | The service needs a real value, such as an AWS key. Set that variable under **Edit** |

## Development

| Command | Use |
|---|---|
| `npm run dev` | Live-reloading page at <http://127.0.0.1:4402> |
| `npm test` | All tests, with fake services only |
| `npm run typecheck` | Type checks |

Gradle Spring Boot and older Angular projects are supported today. To support another kind of service, see [Adding a runner](docs/adding-a-runner.md).
