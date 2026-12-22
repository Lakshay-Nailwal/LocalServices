import type { Environment, ServiceConfig } from '../../server/types.ts';

export const ENVIRONMENTS: { id: Environment; label: string }[] = [{ id: 'qa2', label: 'QA2' }, { id: 'staging', label: 'Staging' }, { id: 'prod', label: 'Prod' }];
export const labelOf = (id: Environment) => ENVIRONMENTS.find((e) => e.id === id)!.label;
export const environmentOf = (config: ServiceConfig): Environment => config.environment ?? 'qa2';
