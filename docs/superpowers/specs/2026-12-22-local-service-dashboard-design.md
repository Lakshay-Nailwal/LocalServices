# Local Service Dashboard: Design

Status: approved 2026-12-22; Kafka and proof details updated during planning. Items marked **(call)** are the author's choices, not something the user asked for.

## Intent

One local web page to discover, configure, start, stop and watch several backend services. Typical use is 3-4 services at once, and the tool must impose no limit: the machine is the only cap.

## Goals

- Start any set of services with correct ports and with calls between them routed to the local copies.
- Never modify a service's source or config files.
- Stop means stopped: no leftover JVMs or held ports.
- Adding another build tool or runtime means adding one runner file.
- The tool and its saved passwords cannot reach GitHub by accident.

## Non-goals

- Starting MySQL. Local Kafka and Redis were added on 2026-12-22 at the user's request, as Docker containers. Remote access, multiple users, deployment.
- Maven, Node and Docker runners. Only the extension point is built now.

## Anti-goals

- Silently sending traffic to staging or any other remote environment.
- Starting `bookkeeper` migration without an explicit selection.

## Facts from the repos (2026-12-22)

- About 424 of 482 `@FeignClient`s hardcode a bare host (`url = "core-service"`); 54 use `${...}`.
- Cached Spring Cloud versions (2.1.1, 3.0.2, 3.1.1, 3.1.3) read JVM proxy settings. Proven 2026-12-22: Feign GET and PATCH calls to `core-service` went through the proxy on Boot 2.1.5 with feign-httpclient 10.2.0 and on Boot 2.6.4 with 11.8.
- `mercury-inventory-service` has api, worker and a library module `core`, with no root build file. `bookkeeper` has api, worker, migration and a library module `core`.
- `scm-utils` is a library repo.
- Services target Java 8 or 11. Gradle wrappers range from 5.4.1 to 7.6. The default JDK is 17, which Gradle 5.4.1 cannot run on. JDK 11 is installed.
- Datasource keys differ: `spring.datasource.url`, `spring.datasource.write.url`, `master-datasource.hikari.jdbc-url` and others.
- Dockerfiles set different time zones (`inward-service` GMT, `core-service` Asia/Kolkata).
- The `inventory-service` host is served by `mercury-inventory-service` api, so host names do not always match folder names.
- The Mac has 16 GB RAM and 8 CPUs.

## Approaches

1. **`gradlew bootRun`** (original spec). The app is a child of the Gradle daemon, so killing the wrapper's process tree can miss it. Gradle stays in memory, and proxy settings are harder to keep off Gradle itself.
2. **Build the jar with Gradle, run it with `java`.** The tool owns the app process, Gradle can exit, and the proxy applies only to the app. Costs a separate build step.

**Chosen by the user: 2.** `bootRun` remains possible through the per-service command override.

## Structure

```
local-service-dashboard/
  server/            Node, TypeScript, Express, ws
    runners/         ServiceRunner interface, registry, GradleSpringBootRunner
    discovery        scans the root folder using the registered runners
    orchestrator     lifecycle, state, ports, health
    proxy            routes service host names
    logs             per-service ring buffer and WebSocket stream
    config           load, validate, save config.json
  client/            React, TypeScript, Tailwind, xterm.js, Vite
  config.json        git-ignored
  README.md
```

TypeScript on the server is a **(call)**, so both sides share types.

## Runner interface

- `detect(dir)` returns zero or more services. One repo can yield several.
- `buildCommand(service, runtimeConfig)` returns ordered steps: any number of `prepare` steps that must exit 0, then one long-running `run` step. This extends the spec's single command, and is what lets the build and run stages stay generic.
- `getEnv(service, runtimeConfig)` returns environment variables, separately for `prepare` and `run`.
- `healthCheck(service)` optionally returns an HTTP path. Without it, only the TCP check is used.

Nothing outside `runners/` may mention Gradle, Spring or Java.

### GradleSpringBootRunner

- A repo is a candidate if it has the Gradle wrapper and a root build or settings file.
- An app is a module that has the Spring Boot plugin and a `src/main` class annotated `@SpringBootApplication`. This excludes `scm-utils` and the `core` modules.
- Ids are `repo` for single-app repos and `repo:module` otherwise.
- Prepare: `./gradlew bootJar` or `:module:bootJar` (`gradlew.bat` on Windows). Run: `java <jvmArgs> -jar <jar>`.
- The jar is found in the module's `build/libs`, ignoring `-plain` jars. If more than one candidate remains, use the one the build just wrote; otherwise fail with the list.
- JDK per service. Default: installed JDK 11, for both build and run. On macOS, JDKs come from `/usr/libexec/java_home -V`; elsewhere from `JAVA_HOME` or a path typed by the user.
- JVM arguments per service. Default `-Xmx768m` **(call)**, plus the `-Duser.timezone` value from the repo's Dockerfile when there is one **(call)**. Without a heap limit each JVM could take up to a quarter of RAM.

## Configuration

Precedence, lowest to highest: global overrides, mappings, per-service overrides, assigned port.

- **Global:** Kafka brokers and custom environment variables. No service uses the standard Kafka key, so the value is also sent to each service's own keys (`spring.cloud.stream.kafka.binder.brokers`, `transaction-outbox.kafka-bootstrap-servers`).
- **Global database (user's decision):** URL, username and password. The services use 6 different database names, so the global URL supplies only the host and port; each service keeps its own database name and URL parameters. A database name typed in the global URL is ignored, with a note saying so. The values are written to each service's own datasource keys, read and write alike. A service whose URL cannot be rewritten shows a warning.
- **Per service:** port, JDK, JVM arguments, start command override, datasource fields, custom environment variables, and Spring properties by their exact key. The properties are sent through `SPRING_APPLICATION_JSON`, so custom keys such as `master-datasource.hikari.jdbc-url` work and passwords do not appear in the process list.
- Per-service datasource fields are optional and win over the global ones; a URL typed there is used in full. The tool reads the service's own URLs at launch to rewrite them. It shows the resulting database host and name and the Kafka brokers for each service, never usernames or passwords from the file.
- **Ports:** assigned once from 8081 upward, then remembered. Duplicates are rejected.
- A command override replaces all steps. It is run through the shell in the service's folder with the same environment.
- Changing settings of a running service marks it "restart needed".

## Routing calls between services

- **Hardcoded hosts:** the run step gets `-Dhttp.proxyHost=127.0.0.1` and `-Dhttp.proxyPort=<proxy port>`. The proxy decides per request:
  1. Host mapped to a discovered service that is running: forward to its port.
  2. Host has a URL set by the user: forward there.
  3. Mapped but not running, or a bare name with no mapping: return 502 at once, naming the host, and write a line in the caller's terminal when the caller can be identified, otherwise in the dashboard's event list.
  4. Any other host containing a dot: pass through unchanged.
- Host mappings are pre-filled where the host matches a repo name, plus `inventory-service` to `mercury-inventory-service:api` and `bookkeeper` to `bookkeeper:api`. Nothing has to be typed: hosts are matched automatically (user's decision). The Hosts section is collapsed and only for exceptions, such as a staging URL. Routing is looked up live, so port changes need no restart of callers.
- HTTPS calls do not use this proxy.
- **Placeholder clients:** the UI maps a variable such as `APP_PRODUCT_URL` to a service, injected into every service as `http://localhost:<port>`.
- **First build task:** prove the proxy with a real Feign call from two throwaway apps that use the services' own library versions, one on Spring Boot 2.1.5 and one on 2.6.4. Real services are tested last, with the user's go-ahead, because booting them touches shared Kafka and databases. If either fails, stop and come back to the user.

## Lifecycle

States: `Stopped`, `Starting` (with a "building" or "booting" label), `Healthy`, `Crashed`.

- Before launch, check the port. If taken, do not start; show the port and, where the OS allows, the process holding it. Never kill that process.
- Builds run at most two at a time **(call)** to avoid exhausting memory. This limits builds, not running services.
- Start has a "skip build" option that reuses the last jar.
- Health: poll `/actuator/health` every 2 seconds. A 200 means `Healthy`. If the endpoint answers 404, 401 or 403, an open TCP port counts. A 503 stays `Starting`, with the reason shown.
- No start timeout; after 3 minutes the badge shows "slow start". An unexpected exit at any stage is `Crashed`, with the exit code.
- Stop: end the process tree politely, then force after 10 seconds. `Stopped` is shown only once the process is gone and the port is free. Stop during a build cancels the build.
- Stopping the dashboard stops everything it started. Process ids and start times are recorded, so after a hard crash the next launch lists survivors and offers to stop them, only when both still match.
- Memory use is shown per service, with free system memory. Low memory gives a warning and never blocks.

## Interface

```
+---------------------------+------------------------------------------+
| [Start sel] [Stop sel]    | Tabs | Split      Search [____]  [Clear] |
| [Stop all]   Free 5.1 GB  | Level: ALL INFO WARN ERROR               |
|---------------------------|------------------------------------------|
| [x] inward-service        | inward-service   | core-service          |
|     Gradle  master  :8081 |                  |                       |
|     Healthy  612 MB  > # r | live log ...     | live log ...          |
| [x] core-service          |                  |                       |
|     Gradle  master  :8082 |                  |                       |
|     Starting (building)   |                  |                       |
|---------------------------|                  |                       |
| Settings: Global | Hosts  |                  |                       |
| | Variables | Service     |                  |                       |
+---------------------------+------------------------------------------+
```

- Logs keep the last 10,000 lines per service in memory **(call)** and replay on reconnect. Nothing is written to disk.
- Lines without a level, such as stack traces, inherit the level of the line above. Filters apply to history as well as new lines. Clear empties the buffer.

## Safety

- The dashboard, WebSocket and proxy listen on 127.0.0.1 only. Requests with a foreign `Origin` or `Host` are rejected, since the tool can run commands.
- `config.json` is git-ignored, saved with owner-only permissions, and written atomically. The API masks passwords; a masked value sent back leaves the saved one unchanged.
- The folder sits outside every service repo and is its own local git repository with no remote. A `pre-push` hook rejects every push and a `pre-commit` hook rejects `config.json`. Hooks can be bypassed on purpose; they guard against accidents.
- The tool writes no files of its own into service repos. Gradle writes its usual `build` and `.gradle` folders.
- Services keep using whatever database and Kafka their own config points to unless overridden. The settings page says so, because workers will consume real messages from there.

## Testing

- Unit: detection (single app, multi-module, library, missing root build file), command and environment building, precedence, port assignment, proxy decisions, log levels, secret masking.
- Integration with small fake services: start, health, crash, port conflict, stopping a process with children, cancelling a build.
- Real run: two services from this workspace that call each other, then stop, checking no process or port is left.
- Windows paths are covered by unit tests only; there is no Windows machine here.

## Left to the builder

Library choices within the stack, component layout, visual styling, API shapes.
