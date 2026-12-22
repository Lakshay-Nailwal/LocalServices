import type { DashboardState, ServiceConfig, ServiceView } from '../../server/types.ts';

export function view(id: string, over: Partial<ServiceView> = {}, config: Partial<ServiceConfig> = {}): ServiceView {
  return {
    service: { id, runnerType: 'fake', runnerLabel: 'Gradle', repoDir: `/r/${id}`, moduleDir: `/r/${id}`, hostAliases: [id], defaultSettings: {}, settingFields: [], propertyHints: [] },
    config: { port: 8081, selected: false, settings: {}, env: {}, properties: {}, ...config },
    status: 'Stopped', slowStart: false, restartNeeded: false, branch: 'master', memoryMb: null, targets: [], ...over,
  };
}
export function state(services: ServiceView[], over: Partial<DashboardState> = {}): DashboardState {
  return {
    serverId: 's1', services, scanErrors: [], survivors: [], freeMemoryMb: 5000, lowMemory: false, notices: [],
    config: { version: 1, rootDir: '/r', globalEnv: {}, hostRoutes: {}, envMappings: {}, services: Object.fromEntries(services.map((s) => [s.service.id, s.config])) }, ...over,
  };
}
