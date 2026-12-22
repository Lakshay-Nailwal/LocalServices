import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { setup, type Spec } from './fixtures/setup.ts';
import { tree, until } from './helpers.ts';

// Each test starts dozens of git processes, which are slow while every other test file runs too.
vi.setConfig({ testTimeout: 45_000 });

/** Service "a" cloned from an origin, and a colleague's clone that pushes to it. */
async function repo(spec: Spec = { '': {} }) {
  const t = await setup({ a: spec });
  const other = tree({}), mine = path.join(t.root, 'a'), theirs = path.join(other, 'clone'), origin = path.join(other, 'origin.git');
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (dir: string, file: string, text: string) => { writeFileSync(path.join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '-qm', `${file} ${text}`); };
  git(other, 'init', '-q', '--bare', '-b', 'main', origin);
  git(mine, 'init', '-q', '-b', 'main'); git(mine, 'add', '.'); commit(mine, 'code', '1');
  git(mine, 'remote', 'add', 'origin', origin); git(mine, 'push', '-q', 'origin', 'main');
  git(other, 'clone', '-q', origin, theirs);
  await t.o.refresh();
  const push = (branch: string, file: string, text: string) => {
    git(theirs, 'switch', '-q', ...(git(theirs, 'branch', '--list', branch) ? [branch] : ['-c', branch]));
    commit(theirs, file, text); git(theirs, 'push', '-q', 'origin', branch);
  };
  return { ...t, mine, git, commit, push, read: (file: string) => readFileSync(path.join(mine, file), 'utf8') };
}

test('pull brings in new commits, and says when there are none', async () => {
  const t = await repo();
  expect(await t.o.pull('a')).toBe('main is already up to date.');
  t.push('main', 'code', '2'); t.push('main', 'code', '3');
  expect(await t.o.pull('a')).toBe('Pulled 2 new commits into main.');
  expect(t.read('code')).toBe('3');
  expect(t.text('a')).toContain('Pulled 2 new commits');
});
test('pull never touches local work that is in the way', async () => {
  const t = await repo();
  t.push('main', 'code', '2');
  writeFileSync(path.join(t.mine, 'code'), 'not committed');
  await expect(t.o.pull('a')).rejects.toThrow(/local changes[^]*code/);
  expect(t.read('code')).toBe('not committed');
  expect(t.git(t.mine, 'stash', 'list')).toBe('');
  t.commit(t.mine, 'code', 'mine');
  const before = t.git(t.mine, 'rev-parse', 'HEAD');
  await expect(t.o.pull('a')).rejects.toThrow(/both have new commits/);
  expect(t.git(t.mine, 'rev-parse', 'HEAD')).toBe(before);
  expect(t.view('a').git).toBeUndefined();
});
test('switch checks out a branch from origin or from here, and keeps other changes', async () => {
  const t = await repo();
  t.push('SCS-1/new', 'extra', 'x');
  writeFileSync(path.join(t.mine, 'notes'), 'mine');
  expect(await t.o.switchBranch('a', ' origin/SCS-1/new ')).toBe('Switched to SCS-1/new.');
  expect(t.view('a').branch).toBe('SCS-1/new');
  expect(t.git(t.mine, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/SCS-1/new');
  expect([t.read('extra'), t.read('notes')]).toEqual(['x', 'mine']);
  expect(await t.o.switchBranch('a', 'main')).toMatch(/^Switched to main\./);
  expect(existsSync(path.join(t.mine, 'extra'))).toBe(false);
  expect(await t.o.switchBranch('a', 'main')).toBe('Already on main.');
});
test('switch refuses what it cannot do, and changes nothing', async () => {
  const t = await repo();
  await expect(t.o.switchBranch('a', 'nope')).rejects.toThrow('There is no branch called "nope" here or on origin.');
  for (const bad of ['--orphan', 'a b', 'a..b', '@{-1}']) await expect(t.o.switchBranch('a', bad)).rejects.toThrow('not a valid branch name');
  await expect(t.o.switchBranch('a', '  ')).rejects.toThrow('Enter a branch name.');
  t.push('other', 'code', '9');
  writeFileSync(path.join(t.mine, 'code'), 'not committed');
  await expect(t.o.switchBranch('a', 'other')).rejects.toThrow(/local changes[^]*code/);
  expect([t.view('a').branch, t.read('code')]).toEqual(['main', 'not committed']);
});
test('a running service asks for a restart, but only when the code moved', async () => {
  const t = await repo();
  await t.o.start('a'); await t.reach('a', 'Healthy');
  await t.o.pull('a');
  expect(t.view('a').restartNeeded).toBe(false);
  t.push('main', 'code', '2');
  await t.o.pull('a');
  expect(t.view('a')).toMatchObject({ status: 'Healthy', restartNeeded: true });
  await t.o.restart('a'); await t.reach('a', 'Healthy');
  expect(t.view('a').restartNeeded).toBe(false);
});
test('git and builds of one repo keep out of each other\'s way', async () => {
  const t = await repo({ x: { build: '20000' }, y: {} });
  await t.o.start('a:x');
  await until('build', () => existsSync(path.join(t.root, 'builds.log')));
  await expect(t.o.pull('a:y')).rejects.toThrow(/being built/);
  await t.o.stop('a:x');
  const pulling = t.o.pull('a:x');
  expect(t.view('a:y').git).toBe('Pulling from origin');
  await expect(t.o.switchBranch('a:y', 'main')).rejects.toThrow(/still busy/);
  await t.o.start('a:y');
  await pulling;
  await t.reach('a:y', 'Healthy');
  expect(t.view('a:y').restartNeeded).toBe(false);
});
test('a folder inside someone else\'s repo is left alone', async () => {
  const t = await setup({ a: { '': {} } });
  execFileSync('git', ['init', '-q', t.root]);
  await expect(t.o.pull('a')).rejects.toThrow(/not a git repo of its own/);
});
