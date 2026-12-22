import { useState } from 'react';
import type { ContainerView, DashboardState, LocalName } from '../../../server/types.ts';
import { api, messageOf } from '../api.ts';

const KINDS: { name: LocalName; label: string; key: string }[] = [
  { name: 'kafka', label: 'Kafka', key: 'SPRING_KAFKA_BOOTSTRAP_SERVERS' }, { name: 'redis', label: 'Redis', key: 'SPRING_REDIS_HOST' },
];
const STATUS: Record<ContainerView['status'], { text: string; tone: string }> = {
  stopped: { text: 'Stopped', tone: 'bg-quiet' }, starting: { text: 'Starting. The first time, Docker downloads it.', tone: 'bg-wait animate-pulse motion-reduce:animate-none' }, running: { text: 'Running', tone: 'bg-go' },
};
const DOCKER = { ready: null, off: 'Docker is not running. Open Docker Desktop to use the local ones.', missing: 'Docker is not installed. Install Docker Desktop to use the local ones.' };

type Kind = (typeof KINDS)[number];
function useConnection(state: DashboardState, kind: Kind) {
  const [error, setError] = useState<string | null>(null);
  const local = state.config.local[kind.name];
  const box = state.containers[kind.name];
  const run = (job: () => Promise<unknown>) => { setError(null); job().catch((e) => setError(messageOf(e))); };
  const choose = (next: boolean) => run(async () => {
    await api.patchConfig({ local: { [kind.name]: next } });
    if (next && box.status === 'stopped') await api.startContainer(kind.name);
  });
  return {
    local, box, error: error ?? box.error,
    toggle: (
      <div className="flex shrink-0 overflow-hidden rounded-lg border border-line">
        <button type="button" className="choice" aria-pressed={!local} onClick={() => choose(false)}>Shared</button>
        <button type="button" className="choice" aria-pressed={local} onClick={() => choose(true)}>Local</button>
      </div>),
    power: box.status === 'stopped'
      ? <button type="button" className="btn-small" aria-label={`Start local ${kind.label}`} onClick={() => run(() => api.startContainer(kind.name))}>Start</button>
      : <button type="button" className="btn-small" aria-label={`Stop local ${kind.label}`} disabled={box.status === 'starting'} onClick={() => run(() => api.stopContainer(kind.name))}>Stop</button>,
  };
}

/** The same switches in brief, for the main page. */
export function ConnectionBar({ state }: { state: DashboardState }) {
  return (
    <section aria-label="Local Kafka and Redis" className="space-y-1.5 rounded-xl border border-line bg-panel px-3 py-2.5 text-xs text-quiet">
      <h2>Kafka and Redis: shared, or local in Docker</h2>
      {KINDS.map((kind) => <BarRow key={kind.name} state={state} kind={kind} />)}
      {DOCKER[state.containers.docker] && <p className="text-wait">{DOCKER[state.containers.docker]}</p>}
    </section>
  );
}
function BarRow({ state, kind }: { state: DashboardState; kind: Kind }) {
  const { box, error, toggle, power } = useConnection(state, kind);
  return (
    <div role="group" aria-label={`${kind.label} switch`}>
      <div className="grid grid-cols-[2.5rem_auto_1fr_auto_3.5rem] items-center gap-2">
        <span className="font-semibold text-text">{kind.label}</span>{toggle}
        <span className={`size-2 justify-self-end rounded-full ${STATUS[box.status].tone}`} /><span className="w-24">Docker: {box.status}</span>{power}
      </div>
      {error && <p role="alert" className="mt-1 text-stop">{error}</p>}
    </div>
  );
}

function Connection({ state, kind }: { state: DashboardState; kind: Kind }) {
  const { local, box, error, toggle, power } = useConnection(state, kind);
  const shared = state.config.globalEnv[kind.key];
  return (
    <div role="group" aria-label={kind.label} className="space-y-2 rounded-xl border border-line bg-panel p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">{kind.label}</h3>
        {toggle}
      </div>
      <p className="text-xs text-quiet">Services connect to <span className="font-mono break-all text-text">{local ? box.address : shared || 'the address in their own config'}</span></p>
      <div className="flex items-center gap-2 text-xs text-quiet">
        <span className={`size-2 rounded-full ${STATUS[box.status].tone}`} /><span className="flex-1">Local {kind.label}: {STATUS[box.status].text}</span>
        {power}
      </div>
      {error && <p role="alert" className="text-xs text-stop">{error}</p>}
    </div>
  );
}

export function Connections({ state }: { state: DashboardState }) {
  return (
    <section aria-label="Connections" className="space-y-3">
      <h2 className="text-base font-semibold">Kafka and Redis</h2>
      <p className="max-w-prose text-quiet">Shared uses the addresses below. Local uses Docker on this machine and starts by itself when a service needs it. Restart running services after a change.</p>
      {DOCKER[state.containers.docker] && <p className="text-xs text-wait">{DOCKER[state.containers.docker]}</p>}
      <div className="grid gap-3 sm:grid-cols-2">{KINDS.map((kind) => <Connection key={kind.name} state={state} kind={kind} />)}</div>
    </section>
  );
}
