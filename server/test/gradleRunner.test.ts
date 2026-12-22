import { utimesSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { gradleSpringBootRunner } from '../runners/gradleSpringBoot/index.ts';
import { readOnlyUrl } from '../runners/gradleSpringBoot/springConfig.ts';
import { parseJavaHomeList } from '../runners/gradleSpringBoot/jdk.ts';
import type { RuntimeConfig } from '../runners/types.ts';
import { tree } from './helpers.ts';

const jdks = [{ version: '17.0.2', home: '/jdk17' }, { version: '11.0.9', home: '/jdk11old' }, { version: '11.0.16', home: '/jdk11' }];
const runner = gradleSpringBootRunner({ platform: 'darwin', listJdks: async () => jdks, jdkExists: () => true });
const APP = '@SpringBootApplication\nclass App\n';
const KTS = 'plugins { id("org.springframework.boot") version "2.6.4" }';
const main = (m = '') => `${m}src/main/kotlin/com/x/App.kt`;
const yml = (m = '') => `${m}src/main/resources/application.yml`;
const single = (extra: Record<string, string> = {}) => tree({ 'svc/gradlew': '', 'svc/build.gradle.kts': KTS, [`svc/${main()}`]: APP, ...extra });
const detect = async (root: string, dir = 'svc') => runner.detect(path.join(root, dir));
const rc = (over: Partial<RuntimeConfig> = {}): RuntimeConfig => ({
  port: 8085, proxyPort: 5555, settings: { jdkHome: '/jdk11', jvmArgs: '-Xmx768m' }, globalEnv: {}, env: {}, properties: {}, ...over });

describe('detect', () => {
  test('a single app, from either build file', async () => {
    const [s, ...rest] = await detect(single());
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ id: 'svc', runnerType: 'gradle-spring-boot', runnerLabel: 'Gradle', hostAliases: ['svc'] });
    const groovy = tree({ 'svc/gradlew': '', 'svc/build.gradle': "plugins { id 'org.springframework.boot' version '2.1.5' }", 'svc/src/main/java/A.java': '  @SpringBootApplication\nclass A {}' });
    expect(await detect(groovy)).toHaveLength(1);
  });
  test('modules of a repo with no root build file; the library module is skipped', async () => {
    const root = tree({
      'mercury-inventory-service/gradlew': '', 'mercury-inventory-service/settings.gradle.kts': 'rootProject.name="x"\ninclude("api")\ninclude("core")\n// include("old")\ninclude("worker")',
      ...Object.fromEntries(['api', 'core', 'worker', 'old'].map((m) => [`mercury-inventory-service/${m}/build.gradle.kts`, KTS])),
      [`mercury-inventory-service/${main('api/')}`]: APP, [`mercury-inventory-service/${main('worker/')}`]: APP, [`mercury-inventory-service/${main('old/')}`]: APP,
      [`mercury-inventory-service/${main('core/')}`]: 'class Library',
    });
    const found = await detect(root, 'mercury-inventory-service');
    expect(found.map((s) => s.id)).toEqual(['mercury-inventory-service:api', 'mercury-inventory-service:worker']);
    expect(found.map((s) => s.hostAliases)).toEqual([['mercury-inventory-service', 'inventory-service'], []]);
  });
  test('the plugin may be applied from the root build file only', async () => {
    const root = tree({
      'svc/gradlew': '', 'svc/settings.gradle': 'include(\n  "core",\n  "api",\n  "migration"\n)', 'svc/build.gradle': 'subprojects { apply plugin: "org.springframework.boot" }',
      'svc/api/build.gradle': '', [`svc/${main('api/')}`]: APP, 'svc/migration/build.gradle': '', [`svc/${main('migration/')}`]: APP, 'svc/core/build.gradle': '',
    });
    const found = await detect(root);
    expect(found.map((s) => s.id)).toEqual(['svc:api', 'svc:migration']);
    expect(found[0]!.warning).toBeUndefined();
    expect(found[1]!.warning).toBe('Runs database migrations');
  });
  test.each([
    ['a library', { 'svc/gradlew': '', 'svc/build.gradle.kts': 'implementation("org.springframework.boot:spring-boot-starter")', [`svc/${main()}`]: 'class X' }],
    ['a commented-out annotation', { 'svc/gradlew': '', 'svc/build.gradle.kts': KTS, [`svc/${main()}`]: '// @SpringBootApplication\nclass X' }],
    ['no wrapper', { 'svc/build.gradle.kts': KTS, [`svc/${main()}`]: APP }],
    ['copies in build and hidden folders', { 'svc/gradlew': '', 'svc/build.gradle.kts': KTS, [`svc/.superpowers/x/${main()}`]: APP, [`svc/build/${main()}`]: APP }],
    ['an empty folder', { 'svc/readme.md': '' }],
  ])('%s gives nothing', async (_n, files) => {
    expect(await detect(tree(files))).toEqual([]);
  });
  test('default settings come from the Dockerfile time zone and the newest JDK 11', async () => {
    const [s] = await detect(single({ 'svc/Dockerfile': 'CMD ["java", "-Duser.timezone=GMT", "-jar", "x.jar"]' }));
    expect(s!.defaultSettings).toEqual({ jdkHome: '/jdk11', jvmArgs: '-Xmx768m -Duser.timezone=GMT' });
    expect(s!.settingFields.map((f) => f.key)).toEqual(['jdkHome', 'jvmArgs']);
    expect(s!.settingFields[0]!.options).toEqual(['/jdk17', '/jdk11old', '/jdk11']);
  });
  test('hints name the keys, never the values', async () => {
    const [s] = await detect(single({ [`svc/${yml()}`]: `
spring:
  cloud.stream.kafka.binder:
    brokers: secret-broker:9092
  writer:
    hikari: { jdbc-url: "jdbc:mysql://secret-host/db", username: secret-user, password: secret-pw }
---
spring:
  master-datasource: { url: "jdbc:mysql://secret-host/db" }
transaction-outbox: { kafka-bootstrap-servers: secret-broker }
security: { username: other }
app: { product: { url: "http://secret-host" } }
` }));
    expect(s!.propertyHints).toEqual([
      { key: 'spring.cloud.stream.kafka.binder.brokers', group: 'messaging', secret: false },
      { key: 'spring.writer.hikari.jdbc-url', group: 'datasource', secret: false },
      { key: 'spring.writer.hikari.username', group: 'datasource', secret: false },
      { key: 'spring.writer.hikari.password', group: 'datasource', secret: true },
      { key: 'spring.master-datasource.url', group: 'datasource', secret: false },
      { key: 'transaction-outbox.kafka-bootstrap-servers', group: 'messaging', secret: false },
    ]);
    expect(JSON.stringify(s)).not.toContain('secret-');
  });
  test('unreadable YAML still lists the service, with a warning that quotes nothing', async () => {
    const [s] = await detect(single({ [`svc/${yml()}`]: 'a: b: secret-value\n\t- x' }));
    expect(s!.warning).toMatch(/application\.yml could not be read/);
    expect(s!.warning).not.toContain('secret-value');
  });
});

describe('buildCommand', () => {
  const FLAGS = ['-Dhttp.proxyHost=127.0.0.1', '-Dhttp.proxyPort=5555'];
  test('builds the jar, then runs the newest runnable one', async () => {
    const root = single({ 'svc/build/libs/svc-1.jar': '', 'svc/build/libs/svc-2.jar': '', 'svc/build/libs/svc-2-plain.jar': '', 'svc/build/libs/svc-2-sources.jar': '' });
    const libs = path.join(root, 'svc/build/libs');
    utimesSync(path.join(libs, 'svc-1.jar'), 1000, 1000);
    const [s] = await detect(root);
    const plan = await runner.buildCommand(s!, rc({ settings: { jdkHome: '/jdk11', jvmArgs: `-Xmx1g -Da="x y" '-Db=z z'` } }));
    expect(plan.prepare).toEqual([{ command: path.join(root, 'svc/gradlew'), args: ['--no-daemon', 'bootJar'], cwd: path.join(root, 'svc') }]);
    expect(await plan.resolveRun()).toEqual({ command: '/jdk11/bin/java', cwd: path.join(root, 'svc'),
      args: ['-Xmx1g', '-Da=x y', '-Db=z z', ...FLAGS, '-jar', path.join(libs, 'svc-2.jar')] });
  });
  test('a module is built by its path', async () => {
    const root = tree({ 'svc/gradlew': '', 'svc/settings.gradle': "include 'api'", 'svc/api/build.gradle': "id 'org.springframework.boot'", [`svc/${main('api/')}`]: APP });
    const [s] = await detect(root);
    expect((await runner.buildCommand(s!, rc())).prepare[0]!.args).toEqual(['--no-daemon', ':api:bootJar']);
  });
  test('no jar is a readable error', async () => {
    const root = single();
    const [s] = await detect(root);
    await expect((await runner.buildCommand(s!, rc())).resolveRun()).rejects.toThrow(`No runnable jar in ${path.join(root, 'svc/build/libs')}`);
  });
  test('a missing JDK is a readable error', async () => {
    const [s] = await detect(single());
    const strict = gradleSpringBootRunner({ platform: 'darwin', listJdks: async () => jdks, jdkExists: () => false });
    await expect(strict.buildCommand(s!, rc({ settings: { jdkHome: '/gone' } }))).rejects.toThrow(/No Java found at \/gone/);
  });
  test('Windows uses the batch wrapper', async () => {
    const [s] = await detect(single({ 'svc/gradlew.bat': '' }));
    const windows = gradleSpringBootRunner({ platform: 'win32', listJdks: async () => jdks, jdkExists: () => true });
    expect((await windows.buildCommand(s!, rc())).prepare[0]).toMatchObject({ command: 'gradlew.bat', shell: true });
  });
});

describe('getEnv', () => {
  const config = `
spring:
  datasource-write: { hikari: { jdbc-url: "jdbc:mysql://old:3307/orders?useSSL=false", username: u1, password: p1 } }
  datasource: { read: { url: "jdbc:mysql://replica/orders?x=1", pool-config: { username: u2 } } }
  cloud.stream.kafka.binder.brokers: old-kafka:9092
`;
  const env = async (over: Partial<RuntimeConfig>, text = config) => {
    const [s] = await detect(single({ [`svc/${yml()}`]: text }));
    const { run, ...rest } = await runner.getEnv(s!, rc(over));
    return { ...rest, run, json: JSON.parse(run.SPRING_APPLICATION_JSON!) as Record<string, string> };
  };
  const globals = { SPRING_DATASOURCE_URL: 'jdbc:mysql://localhost:3306', SPRING_DATASOURCE_USERNAME: 'root', SPRING_DATASOURCE_PASSWORD: 'pw' };

  test('the build gets Java only', async () => {
    expect((await env({ env: { X_PASSWORD: 'x' }, globalEnv: globals })).prepare).toEqual({ JAVA_HOME: '/jdk11' });
  });
  test('a variable the service asks for and nobody set gets a stand-in, and the log says so', async () => {
    const text = 'aws: { id: "${T_AWS_ID}", secret: "${T_AWS_SECRET}", region: "${T_REGION:ap-south-1}" }\nname: x\nlabel: "[${name}, %X{T_TRACE}] ${T_URL}/a"\n';
    const e = await env({ env: { T_AWS_ID: 'mine' }, globalEnv: { T_URL: 'http://u' } }, text);
    expect(e.run).toMatchObject({ T_AWS_ID: 'mine', T_AWS_SECRET: 'not-set-locally', T_URL: 'http://u' });
    expect(Object.keys(e.run).filter((k) => ['T_REGION', 'T_TRACE', 'name'].includes(k))).toEqual([]);
    expect(e.warnings).toEqual([expect.stringMatching(/^No value is set for T_AWS_SECRET, so/)]);
    expect((await env({ properties: { T_AWS_ID: 'p' } }, 'a: "${T_AWS_ID}"')).run.T_AWS_ID).toBeUndefined();
    vi.stubEnv('T_AWS_ID', 'inherited');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    expect((await env({}, 'a: "${T_AWS_ID}"')).run.T_AWS_ID).toBeUndefined();
    expect((await env({}, config)).warnings).toEqual([]);
  });
  test('the assigned port wins over a port property', async () => {
    const e = await env({ properties: { 'server.port': '9', 'app.x': 'y' }, env: { A: '1' } });
    expect(e.run).toMatchObject({ SERVER_PORT: '8085', SPRING_OUTPUT_ANSI_ENABLED: 'ALWAYS', A: '1', JAVA_HOME: '/jdk11' });
    expect(e.json).toEqual({ 'server.port': '8085', 'app.x': 'y' });
  });
  test.each(['jdbc:mysql://localhost:3306', 'jdbc:mysql://localhost:3306/other?z=1', 'localhost:3306', 'jdbc:mysql://me:pw@localhost:3306/'])('global database %s replaces host and port only', async (url) => {
    const e = await env({ globalEnv: { ...globals, SPRING_DATASOURCE_URL: url } });
    expect(e.json).toEqual({
      'server.port': '8085',
      'spring.datasource-write.hikari.jdbc-url': 'jdbc:mysql://localhost:3306/orders?useSSL=false',
      'spring.datasource-write.hikari.username': 'root', 'spring.datasource-write.hikari.password': 'pw',
      'spring.datasource.read.url': 'jdbc:mysql://localhost:3306/orders?x=1', 'spring.datasource.read.pool-config.username': 'root',
    });
    expect(Object.keys(e.run).filter((k) => k.startsWith('SPRING_DATASOURCE'))).toEqual([]);
    expect(e.warnings).toEqual([]);
  });
  test('per-service values win, as a property or a variable, and are used in full', async () => {
    const e = await env({ globalEnv: globals, properties: { 'spring.datasource-write.hikari.jdbc-url': 'jdbc:mysql://mine/z' }, env: { SPRING_DATASOURCE_READ_URL: 'jdbc:mysql://mine/r' } });
    expect(e.json['spring.datasource-write.hikari.jdbc-url']).toBe('jdbc:mysql://mine/z');
    expect(e.json).not.toHaveProperty(['spring.datasource.read.url']);
    expect(e.run.SPRING_DATASOURCE_READ_URL).toBe('jdbc:mysql://mine/r');
  });
  test('a per-service SPRING_DATASOURCE_URL is passed on', async () => {
    const e = await env({ globalEnv: globals, env: { SPRING_DATASOURCE_URL: 'jdbc:mysql://mine/z' } }, 'spring: { datasource: { url: "jdbc:mysql://old/a" } }');
    expect(e.run.SPRING_DATASOURCE_URL).toBe('jdbc:mysql://mine/z');
    expect(e.json).toEqual({ 'server.port': '8085' });
  });
  test('a per-service variable may keep the dashes as underscores', async () => {
    const own = 'x: { hikari: { jdbc-url: "jdbc:mysql://old/a" } }\nspring: { kafka: { bootstrap-servers: "old:9092" } }';
    const over = { globalEnv: { ...globals, SPRING_KAFKA_BOOTSTRAP_SERVERS: 'global:9092' }, env: { X_HIKARI_JDBC_URL: 'jdbc:mysql://mine/z', SPRING_KAFKA_BOOTSTRAP_SERVERS: 'mine:9092' } };
    expect((await env(over, own)).json).toEqual({ 'server.port': '8085' });
    const [s] = await detect(single({ [`svc/${yml()}`]: own }));
    expect(await runner.describeTargets!(s!, rc(over))).toEqual([
      { label: 'Database', value: 'mine/z', source: 'service' }, { label: 'Kafka', value: 'mine:9092', source: 'service' },
    ]);
  });
  test('local Kafka and Redis replace the shared addresses, but not a per-service value', async () => {
    const own = 'spring: { redis: { host: old, port: 1 }, cloud.stream: { kafka.binder: { brokers: "old:9092", replicationFactor: 3 }, bindings.x.producer.replicationFactor: 2 } }\ntransaction-outbox: { kafka-bootstrap-servers: "old:9092" }';
    const over = { local: { kafka: 'localhost:9092', redis: 'localhost:6379' }, globalEnv: { SPRING_KAFKA_BOOTSTRAP_SERVERS: 'shared:9094', SPRING_REDIS_HOST: 'shared' } };
    const e = await env(over, own);
    expect(e.json).toEqual({
      'server.port': '8085', 'spring.cloud.stream.kafka.binder.brokers': 'localhost:9092', 'transaction-outbox.kafka-bootstrap-servers': 'localhost:9092',
      'spring.cloud.stream.kafka.binder.replicationFactor': '1', 'spring.cloud.stream.bindings.x.producer.replicationFactor': '1',
    });
    expect(e.run).toMatchObject({ SPRING_REDIS_HOST: 'localhost', SPRING_REDIS_PORT: '6379', SPRING_KAFKA_BOOTSTRAP_SERVERS: 'localhost:9092' });
    const [s] = await detect(single({ [`svc/${yml()}`]: own }));
    expect(await runner.describeTargets!(s!, rc(over))).toEqual([{ label: 'Kafka', value: 'localhost:9092', source: 'local' }, { label: 'Redis', value: 'localhost', source: 'local' }]);
    expect(await runner.describeTargets!(s!, rc({ ...over, properties: { 'spring.redis.host': 'mine' } }))).toContainEqual({ label: 'Redis', value: 'mine', source: 'service' });
    expect(await runner.describeTargets!(s!, rc({ globalEnv: over.globalEnv }))).toContainEqual({ label: 'Redis', value: 'shared', source: 'global' });
  });
  test('a variable set for every service shows as global', async () => {
    const [s] = await detect(single({ [`svc/${yml()}`]: 'x: { hikari: { jdbc-url: "jdbc:mysql://old/a" } }' }));
    expect(await runner.describeTargets!(s!, rc({ globalEnv: { X_HIKARI_JDBC_URL: 'jdbc:mysql://all/z' } }))).toEqual([{ label: 'Database', value: 'all/z', source: 'global' }]);
  });
  test('global Kafka shows as global for the standard key', async () => {
    const [s] = await detect(single({ [`svc/${yml()}`]: 'spring: { kafka: { bootstrap-servers: "old:9092" } }' }));
    expect(await runner.describeTargets!(s!, rc({ globalEnv: { SPRING_KAFKA_BOOTSTRAP_SERVERS: 'global:9092' } }))).toEqual([{ label: 'Kafka', value: 'global:9092', source: 'global' }]);
  });
  test('a service without a database gets no database settings', async () => {
    const e = await env({ globalEnv: globals }, 'spring: { x: 1 }');
    expect(e.json).toEqual({ 'server.port': '8085' });
    expect(Object.keys(e.run).filter((k) => k.includes('DATASOURCE'))).toEqual([]);
  });
  test('an unusual URL is left alone and reported by key', async () => {
    const e = await env({ globalEnv: globals }, 'spring: { datasource: { url: "jdbc:h2:mem:secret-db" } }');
    expect(e.json).not.toHaveProperty(['spring.datasource.url']);
    expect(e.warnings).toHaveLength(1);
    expect(e.warnings[0]).toContain('spring.datasource.url');
    expect(e.warnings[0]).not.toContain('secret-db');
  });
  test('global Kafka reaches the keys the service really uses', async () => {
    const e = await env({ globalEnv: { SPRING_KAFKA_BOOTSTRAP_SERVERS: 'localhost:9092' } });
    expect(e.json['spring.cloud.stream.kafka.binder.brokers']).toBe('localhost:9092');
    expect(e.run.SPRING_KAFKA_BOOTSTRAP_SERVERS).toBe('localhost:9092');
    const own = await env({ globalEnv: { SPRING_KAFKA_BOOTSTRAP_SERVERS: 'localhost:9092' }, properties: { 'spring.cloud.stream.kafka.binder.brokers': 'mine' } });
    expect(own.json['spring.cloud.stream.kafka.binder.brokers']).toBe('mine');
  });
  test('targets show where it will connect, without logins or parameters', async () => {
    const [s] = await detect(single({ [`svc/${yml()}`]: config }));
    expect(await runner.describeTargets!(s!, rc())).toEqual([
      { label: 'Database', value: 'old:3307/orders', source: 'own file' },
      { label: 'Database', value: 'replica/orders', source: 'own file' },
      { label: 'Kafka', value: 'old-kafka:9092', source: 'own file' },
    ]);
    expect(await runner.describeTargets!(s!, rc({ globalEnv: globals, properties: { 'spring.cloud.stream.kafka.binder.brokers': 'mine:1' } }))).toEqual([
      { label: 'Database', value: 'localhost:3306/orders', source: 'global' },
      { label: 'Kafka', value: 'mine:1', source: 'service' },
    ]);
  });
});

test('parses the macOS JDK list', () => {
  expect(parseJavaHomeList(`Matching Java Virtual Machines (2):
    17.0.20.1 (x86_64) "Eclipse Adoptium" - "OpenJDK 17.0.20.1" /L/temurin 17/Contents/Home
    1.8.0_292 (x86_64) "Amazon" - "Amazon Corretto 8" /L/c8/Contents/Home
/L/temurin 17/Contents/Home`)).toEqual([
    { version: '17.0.20.1', home: '/L/temurin 17/Contents/Home' }, { version: '1.8.0_292', home: '/L/c8/Contents/Home' }]);
});

describe('prod', () => {
  const YML = `spring:
  datasource: { url: "jdbc:mysql://old:3306/shop?useSSL=false", username: o, password: o }
  reader: { datasource: { hikari: { jdbc-url: "jdbc:mysql://old/read", username: o, password: o } } }
  redis: { host: own }
  kafka: { bootstrap-servers: own }`;
  const globalEnv = { SPRING_DATASOURCE_URL: 'jdbc:mysql://prod-db:3306', SPRING_DATASOURCE_USERNAME: 'ro', SPRING_DATASOURCE_PASSWORD: 'pw', SPRING_KAFKA_BOOTSTRAP_SERVERS: 'staging:9094' };
  const env = async (over: Partial<RuntimeConfig> = {}, text = YML) => {
    const [s] = await detect(single({ [`svc/${yml()}`]: text }));
    const config = rc({ production: true, globalEnv, ...over });
    return { json: JSON.parse((await runner.getEnv(s!, config)).run.SPRING_APPLICATION_JSON!) as Record<string, string>, targets: await runner.describeTargets!(s!, config) };
  };
  const RO = 'sessionVariables=transaction_read_only=1&readOnlyPropagatesToServer=false';

  test('every database is read-only, and nothing migrates or relays, whatever the service says', async () => {
    const properties = { 'spring.datasource.url': 'jdbc:mysql://qa/mine', 'spring.flyway.enabled': 'true', 'transaction-outbox.relay': 'true', 'spring.jpa.hibernate.ddl-auto': 'update' };
    const { json, targets } = await env({ properties });
    expect(json).toMatchObject({
      'spring.datasource.url': `jdbc:mysql://prod-db:3306/shop?useSSL=false&${RO}`, 'spring.reader.datasource.hikari.jdbc-url': `jdbc:mysql://prod-db:3306/read?${RO}`,
      'spring.datasource.username': 'ro', 'spring.reader.datasource.hikari.password': 'pw', 'spring.kafka.bootstrap-servers': 'staging:9094',
      'spring.flyway.enabled': 'false', 'spring.liquibase.enabled': 'false', 'transaction-outbox.relay': 'false', 'spring.jpa.hibernate.ddl-auto': 'none',
    });
    expect(targets).toContainEqual({ label: 'Database', value: 'prod-db:3306/shop', source: 'global' });
  });
  test('refuses what it cannot make read-only', async () => {
    await expect(env({}, 'spring: { datasource: { url: "jdbc:postgresql://old/shop" } }')).rejects.toThrow(/not a plain MySQL address/);
    await expect(env({ env: { OTHER_URL: 'jdbc:mysql://x/y' } })).rejects.toThrow(/OTHER_URL holds a database address/);
    await expect(env({ properties: { 'my.jdbc': 'jdbc:mysql://x/y' } })).rejects.toThrow(/my.jdbc holds a database address/);
    const [s] = await detect(tree({ 'svc/gradlew': '', 'svc/settings.gradle.kts': 'include("migration")', 'svc/migration/build.gradle.kts': KTS, [`svc/${main('migration/')}`]: APP }));
    expect(runner.productionProblem!(s!)).toMatch(/exists to change data/);
  });
  test('session settings already in an address are kept', () => {
    expect(readOnlyUrl('jdbc:mysql://h/d')).toBe(`jdbc:mysql://h/d?${RO}`);
    expect(readOnlyUrl("jdbc:mysql://h/d?a=1&readOnlyPropagatesToServer=true&sessionVariables=sql_mode='X'")).toBe("jdbc:mysql://h/d?a=1&sessionVariables=sql_mode='X',transaction_read_only=1&readOnlyPropagatesToServer=false");
  });
});
