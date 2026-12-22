import type { DashboardConfig, DashboardState, LocalName, ServiceConfig, StartResult } from '../../server/types.ts';

export class ApiError extends Error {
  code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

let onState: (state: DashboardState) => void = () => {};
/** Lets replies that carry the new state show at once, before the live update arrives. */
export const listenForState = (listener: typeof onState) => { onState = listener; };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch {
    throw new ApiError('The dashboard server is not answering.', 'OFFLINE');
  }
  const reply = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) throw new ApiError(reply?.error ?? `The server answered ${response.status}.`, reply?.code ?? 'ERROR');
  if (reply?.serverId) onState(reply);
  return reply;
}
const service = (id: string) => `services/${encodeURIComponent(id)}`;

export const api = {
  setRoot: (rootDir: string) => request<DashboardState>('PUT', 'root', { rootDir }),
  rescan: () => request<DashboardState>('POST', 'rescan'),
  patchConfig: (change: Partial<Pick<DashboardConfig, 'globalEnv' | 'hostRoutes' | 'envMappings'>> & { environments?: Partial<DashboardConfig['environments']>; local?: Partial<Record<LocalName, boolean>> }) => request<DashboardState>('PATCH', 'config', change),
  patchService: (id: string, change: Partial<ServiceConfig>) => request<DashboardState>('PATCH', service(id), change),
  /** `confirm` is what the user typed to allow the prod database. */
  start: (ids: string[], skipBuild: boolean, confirm?: string) => request<{ results: StartResult[] }>('POST', 'start', { ids, skipBuild, confirm }),
  restart: (id: string, skipBuild: boolean, confirm?: string) => request<void>('POST', `${service(id)}/restart`, { skipBuild, confirm }),
  stop: (ids: string[]) => request<void>('POST', 'stop', { ids }),
  stopAll: () => request<void>('POST', 'stop-all'),
  pull: (id: string) => request<{ message: string }>('POST', `${service(id)}/pull`),
  switchBranch: (id: string, branch: string) => request<{ message: string }>('POST', `${service(id)}/switch`, { branch }),
  clearLogs: (id: string) => request<void>('DELETE', `${service(id)}/logs`),
  startContainer: (name: LocalName) => request<void>('POST', `containers/${name}/start`),
  stopContainer: (name: LocalName) => request<void>('POST', `containers/${name}/stop`),
  stopSurvivor: (pid: number) => request<void>('POST', `survivors/${pid}/stop`),
};

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
