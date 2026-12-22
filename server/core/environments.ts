import type { DashboardConfig, Environment } from '../types.ts';

export const ENVIRONMENTS = ['qa2', 'staging', 'prod'] as const satisfies readonly Environment[];
export const ENVIRONMENT_LABEL: Record<Environment, string> = { qa2: 'QA2', staging: 'Staging', prod: 'Prod' };
export const DB_KEYS = ['SPRING_DATASOURCE_URL', 'SPRING_DATASOURCE_USERNAME', 'SPRING_DATASOURCE_PASSWORD'];
export const KAFKA_KEY = 'SPRING_KAFKA_BOOTSTRAP_SERVERS';
export const REDIS_KEY = 'SPRING_REDIS_HOST';
/** What differs per environment. Prod holds only its database. */
export const keysOf = (environment: Environment) => (environment === 'prod' ? DB_KEYS : [...DB_KEYS, KAFKA_KEY, REDIS_KEY]);
export const PROD_CONFIRMATION = 'PROD';

export const environmentOf = (config: DashboardConfig, id: string): Environment => config.services[id]?.environment ?? 'qa2';

/** Addresses and logins of an environment. Prod borrows Kafka and Redis from Staging. */
export function environmentValues(config: DashboardConfig, environment: Environment): Record<string, string> {
  if (environment !== 'prod') return config.environments[environment];
  const { [KAFKA_KEY]: kafka, [REDIS_KEY]: redis } = config.environments.staging;
  return { ...(kafka ? { [KAFKA_KEY]: kafka } : {}), ...(redis ? { [REDIS_KEY]: redis } : {}), ...config.environments.prod };
}
