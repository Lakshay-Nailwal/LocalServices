import { execFile } from 'node:child_process';
import { freemem } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const LOW_MEMORY_MB = 1536;

export function parseGroupMemory(text: string, pids: number[]): Map<number, number> {
  const kilobytes = new Map<number, number>();
  for (const line of text.split('\n')) {
    const [group, size] = line.trim().split(/\s+/).map(Number);
    if (group && size && pids.includes(group)) kilobytes.set(group, (kilobytes.get(group) ?? 0) + size);
  }
  return new Map([...kilobytes].map(([pid, kb]) => [pid, Math.round(kb / 1024)]));
}

/** Memory of each process and its descendants. Not available on Windows. */
export async function groupMemoryMb(pids: number[]): Promise<Map<number, number>> {
  if (!pids.length || process.platform === 'win32') return new Map();
  try {
    return parseGroupMemory((await run('ps', ['-A', '-o', 'pgid=,rss='], { maxBuffer: 16 * 1024 * 1024 })).stdout, pids);
  } catch { return new Map(); }
}

export function parseVmStat(text: string): number {
  const pageSize = Number(/page size of (\d+)/.exec(text)?.[1] ?? 4096);
  const pages = ['free', 'inactive', 'speculative', 'purgeable'].map((n) => Number(new RegExp(`Pages ${n}:\\s+(\\d+)`).exec(text)?.[1] ?? 0));
  return Math.round((pages.reduce((a, b) => a + b, 0) * pageSize) / 1024 / 1024);
}

export async function availableMemoryMb(): Promise<number> {
  // On macOS the plain figure leaves out memory the system gives back on demand.
  if (process.platform === 'darwin') {
    try { return parseVmStat((await run('vm_stat')).stdout); } catch { /* use the plain figure */ }
  }
  return Math.round(freemem() / 1024 / 1024);
}

export async function gitBranch(dir: string): Promise<string | null> {
  const git = (...args: string[]) => run('git', ['-C', dir, ...args], { timeout: 5000 }).then((r) => r.stdout.trim(), () => '');
  return (await git('branch', '--show-current')) || (await git('rev-parse', '--short', 'HEAD')) || null;
}
