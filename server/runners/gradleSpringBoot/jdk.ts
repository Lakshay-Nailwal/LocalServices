import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Jdk } from '../../types.ts';

export function parseJavaHomeList(text: string): Jdk[] {
  return [...text.matchAll(/^\s+(\d[\w.+-]*)(?: \([^)]*\))? .*?" (\/.+)$/gm)].map((m) => ({ version: m[1]!, home: m[2]! }));
}

async function readRelease(home: string): Promise<Jdk | null> {
  try {
    const version = /^JAVA_VERSION="([^"]+)"/m.exec(await readFile(path.join(home, 'release'), 'utf8'))?.[1];
    return version ? { version, home } : null;
  } catch { return null; }
}

export async function listJdks(): Promise<Jdk[]> {
  if (process.platform === 'darwin') {
    try {
      // The list is printed on stderr.
      return parseJavaHomeList((await promisify(execFile)('/usr/libexec/java_home', ['-V'])).stderr);
    } catch { /* no JDK registered; fall through */ }
  }
  const parents = ['/usr/lib/jvm', path.join(homedir(), '.sdkman/candidates/java'), 'C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium'];
  const homes = process.env.JAVA_HOME ? [process.env.JAVA_HOME] : [];
  for (const parent of parents) for (const name of await readdir(parent).catch(() => [])) homes.push(path.join(parent, name));
  return (await Promise.all([...new Set(homes)].map(readRelease))).filter((j) => j !== null);
}

const parts = (version: string) => version.replace(/^1\./, '').split(/[._+-]/).map((n) => Number(n) || 0);
function newestFirst(a: Jdk, b: Jdk): number {
  const [x, y] = [parts(a.version), parts(b.version)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
}

/** Newest 11, because the services target 8 or 11 and older Gradle versions cannot run on 17. */
export function defaultJdk(jdks: Jdk[]): string {
  const sorted = [...jdks].sort(newestFirst);
  return (sorted.find((j) => parts(j.version)[0] === 11) ?? sorted[0])?.home ?? '';
}
