# Local Service Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web page that discovers, configures, starts, stops and watches several backend services, and routes the calls between them to the local copies.

**Architecture:** A Node server owns discovery, processes, routing and logs. All build-tool knowledge sits behind `ServiceRunner`. A React client talks to it over REST plus one WebSocket. Each running service gets its own small HTTP proxy listener, so the caller of a failed call is always known.

**Tech Stack:** Node 24, TypeScript, Express 5, ws, tree-kill, yaml, Vitest, supertest; React 19, Vite, Tailwind 4, @xterm/xterm with its fit and search addons, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-22-local-service-dashboard-design.md`

## Global Constraints

- Project root: `/Users/lakshay.nailwal/Desktop/repository/local-service-dashboard`. All paths below are relative to it.
- Never write a file into a service repo. Gradle's own `build` and `.gradle` output is the only exception.
- Listen on `127.0.0.1` only. API port 4400, Vite dev port 4402, overridable with `DASHBOARD_PORT` and `DASHBOARD_DEV_PORT`.
- No limit on running services. Builds: at most 2 at once, and never 2 in the same repo.
- Nothing outside `server/runners/` mentions Gradle, Spring or Java.
- States are exactly `Stopped`, `Starting`, `Healthy`, `Crashed`.
- From a service's `application.yml`, only key names, database host and name, and Kafka brokers may be shown. Never usernames, passwords or URL parameters.
- Never start a real service from the workspace without the user's go-ahead (Task 11). They connect to shared databases and Kafka.
- Tests use temp folders and fake Node services, OS-assigned ports, and injected short timings. Test files must be independent so Vitest can run them in parallel.
- No git remote. Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Changes from the spec, found while planning

- **Kafka:** no service uses `spring.kafka.bootstrap-servers`. They use `spring.cloud.stream.kafka.binder.brokers` (25 apps) and `transaction-outbox.kafka-bootstrap-servers` (11 apps). The global Kafka field sets the variable *and* whichever of these keys each service has.
- **Global database:** `SPRING_DATASOURCE_URL`, `_USERNAME` and `_PASSWORD` in the global section are never passed on as they are. The runner writes them to each service's own datasource keys, replacing only host and port in the URL.
- **Assigned port:** `SPRING_APPLICATION_JSON` outranks environment variables in Spring, so the port goes in both. Otherwise a `server.port` property override would beat it.
- **Proxy proof:** uses two small throwaway apps built with the services' own library versions, because booting real services just to test routing would touch shared Kafka. The real services are exercised in Task 11.
- **Stopping:** on macOS and Linux each step runs in its own process group and the group is signalled, which also catches grandchildren whose parent has exited. `tree-kill` is used on Windows.

## Review Focus

1. A log line split across two chunks, or a multi-byte character split between them, appears once and intact (Task 5).
2. Double-clicking Start, or Stop while starting, never leaves two processes or a stuck state (Task 6).
3. A corrupt `config.json` is kept as a backup and reported, never silently replaced (Task 3).
4. A port held only on IPv6 or only on `127.0.0.1` still counts as taken (Task 5).
5. A repo that was deleted or moved disappears from the list without losing its saved settings (Task 4).

## File Structure

```
package.json                  npm workspaces: server, client
.githooks/pre-push, pre-commit
server/types.ts               shared types; the client imports them type-only
server/index.ts               wiring and shutdown
server/runners/types.ts       ServiceRunner
server/runners/registry.ts
server/runners/gradleSpringBoot/{index,detect,jdk,springConfig}.ts
server/core/config.ts         load, save, mask
server/core/discovery.ts
server/core/ports.ts
server/core/logBuffer.ts
server/core/processes.ts      spawn, stop group, survivor records
server/core/buildQueue.ts
server/core/health.ts
server/core/orchestrator.ts
server/core/proxy.ts
server/core/system.ts         memory, git branch
server/api/{app,ws,security}.ts
server/test/                  one test file per module, plus fixtures/
client/src/{api,useDashboard}.ts
client/src/components/{Sidebar,ServiceRow,LogTerminal,LogPane,SettingsPanel}.tsx
```

---

### Task 1: Guarded repo and shared types

**Files:** Create `package.json`, `.gitignore`, `.githooks/pre-push`, `.githooks/pre-commit`, `server/package.json`, `server/tsconfig.json`, `server/vitest.config.ts`, `server/types.ts`, `server/runners/types.ts`. Test: `server/test/gitGuards.test.ts`.

**Interfaces — Produces** (`server/types.ts`):

```ts
export type ServiceStatus = 'Stopped' | 'Starting' | 'Healthy' | 'Crashed';
export type LogLevel = 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export interface PropertyHint { key: string; group: 'datasource' | 'messaging'; secret: boolean }
export interface SettingField { key: string; label: string; options?: string[] }
export interface DetectedService {
  id: string;                 // "inward-service" or "bookkeeper:api"
  runnerType: string;         // "gradle-spring-boot"
  runnerLabel: string;        // "Gradle"
  repoDir: string; moduleDir: string;
  hostAliases: string[];      // host names this service answers to
  defaultSettings: Record<string, string>;
  settingFields: SettingField[];
  propertyHints: PropertyHint[];
  warning?: string;           // e.g. "Runs database migrations"
}
export interface ServiceConfig {
  port: number; selected: boolean;
  settings: Record<string, string>; env: Record<string, string>;
  properties: Record<string, string>; commandOverride?: string;
}
export interface HostRoute { serviceId?: string; url?: string }
export interface DashboardConfig {
  version: 1; rootDir: string | null;
  globalEnv: Record<string, string>;
  hostRoutes: Record<string, HostRoute>;
  envMappings: Record<string, string>;      // variable -> serviceId
  services: Record<string, ServiceConfig>;
}
export interface ServiceView {
  service: DetectedService; config: ServiceConfig;
  status: ServiceStatus; phase?: 'building' | 'booting'; detail?: string;
  slowStart: boolean; restartNeeded: boolean; exitCode?: number | null;
  branch: string | null; memoryMb: number | null;
  targets: { label: string; value: string; source: 'service' | 'global' | 'own file' }[]; // e.g. Database, host/name
}
export interface LogEntry { seq: number; stream: 'stdout' | 'stderr' | 'system'; level: LogLevel | null; line: string }
```

**Produces** (`server/runners/types.ts`):

```ts
export interface CommandStep { command: string; args: string[]; cwd: string; shell?: boolean }
export interface CommandPlan { prepare: CommandStep[]; resolveRun(): Promise<CommandStep> } // resolved after prepare
export interface RuntimeConfig {
  port: number; proxyPort: number;
  settings: Record<string, string>;     // defaults merged with saved settings
  env: Record<string, string>;          // global, then mappings, then per-service
  properties: Record<string, string>;
}
export interface ServiceRunner {
  type: string;
  detect(dir: string): Promise<DetectedService[]>;
  buildCommand(service: DetectedService, rc: RuntimeConfig): Promise<CommandPlan>;
  getEnv(service: DetectedService, rc: RuntimeConfig): Promise<{ prepare: Record<string, string>; run: Record<string, string>; warnings: string[] }>;
  describeTargets?(service: DetectedService, rc: RuntimeConfig): Promise<ServiceView['targets']>;
  healthPath?(service: DetectedService): string | null;
}
```

- [ ] **Step 1:** `git init -b main`, `git config core.hooksPath .githooks`. Write `.gitignore`: `node_modules/`, `dist/`, `config.json*`, `.runtime/`, `.superpowers/`, `.DS_Store`.
- [ ] **Step 2: Write the failing tests** in a temp clone that uses the hooks: `rejects every push` (pushing to a temp bare repo exits non-zero and the bare repo has no refs), `rejects a forced add of config.json` (`git add -f config.json` then commit exits non-zero), `allows a normal commit`.
- [ ] **Step 3:** Run `npm test -w server`. Expected: the two rejection tests fail.
- [ ] **Step 4:** Write both hooks as executable POSIX `sh`. `pre-push` prints `This repo is local only. Push blocked.` and exits 1. `pre-commit` rejects staged paths matching `(^|/)config\.json`.
- [ ] **Step 5:** Add the workspace files and both type files. Root scripts: `dev`, `build`, `start`, `test`, `typecheck`; `prepare` sets `core.hooksPath`.
- [ ] **Step 6:** `npm test && npm run typecheck` passes. Commit, including the spec and this plan.

### Task 2: Routing proxy, proven against real Feign clients

**Files:** Create `server/core/proxy.ts`. Test: `server/test/proxy.test.ts`. The proof apps live in the session scratchpad and are not committed.

**Interfaces — Produces:**

```ts
export type RouteDecision =
  | { kind: 'forward'; target: URL }
  | { kind: 'passthrough' }
  | { kind: 'reject'; reason: string };
export function decideRoute(host: string, routes: Record<string, HostRoute>, portOfRunning: (serviceId: string) => number | null): RouteDecision;
export function startProxy(opts: {
  getRoutes(): Record<string, HostRoute>;
  portOfRunning(serviceId: string): number | null;
  onReject(message: string): void;
}): Promise<{ port: number; close(): Promise<void> }>;
```

- [ ] **Step 1: Write failing tests** for `decideRoute`:
  - mapped and running on 8082 gives `forward` to `http://127.0.0.1:8082/`
  - mapped, not running, with a `url` gives `forward` to that URL
  - mapped, not running, no `url` gives `reject` with a reason containing the host name
  - unknown bare host `pricing-service` gives `reject`
  - `api.example.com` and `169.254.169.254` give `passthrough`
  - `Core-Service` matches the `core-service` route
- [ ] **Step 2: Write failing tests** for `startProxy` using local HTTP servers: method, path, query, headers and a 5 MB POST body arrive unchanged; a route URL with a path prefix (`http://127.0.0.1:<p>/api/core`) is joined with the request path; a rejected host returns 502 in under 1 s and calls `onReject`; a target that refuses the connection returns 502 saying it is not accepting connections; a route change takes effect on the next request; a request aimed at the proxy's own port returns 400, not a loop.
- [ ] **Step 3:** Run them; they fail. Implement on `127.0.0.1` with port 0, streaming both ways and dropping hop-by-hop headers. Use `https` when the route URL is HTTPS, and set `Host` to the target only for URL routes.
- [ ] **Step 4:** Tests pass. Commit.
- [ ] **Step 5: Proof.** In the scratchpad, create two minimal Spring Boot apps with `@FeignClient(name = "core-proxy", url = "core-service")`, called once at startup:
  - A: Boot 2.1.5, openfeign 2.1.1, `feign-httpclient` 10.2.0 (as in `inventory-data-service`)
  - B: Boot 2.6.4, openfeign 3.1.1, and the `feignVersion` from `inward-edge/gradle.properties`

  Copy the Gradle wrapper from those repos into each. Build both at the same time with JDK 11. Run each jar with `-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=<port>` against `startProxy`, routing `core-service` to a stub.
- [ ] **Step 6:** Expected: both print the stub's response for a GET and a PATCH. **If either fails, stop and take the result to the user.** Record the outcome in the spec's "Facts" section and commit.

### Task 3: Configuration store

**Files:** Create `server/core/config.ts`. Test: `server/test/config.test.ts`.

**Interfaces — Produces:**

```ts
export const MASK = '••••••••';
export function isSecretKey(key: string): boolean;   // password, passwd, secret, token, credential, api key, access key
export class ConfigStore {
  static open(file: string): Promise<ConfigStore>;
  readonly recoveredFrom: string | null;             // backup path when the file was corrupt
  get(): DashboardConfig;
  update(change: (draft: DashboardConfig) => void): Promise<DashboardConfig>; // validates, then saves
}
export function maskConfig(c: DashboardConfig): DashboardConfig;
export function unmaskInto(incoming: Record<string, string>, saved: Record<string, string>): Record<string, string>;
export class ConfigError extends Error {}
```

- [ ] **Step 1: Write failing tests:** missing file gives empty defaults; saved file has mode `0600`; ten concurrent `update` calls all persist; a failed validation leaves file and memory unchanged; duplicate ports are rejected naming both services; ports outside 1024-65535 are rejected; corrupt JSON is moved to `config.json.corrupt-<timestamp>` and `recoveredFrom` is set; `maskConfig` hides `SPRING_DATASOURCE_PASSWORD` and `spring.master-datasource.hikari.password` but not usernames, and masks the password inside `user:pass@host` URLs and `password=` query values; `unmaskInto` keeps the saved value when it receives the masked form, and accepts a new one.
- [ ] **Step 2:** Run; fail. Implement with a write queue and temp file plus rename. Run; pass. Commit.

### Task 4: Gradle runner and discovery

**Files:** Create `server/runners/registry.ts`, `server/runners/gradleSpringBoot/{index,detect,jdk,springConfig}.ts`, `server/core/discovery.ts`. Test: `server/test/{gradleDetect,gradleCommand,discovery,workspace}.test.ts`.

**Interfaces — Produces:**

```ts
export const runners: ServiceRunner[];                                   // registry.ts
export function discover(rootDir: string, runners: ServiceRunner[]): Promise<{ services: DetectedService[]; errors: { dir: string; message: string }[] }>;
export function reconcile(config: DashboardConfig, services: DetectedService[]): void; // adds ports and default routes
export function listJdks(): Promise<{ version: string; home: string }[]>; // jdk.ts
```

Runner settings: `jdkHome` and `jvmArgs`.

- [ ] **Step 1: Write failing detection tests** with fixture folders: single app from `build.gradle.kts` or `build.gradle`; root with only `settings.gradle.kts` and modules `api`, `worker`, `core` gives `repo:api` and `repo:worker`; Boot plugin applied only in the root build file still finds the modules; a library repo gives none; a commented-out annotation is ignored; no wrapper gives none; copies under `.superpowers/` or `build/` are ignored.
- [ ] **Step 2: Write failing metadata tests:** time zone `GMT` from a Dockerfile gives `jvmArgs` `-Xmx768m -Duser.timezone=GMT`; hints contain key names and no values, from a multi-document YAML; `spring.writer.hikari.jdbc-url` counts as a datasource key because of its `jdbc-url` leaf; both Kafka keys listed above are `messaging` hints; malformed YAML still yields the service, with a `warning`; a module named `migration` carries the warning `Runs database migrations`.
- [ ] **Step 3: Write failing command tests:**
  - prepare is `<repo>/gradlew --no-daemon :api:bootJar`, or `bootJar` for a single app; `gradlew.bat` with `shell: true` on `win32`
  - run is `<jdkHome>/bin/java`, then the JVM arguments, the two proxy flags, `-jar`, the jar
  - `jvmArgs` with a quoted value containing a space stays one argument
  - `resolveRun` ignores `-plain` jars, picks the newest of several, and with none fails with `No runnable jar in <dir>`
  - `getEnv().prepare` is only `JAVA_HOME`
  - `getEnv().run` has `SERVER_PORT`, `SPRING_OUTPUT_ANSI_ENABLED=ALWAYS`, and `SPRING_APPLICATION_JSON` holding the properties plus `server.port`, where the assigned port wins over a `server.port` property
  - `SPRING_KAFKA_BOOTSTRAP_SERVERS` is copied to each messaging hint key, unless the service overrides that key itself
  - global database URL `jdbc:mysql://localhost:3306` turns `jdbc:mysql://old:3307/orders?useSSL=false` into `jdbc:mysql://localhost:3306/orders?useSSL=false`; adding `/other` to the global URL changes nothing
  - global URL, username and password reach every matching hint key, including `spring.datasource-write.hikari.jdbc-url` and `spring.datasource.read.pool-config.username`; a per-service value wins and is used in full
  - the raw `SPRING_DATASOURCE_*` variables are absent from `getEnv().run`; a service with no datasource keys gets none
  - a URL that cannot be parsed is left alone and adds a warning naming the key
  - `describeTargets` gives host, database name and source, with no username, password or parameters
- [ ] **Step 4: Write failing discovery tests:** ports start at 8081 in alphabetical order; a second scan keeps them; new services take the lowest free number; a missing repo leaves the list but keeps its config; one runner throwing is reported in `errors` without hiding other repos; default routes map each repo name to its app, `bookkeeper` to `bookkeeper:api`, and `inventory-service` to `mercury-inventory-service:api`; an edited route is not overwritten; migration is never selected.
- [ ] **Step 5:** Run; fail. Implement. Host aliases for multi-module repos go to the `api` module; the one irregular name lives in a constant map in `detect.ts`. The default JDK is the newest installed 11, else the newest installed. Run; pass.
- [ ] **Step 6: Workspace test,** read-only, skipped when the folder is absent. Scanning `/Users/lakshay.nailwal/Desktop/repository` finds 27 apps: `bookkeeper` api, worker and migration, `mercury-inventory-service` api and worker, 22 single-app repos, and no `scm-utils`. Commit.

### Task 5: Ports and log buffer

**Files:** Create `server/core/ports.ts`, `server/core/logBuffer.ts`. Test: `server/test/{ports,logBuffer}.test.ts`.

**Interfaces — Produces:**

```ts
export function checkPort(port: number): Promise<{ free: true } | { free: false; holder: string | null }>;
export class LogBuffer extends EventEmitter {        // emits 'entry' (LogEntry) and 'clear'
  constructor(capacity?: number);                    // default 10_000
  write(stream: 'stdout' | 'stderr', chunk: Buffer): void;
  system(line: string): void;
  flush(): void;                                     // emit an unfinished last line
  since(seq: number): LogEntry[];
  clear(): void;                                     // seq keeps increasing
}
```

- [ ] **Step 1: Write failing port tests:** free port; taken on `0.0.0.0`, on `127.0.0.1` only, and on `::1` only are all reported taken; the holder names the process and pid on macOS and Linux.
- [ ] **Step 2: Write failing log tests:** a line split over two chunks is one entry; `é` split between chunks is intact; stdout and stderr partial lines do not mix; `\r\n` is handled; ANSI codes are kept in `line` but ignored for level detection; a stack trace after an `ERROR` line has level `ERROR`; `INFO` inside a message does not override a leading `WARN`; the 10,001st line drops the first; `since` returns only newer entries; a line over 16 KB is cut into pieces.
- [ ] **Step 3:** Run; fail. Implement (`checkPort` tries to connect to both loopback addresses, then to bind; holder from `lsof`, null on Windows). Run; pass. Commit.

### Task 6: Processes and orchestrator

**Files:** Create `server/core/{processes,buildQueue,health,orchestrator}.ts`. Test: `server/test/{processes,health,orchestrator}.test.ts`, `server/test/fixtures/fakeService.mjs`, `server/test/fixtures/fakeRunner.ts`.

**Interfaces — Produces:**

```ts
// processes.ts
export interface Running { pid: number; exited: Promise<number | null>; stop(graceMs: number): Promise<void> }
export function launch(step: CommandStep, env: NodeJS.ProcessEnv, log: LogBuffer): Running;
export class SurvivorStore {                         // .runtime/processes.json
  add(serviceId: string, pid: number): Promise<void>; remove(pid: number): Promise<void>;
  findSurvivors(): Promise<{ serviceId: string; pid: number }[]>; // pid AND start time must match
  stopSurvivor(pid: number): Promise<void>;
}
// buildQueue.ts
export class BuildQueue { run<T>(repoDir: string, signal: AbortSignal, job: () => Promise<T>): Promise<T> }
// health.ts
export type Probe = 'healthy' | { waiting: string };
export function probe(port: number, path: string | null): Promise<Probe>;
// orchestrator.ts
export class Orchestrator extends EventEmitter {     // emits 'change' and 'event' (string)
  constructor(deps: { config: ConfigStore; runners: ServiceRunner[]; survivors: SurvivorStore; timings?: Partial<Timings> });
  rescan(): Promise<void>;
  views(): ServiceView[];
  logs(id: string): LogBuffer;
  start(id: string, opts?: { skipBuild?: boolean }): Promise<void>; // resolves once accepted
  stop(id: string): Promise<void>;                                  // resolves once gone
  restart(id: string, opts?: { skipBuild?: boolean }): Promise<void>;
  stopAll(): Promise<void>;
}
export interface Timings { pollMs: number; graceMs: number; slowStartMs: number } // 2000, 10000, 180000
export class StartError extends Error { code: 'PORT_IN_USE' | 'UNKNOWN_SERVICE' | 'BAD_CONFIG' }
```

`fakeService.mjs` takes flags to delay health, answer health with a given status, exit with a code, ignore SIGTERM, and spawn a grandchild that holds a port.

- [ ] **Step 1: Write failing process tests:** output reaches the log; `stop` ends a grandchild whose parent already exited; a process ignoring SIGTERM is gone after the grace period; a missing command reports an error instead of crashing the server; a survivor with a reused pid but another start time is not listed.
- [ ] **Step 2: Write failing health tests:** 200 is healthy; 503 waits with its reason; 401, 403 and 404 with an open port are healthy; a refused connection waits; an endpoint that never answers times out after 1.5 s; a null path uses the TCP check.
- [ ] **Step 3: Write failing orchestrator tests:**
  - Stopped, Starting (building), Starting (booting), Healthy, in that order
  - failed build is Crashed, and the run step never happens
  - exit after Healthy is Crashed with the exit code; an exit caused by `stop` is Stopped
  - taken port rejects with `PORT_IN_USE`, naming port and holder, and starts nothing
  - two simultaneous `start` calls launch one process
  - `stop` during a build cancels it, including while queued
  - `stop` then immediate `start` gives one process
  - three builds: two at once at most; two in one repo never overlap; six services run together
  - `skipBuild` omits prepare
  - a command override replaces all steps and runs in the service's folder with the same environment
  - `slowStart` turns true after its limit, status stays Starting
  - changing an effective setting while running sets `restartNeeded`; changing it back clears it
  - precedence: global, then mapping, then per-service, then the assigned port
  - a mapped variable resolves to `http://localhost:<target port>`
  - a rejected call from service A is logged in A's terminal
  - build environment contains no per-service passwords
- [ ] **Step 4:** Run; fail. Implement. Run each service's operations through a per-service queue, with `stop` aborting the start in progress. Give each run its own `startProxy` listener, closed when the process ends. `restartNeeded` compares a hash of the effective settings, leaving out the proxy port. Strip the dashboard's own `DASHBOARD_*` variables from child environments. Run; pass. Commit.

### Task 7: Memory and git branch

**Files:** Create `server/core/system.ts`. Modify `server/core/orchestrator.ts` to fill `branch` and `memoryMb` in `views()`. Test: `server/test/system.test.ts`.

**Interfaces — Produces:**

```ts
export function groupMemoryMb(pids: number[]): Promise<Map<number, number>>; // whole process group per pid
export function availableMemoryMb(): Promise<number>;
export function gitBranch(dir: string): Promise<string | null>;              // short sha when detached
export const LOW_MEMORY_MB = 1536;
```

- [ ] **Step 1: Write failing tests:** a fake service with a child reports the sum of both; `vm_stat` sample text parses to free + inactive + speculative + purgeable pages times page size; branch name, detached head and non-repo folder.
- [ ] **Step 2:** Run; fail. Implement: one `ps` call for all services every 5 s, branches every 10 s; `os.freemem()` off macOS; per-service memory is null on Windows. Run; pass. Commit.

### Task 8: API, WebSocket and server start

**Files:** Create `server/api/{security,app,ws}.ts`, `server/index.ts`. Test: `server/test/{api,ws,shutdown}.test.ts`.

**Interfaces — Produces:**

| Route | Purpose |
|---|---|
| `GET /api/state` | `{ config (masked), services: ServiceView[], jdks, scanErrors, survivors, freeMemoryMb, lowMemory, notices }` |
| `PUT /api/root` `{ rootDir }` | set folder and scan |
| `POST /api/rescan` | scan again |
| `PATCH /api/config` `{ globalEnv?, hostRoutes?, envMappings? }` | each given section is replaced |
| `PATCH /api/services/:id` `Partial<ServiceConfig>` | per-service settings |
| `POST /api/services/:id/{start,stop,restart}` `{ skipBuild? }` | 202 |
| `POST /api/start` `{ ids, skipBuild? }`, `POST /api/stop` `{ ids }`, `POST /api/stop-all` | start returns a result per id |
| `DELETE /api/services/:id/logs` | clear |
| `POST /api/survivors/:pid/stop` | stop a listed survivor |

Errors are `{ error, code }`: 400 bad input, 404 unknown service, 409 port in use.

WebSocket `/ws`. Client sends `{ type: 'subscribe', serviceId, afterSeq }` or `{ type: 'unsubscribe', serviceId }`. Server sends `{ type: 'state', state }`, `{ type: 'logs', serviceId, entries }`, `{ type: 'cleared', serviceId }`, `{ type: 'event', message }`. Logs are batched every 50 ms.

- [ ] **Step 1: Write failing tests:** every route above; no saved password appears in any response or WebSocket message; sending the mask back keeps the password; a foreign `Origin` or `Host` gets 403 on REST and is refused on the WebSocket; one failed id in `/api/start` does not stop the others; reconnecting with `afterSeq` gives no gaps or repeats; a client that stops reading is disconnected once 8 MB is waiting; a non-existent root folder is a 400 and keeps the old one; the server refuses to start twice on one port, with a readable message.
- [ ] **Step 2: Write the failing shutdown test:** start the server as a child with one fake service that has a grandchild, send SIGINT, and expect all processes gone and ports free. Repeat with SIGTERM.
- [ ] **Step 3:** Run; fail. Implement. `index.ts` also serves `client/dist` when it exists. A second SIGINT force-stops. Run; pass. Commit.

### Task 9: Client: sidebar, lifecycle and terminals

**Files:** Create `client/` (Vite, Tailwind, `tsconfig`), `client/src/{main,App}.tsx`, `client/src/{api,useDashboard,logView}.ts`, `client/src/components/{Sidebar,ServiceRow,LogTerminal,LogPane}.tsx`. Test: beside each file as `*.test.ts(x)`.

**Interfaces:**
- Consumes: Task 8 routes and messages; types from `server/types.ts` by `import type`.
- Produces: `useDashboard(): { state, connected, events, actions }`, and

```ts
export type LevelFilter = 'ALL' | 'INFO' | 'WARN' | 'ERROR';   // exact level, not "and above"
export function visible(entries: LogEntry[], filter: LevelFilter): LogEntry[]; // logView.ts
```

- [ ] **Step 1: Write failing tests:** the row shows runner, branch, port, badge, phase and memory; Start is disabled while running and Stop while stopped; an invalid or duplicate port shows the server's message and keeps the typed text; Start Selected sends only checked ids; a port conflict message is shown on the right row; the restart-needed, slow-start, low-memory and migration notices appear; "skip build" is sent; a lost connection shows a banner and reconnects using the last `seq`; `visible` filters history, and system lines always show.
- [ ] **Step 2:** Run; fail. Implement the sidebar as sketched in the spec, with a first-run screen asking for the root folder. Run; pass.
- [ ] **Step 3: Terminals.** One xterm per open service with the fit and search addons. Tabs show one; split shows all open ones in a grid. Changing the filter rewrites the terminal from the client's copy (last 10,000 entries). Switching tabs keeps scroll position. Clear calls the API. Search has next and previous. New output does not pull the view down when the user has scrolled up.
- [ ] **Step 4:** `npm test && npm run typecheck && npm run build` pass. Commit.

### Task 10: Client: settings

**Files:** Create `client/src/components/SettingsPanel.tsx` with sections `Global`, `Hosts`, `Variables`, `Service`. Test: `SettingsPanel.test.tsx`.

- [ ] **Step 1: Write failing tests:**
  - Global: Kafka brokers (`SPRING_KAFKA_BOOTSTRAP_SERVERS`), database URL, username and password (`SPRING_DATASOURCE_*`) with the note `Only the host and port are used. Each service keeps its own database name.`, custom key-value rows, and the notice `Services use the database and Kafka from their own config unless you override them here. Workers will consume real messages.`
  - Hosts: collapsed, headed `Matched automatically`; each row has a host, a service picker and an optional URL labelled `Used when the service is not running`
  - Variables: name and target service, with the resolved URL shown
  - Service: the resulting database and Kafka targets with their source, fields built from `settingFields`, one input per datasource hint, custom variables, custom properties, command override
  - password inputs are hidden and untouched ones send the mask back; blank names and duplicate names are refused; unsaved edits survive a live state update
- [ ] **Step 2:** Run; fail. Implement without naming Gradle, Spring or Java in client code, except the Kafka and database variable names. Run; pass. Commit.

### Task 11: README and real run

**Files:** Create `README.md`. Modify: whatever the real run shows is wrong, each fix with a test.

- [ ] **Step 1:** Write the README: requirements, install, `npm run dev`, `npm run build && npm start`, first use, how routing works, shared database and Kafka warning, why pushes are blocked, troubleshooting, and "Adding a runner" with a complete small Node runner example and the one-line registry change.
- [ ] **Step 2:** Test that README example: copy it into a test, register it, and run a fake service through it.
- [ ] **Step 3: Safe checks in a browser,** using a temp root folder of fake services: start, stop, restart, crash, port conflict, tabs, split, search, filters, clear, reload during output.
- [ ] **Step 4: Ask the user** which two real services to start and which database and Kafka they should use. Wait for the answer.
- [ ] **Step 5:** Start both, make one call the other, and confirm the call arrived locally. Then stop the callee and confirm the 502 line names it.
- [ ] **Step 6:** Stop All. Confirm no process or port is left, and that `git status` in both repos matches a copy taken before Step 5.
- [ ] **Step 7:** Check the guards: `git remote` is empty, `config.json` is untracked and has mode `0600`. Commit.
