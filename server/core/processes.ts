import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import treeKill from 'tree-kill';
import type { CommandStep } from '../runners/types.ts';
import type { LogBuffer } from './logBuffer.ts';

const windows = process.platform === 'win32';

export interface Running {
  pid: number;
  /** The exit code, or null when a signal ended it. 127 when it could not be started. */
  exited: Promise<number | null>;
  /** Ends the process and everything it started. */
  stop(graceMs: number): Promise<void>;
}

/** On macOS and Linux every launch leads its own process group, so -pid reaches all of its descendants. */
function isAlive(pid: number): boolean {
  try { process.kill(windows ? pid : -pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
function signal(pid: number, name: 'SIGTERM' | 'SIGKILL'): Promise<void> {
  if (windows) return new Promise((resolve) => treeKill(pid, name, () => resolve()));
  try { process.kill(-pid, name); } catch { /* already gone */ }
  return Promise.resolve();
}
export function killNow(pid: number): void { void signal(pid, 'SIGKILL'); }

async function waitGone(pid: number, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; isAlive(pid);) {
    if (Date.now() >= end) return false;
    await sleep(25);
  }
  return true;
}
async function stopGroup(pid: number, graceMs: number): Promise<void> {
  if (!isAlive(pid)) return;
  await signal(pid, 'SIGTERM');
  if (await waitGone(pid, graceMs)) return;
  await signal(pid, 'SIGKILL');
  await waitGone(pid, 5000);
}

export function launch(step: CommandStep, env: NodeJS.ProcessEnv, log: LogBuffer): Running {
  const child = spawn(step.command, step.args, {
    cwd: step.cwd, env, shell: step.shell ?? false, detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d: Buffer) => log.write('stdout', d));
  child.stderr.on('data', (d: Buffer) => log.write('stderr', d));
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      if (child.pid === undefined) { log.system(`Could not start: ${error.message}`); resolve(127); }
    });
    child.once('exit', (code) => {
      // Give the last output a moment. A surviving grandchild may hold the pipe open, so do not wait for it.
      const finish = () => { clearTimeout(timer); log.flush(); resolve(code); };
      const timer = setTimeout(finish, 150);
      child.once('close', finish);
    });
  });
  return {
    pid: child.pid ?? -1,
    exited,
    async stop(graceMs) {
      if (child.pid === undefined) return;
      await stopGroup(child.pid, graceMs);
      await exited;
    },
  };
}

interface ProcessRecord { serviceId: string; pid: number; startedAt: string }

async function startTime(pid: number): Promise<string | null> {
  try {
    const { stdout } = windows
      ? await promisify(execFile)('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToString('o')`])
      : await promisify(execFile)('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' } });
    return stdout.trim() || null;
  } catch { return null; }
}

/** Remembers what is running, so processes left by a dashboard crash can be found again. */
export class SurvivorStore {
  #file: string;
  #records: Promise<ProcessRecord[]>;

  constructor(file: string) {
    this.#file = file;
    this.#records = readFile(file, 'utf8').then((text) => {
      const saved: unknown = JSON.parse(text);
      return Array.isArray(saved) ? saved.filter((r): r is ProcessRecord => Number.isInteger(r?.pid) && r.pid > 1 && typeof r.startedAt === 'string' && typeof r.serviceId === 'string') : [];
    }).catch(() => []);
  }

  async add(serviceId: string, pid: number): Promise<void> {
    const startedAt = await startTime(pid);
    if (startedAt) await this.#change((records) => [...records, { serviceId, pid, startedAt }]);
  }

  remove(pid: number): Promise<void> { return this.#change((records) => records.filter((r) => r.pid !== pid)); }

  async findSurvivors(): Promise<{ serviceId: string; pid: number }[]> {
    const checked = await Promise.all((await this.#records).map(async (r) => ((await startTime(r.pid)) === r.startedAt ? r : null)));
    const alive = checked.filter((r) => r !== null);
    await this.#change((records) => records.filter((r) => alive.includes(r)));
    return alive.map(({ serviceId, pid }) => ({ serviceId, pid }));
  }

  async stopSurvivor(pid: number): Promise<void> {
    if (!(await this.findSurvivors()).some((s) => s.pid === pid)) throw new Error(`Process ${pid} was not started by the dashboard, or is already gone.`);
    await stopGroup(pid, 10_000);
    await this.remove(pid);
  }

  #change(edit: (records: ProcessRecord[]) => ProcessRecord[]): Promise<void> {
    const before = this.#records;
    const next = before.then(async (records) => {
      const edited = edit(records);
      await mkdir(path.dirname(this.#file), { recursive: true });
      await writeFile(`${this.#file}.tmp`, JSON.stringify(edited), { mode: 0o600 });
      await rename(`${this.#file}.tmp`, this.#file);
      return edited;
    });
    this.#records = next.catch(() => before);
    return next.then(() => {});
  }
}
