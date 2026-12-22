import { spawn } from 'node:child_process';

/** Why a git action was refused or failed, in words for the user. */
export class GitError extends Error {}
export interface GitResult { message: string; moved: boolean }

const FETCH_MS = 120_000;

function git(dir: string, args: string[], timeoutMs = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k))), LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'never' };
    // Its own session has no terminal, so ssh fails instead of waiting for a password nobody is asked for.
    const child = spawn('git', args, { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', late = false;
    const timer = timeoutMs ? setTimeout(() => { late = true; try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already gone */ } }, timeoutMs) : undefined;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (error) => { clearTimeout(timer); reject(new GitError(`Git could not be run: ${error.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (late) reject(new GitError('Origin did not answer in time. Check your network or VPN.'));
      else if (code === 0) resolve(out.trim());
      else reject(new GitError(tidy(err || out) || `git ${args[0]} failed (exit code ${code ?? 'none'}).`));
    });
  });
}

/** Git's own words, without the noise or any login held in an address. */
const tidy = (text: string) => text.split('\n').map((l) => l.replace(/^(error|fatal): /, '').replace(/:\/\/[^/\s@]+@/g, '://').trim())
  .filter((l) => l && !/^(Aborting|Updating [0-9a-f]+\.\.|hint:)/.test(l)).join('\n');

async function requireRepo(dir: string): Promise<void> {
  // A prefix means the repo is a folder further up, which is not this service's own.
  const prefix = await git(dir, ['rev-parse', '--show-prefix']).catch(() => null);
  if (prefix !== '') throw new GitError('This folder is not a git repo of its own.');
}

const fetchBranch = (dir: string, branch: string) => git(dir, ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], FETCH_MS).catch((error: Error) => {
  throw /couldn't find remote ref/i.test(error.message) ? new GitError(`Origin has no branch called "${branch}".`) : error;
});
const head = (dir: string) => git(dir, ['rev-parse', 'HEAD']);

/** Brings in new commits of the current branch. Only moves forward: never merges, stashes or drops local work. */
export async function pull(dir: string): Promise<GitResult> {
  await requireRepo(dir);
  const branch = await git(dir, ['branch', '--show-current']);
  if (!branch) throw new GitError('No branch is checked out. Switch to one first.');
  await fetchBranch(dir, branch);
  const before = await head(dir);
  await git(dir, ['merge', '--ff-only', '--no-autostash', `refs/remotes/origin/${branch}`]).catch((error: Error) => {
    throw /fast-forward/i.test(error.message) ? new GitError(`Your ${branch} and the one on origin both have new commits. Merge or rebase it yourself; nothing was changed.`) : error;
  });
  const after = await head(dir);
  if (before === after) return { message: `${branch} is already up to date.`, moved: false };
  const count = Number(await git(dir, ['rev-list', '--count', `${before}..${after}`]));
  return { message: `Pulled ${count} new ${count === 1 ? 'commit' : 'commits'} into ${branch}.`, moved: true };
}

/** Checks out a branch that exists here or on origin. Git refuses when that would overwrite local changes. */
export async function switchBranch(dir: string, wanted: string): Promise<GitResult> {
  await requireRepo(dir);
  const branch = wanted.trim().replace(/^origin\//, '');
  if (!branch) throw new GitError('Enter a branch name.');
  if (branch.startsWith('-') || !(await git(dir, ['check-ref-format', `refs/heads/${branch}`]).then(() => true, () => false))) throw new GitError(`"${branch}" is not a valid branch name.`);
  if (branch === (await git(dir, ['branch', '--show-current']))) return { message: `Already on ${branch}.`, moved: false };
  const before = await head(dir);
  const local = (await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads'])).split('\n').includes(`refs/heads/${branch}`);
  if (local) await git(dir, ['switch', '--no-guess', branch]);
  else {
    await fetchBranch(dir, branch).catch((error: Error) => {
      throw error.message.startsWith('Origin has no branch') ? new GitError(`There is no branch called "${branch}" here or on origin.`) : error;
    });
    await git(dir, ['switch', '--track', '-c', branch, `origin/${branch}`]);
  }
  return { message: `Switched to ${branch}.${local ? ' Use Git pull to get its latest commits.' : ''}`, moved: before !== (await head(dir)) };
}
