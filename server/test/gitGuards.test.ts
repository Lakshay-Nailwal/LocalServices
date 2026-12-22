import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const hooks = path.resolve(import.meta.dirname, '../../.githooks');
let dir: string, repo: string, bare: string;
const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'guards-'));
  repo = path.join(dir, 'repo');
  bare = path.join(dir, 'bare.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  if (existsSync(hooks)) cpSync(hooks, path.join(repo, '.githooks'), { recursive: true });
  git('config', 'core.hooksPath', '.githooks');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(path.join(repo, 'a.txt'), 'a');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('allows a normal commit', () => {
  git('add', 'a.txt');
  expect(git('commit', '-m', 'ok').status).toBe(0);
});

test('rejects every push', () => {
  git('add', 'a.txt');
  git('commit', '-m', 'ok');
  const push = git('push', bare, 'main');
  expect(push.status).not.toBe(0);
  expect(push.stderr).toContain('This repo is local only. Push blocked.');
  expect(execFileSync('git', ['-C', bare, 'for-each-ref'], { encoding: 'utf8' })).toBe('');
});

test.each([
  'config.json', 'server/config.json', 'config.json.corrupt-1', '.runtime/processes.json',
  'node_modules/x/index.js', 'client/dist/index.html',
])('rejects a commit containing %s', (file) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), 'x');
  git('add', '-f', file);
  expect(git('commit', '-m', 'bad').status).not.toBe(0);
});
