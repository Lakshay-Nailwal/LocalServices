import type { DetectedService, Environment, LocalName, Target } from '../types.ts';

export interface CommandStep { command: string; args: string[]; cwd: string; shell?: boolean }

export interface CommandPlan {
  /** Run in order; each must exit 0. */
  prepare: CommandStep[];
  /** Called after prepare, because the run step may depend on what it produced. */
  resolveRun(): Promise<CommandStep>;
}

export interface RuntimeConfig {
  port: number;
  proxyPort: number;
  /** Runner defaults merged with the saved settings. */
  settings: Record<string, string>;
  environment?: Environment;
  /** The prod database is in use. The runner must make sure nothing can be written to it. */
  production?: boolean;
  /** Shared values, before mappings and per-service values. */
  globalEnv: Record<string, string>;
  /** Addresses of the local containers in use. They replace the shared values. */
  local?: Partial<Record<LocalName, string>>;
  /** Mappings, then per-service values. */
  env: Record<string, string>;
  properties: Record<string, string>;
}

export interface RunnerEnv {
  prepare: Record<string, string>;
  run: Record<string, string>;
  warnings: string[];
}

export interface ServiceRunner {
  type: string;
  /** Every service found in one directory. A repo may hold several, or none. */
  detect(dir: string): Promise<DetectedService[]>;
  buildCommand(service: DetectedService, rc: RuntimeConfig): Promise<CommandPlan>;
  /**
   * For a UI: calls to paths under the prefix go to the service here that owns the path, or else to the
   * shared gateway of the environment chosen for that service.
   * They must be sent to the proxy port.
   */
  gateway?(service: DetectedService, rc: RuntimeConfig): Promise<{ prefix: string; shared: Record<'qa2' | 'staging', string> }>;
  getEnv(service: DetectedService, rc: RuntimeConfig): Promise<RunnerEnv>;
  /** Why a service may not run on the prod database, or null. Runners without this never run on prod. */
  productionProblem?(service: DetectedService): string | null;
  /** Without a path, only the TCP check is used. */
  healthPath?(service: DetectedService): string | null;
  describeTargets?(service: DetectedService, rc: RuntimeConfig): Promise<Target[]>;
}
