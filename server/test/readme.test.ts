import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { startDashboard } from '../main.ts';
import type { ServiceRunner } from '../runners/types.ts';
import { freePort, tree, until } from './helpers.ts';

test('the runner in the docs works as written', async () => {
  const readme = readFileSync(path.join(import.meta.dirname, '../../docs/adding-a-runner.md'), 'utf8');
  const code = /```ts runner-example\n([\s\S]*?)```/.exec(readme)![1]!;
  const file = path.join(tree({}), 'nodeRunner.ts');
  writeFileSync(file, code);
  const { nodeRunner } = (await import(/* @vite-ignore */ file)) as { nodeRunner: ServiceRunner };
  const root = tree({ 'web/package.json': '{"scripts":{"start":"node s.js"}}', 'web/s.js': 'require("http").createServer((q,r)=>r.end("hi")).listen(process.env.PORT)', 'other/x': '' });
  const d = await startDashboard({ home: tree({}), port: await freePort(), runners: [nodeRunner], timings: { pollMs: 50 } });
  onTestFinished(() => d.close());
  await d.config.update((c) => { c.rootDir = root; });
  await d.orchestrator.rescan();
  const port = await freePort();
  await d.config.update((c) => { c.services.web!.port = port; });
  await d.orchestrator.start('web');
  await until('healthy', () => d.orchestrator.views()[0]!.status === 'Healthy');
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('hi');
});
