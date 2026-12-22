/** Types shared by the server and the client. The client imports them type-only. */
export type ServiceStatus = 'Stopped' | 'Starting' | 'Healthy' | 'Crashed';
export type Phase = 'building' | 'booting';
export type LogLevel = 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export interface PropertyHint { key: string; group: 'datasource' | 'messaging' | 'cache'; secret: boolean }
export interface SettingField { key: string; label: string; options?: string[] }
export interface Target { label: string; value: string; source: 'service' | 'local' | 'global' | 'own file' }

/** Where services find their database, Kafka and Redis when those are not local. */
export type Environment = 'qa2' | 'staging' | 'prod';

export type Area = 'backend' | 'ui' | 'app';

/** What the dashboard can run in Docker. */
export type LocalName = 'kafka' | 'redis';
export interface ContainerView { status: 'stopped' | 'starting' | 'running'; address: string; error?: string }
export interface ContainersView { docker: 'ready' | 'off' | 'missing'; kafka: ContainerView; redis: ContainerView }

export interface DetectedService {
  /** "inward-service", or "bookkeeper:api" when one repo holds several apps. */
  id: string;
  runnerType: string;
  runnerLabel: string;
  /** The screen it is shown on. Backend when left out. */
  area?: Area;
  repoDir: string;
  moduleDir: string;
  /** Host names that calls to this service use. */
  hostAliases: string[];
  /** Paths that reach this service through the shared gateway, such as "/api/inward". */
  gatewayPaths?: string[];
  /** Used when it is still free the first time the service is found. */
  preferredPort?: number;
  /** It has no environment of its own, because it follows the services it calls. */
  followsServices?: boolean;
  defaultSettings: Record<string, string>;
  settingFields: SettingField[];
  propertyHints: PropertyHint[];
  warning?: string;
}

export interface ServiceConfig {
  port: number;
  /** QA2 when left out. */
  environment?: Environment;
  selected: boolean;
  settings: Record<string, string>;
  env: Record<string, string>;
  properties: Record<string, string>;
  commandOverride?: string;
}

/** Where a host leads when no service here answers for it. The second URL is for Staging; without it, the first is used. */
export interface HostRoute { serviceId?: string; url?: string; stagingUrl?: string }

export interface DashboardConfig {
  version: 1;
  rootDir: string | null;
  /** Variables for every service, whatever the environment. */
  globalEnv: Record<string, string>;
  /** Addresses and logins of each environment, by variable name. */
  environments: Record<Environment, Record<string, string>>;
  /** True sends every service to the local container instead of the shared address. */
  local: Record<LocalName, boolean>;
  hostRoutes: Record<string, HostRoute>;
  /** Variable name to service id. */
  envMappings: Record<string, string>;
  services: Record<string, ServiceConfig>;
}

export interface ServiceView {
  service: DetectedService;
  config: ServiceConfig;
  status: ServiceStatus;
  phase?: Phase;
  detail?: string;
  slowStart: boolean;
  restartNeeded: boolean;
  /** The environment it was started with. */
  runsOn?: Environment;
  exitCode?: number | null;
  branch: string | null;
  /** What git is doing in the repo now. */
  git?: string;
  memoryMb: number | null;
  targets: Target[];
}

export interface StartResult { id: string; ok: boolean; error?: string; code?: string }

export type ClientMessage =
  | { type: 'subscribe'; serviceId: string; afterSeq: number }
  | { type: 'unsubscribe'; serviceId: string };
export type ServerMessage =
  | { type: 'state'; state: DashboardState }
  | { type: 'logs'; serviceId: string; entries: LogEntry[] }
  | { type: 'cleared'; serviceId: string };

export interface LogEntry {
  seq: number;
  stream: 'stdout' | 'stderr' | 'system';
  level: LogLevel | null;
  line: string;
}

export interface Jdk { version: string; home: string }

export interface DashboardState {
  /** Changes when the server restarts, so clients know to reset their logs. */
  serverId: string;
  config: DashboardConfig;
  services: ServiceView[];
  scanErrors: { dir: string; message: string }[];
  survivors: { serviceId: string; pid: number }[];
  containers: ContainersView;
  freeMemoryMb: number;
  lowMemory: boolean;
  notices: string[];
}
