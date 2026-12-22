import type { Area, DetectedService, Environment, ServiceConfig } from '../../server/types.ts';

export const ENVIRONMENTS: { id: Environment; label: string }[] = [{ id: 'qa2', label: 'QA2' }, { id: 'staging', label: 'Staging' }, { id: 'prod', label: 'Prod' }];
export const labelOf = (id: Environment) => ENVIRONMENTS.find((e) => e.id === id)!.label;
export const environmentOf = (config: ServiceConfig): Environment => config.environment ?? 'qa2';

export const AREAS: { id: Area; label: string; empty: string }[] = [
  { id: 'backend', label: 'Backend', empty: 'No services were found in this folder.' },
  { id: 'ui', label: 'UI', empty: 'No UI projects were found in this folder.' },
  { id: 'app', label: 'App', empty: 'Apps are not supported yet. They will be shown here.' },
];
export const areaOf = (service: DetectedService | undefined): Area => service?.area ?? 'backend';
