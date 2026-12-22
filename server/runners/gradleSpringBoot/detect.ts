import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** Host names that differ from the repo name. */
export const IRREGULAR_HOSTS: Record<string, string[]> = { 'mercury-inventory-service': ['inventory-service'] };

export const exists = (file: string) => access(file).then(() => true, () => false);
const readFirst = async (dir: string, names: string[]) => {
  for (const name of names) {
    const text = await readFile(path.join(dir, name), 'utf8').catch(() => null);
    if (text !== null) return text;
  }
  return null;
};
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const readBuildFile = async (dir: string) => withoutComments((await readFirst(dir, ['build.gradle.kts', 'build.gradle'])) ?? '');
const hasBootPlugin = (text: string) => /["']org\.springframework\.boot["']/.test(text);

async function hasMainClass(dir: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await hasMainClass(file)) return true;
    } else if (/\.(kt|java)$/.test(entry.name) && /^\s*@(org\.springframework\.boot\.autoconfigure\.)?SpringBootApplication\b/m.test(await readFile(file, 'utf8'))) return true;
  }
  return false;
}

function includedModules(settings: string): string[] {
  const calls = withoutComments(settings).matchAll(/\binclude\b\s*\(?((?:\s*["'][^"']+["']\s*,?)+)/g);
  return [...calls].flatMap((c) => [...c[1]!.matchAll(/["']:?([^"']+)["']/g)].map((m) => m[1]!));
}

/** Module paths of the runnable apps in a repo, such as "api". The root project is "". */
export async function findApps(repoDir: string): Promise<string[]> {
  if (!(await exists(path.join(repoDir, 'gradlew'))) && !(await exists(path.join(repoDir, 'gradlew.bat')))) return [];
  const settings = await readFirst(repoDir, ['settings.gradle.kts', 'settings.gradle']);
  const rootBuild = await readBuildFile(repoDir);
  const apps: string[] = [];
  for (const module of ['', ...new Set(includedModules(settings ?? ''))].sort()) {
    const dir = path.join(repoDir, ...module.split(':'));
    if (!hasBootPlugin(rootBuild) && !hasBootPlugin(await readBuildFile(dir))) continue;
    if (await hasMainClass(path.join(dir, 'src/main'))) apps.push(module);
  }
  return apps;
}

export async function dockerTimeZone(repoDir: string): Promise<string | null> {
  const text = await readFile(path.join(repoDir, 'Dockerfile'), 'utf8').catch(() => '');
  return /^(?!\s*#).*-Duser\.timezone=([A-Za-z0-9_+/-]+)/m.exec(text)?.[1] ?? null;
}

/** The paths the shared gateway sends to this repo, from its deployment settings. */
export async function gatewayPaths(dir: string): Promise<string[]> {
  for (const environment of ['qa2', 'staging']) {
    const text = await readFile(path.join(dir, 'k8s', environment, 'vars.yml'), 'utf8').catch(() => '');
    const routes = [...text.matchAll(/^route:\s*["']?(\/[\w./-]*\w)\/?["']?\s*$/gm)].map((m) => m[1]!);
    if (routes.length) return [...new Set(routes)];
  }
  return [];
}
