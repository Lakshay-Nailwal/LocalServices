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

function Connection({ state, kind }: { state: DashboardState; kind: (typeof KINDS)[number] }) {
  const [error, setError] = useState<string | null>(null);
  const local = state.config.local[kind.name];
  const box = state.containers[kind.name];
  const shared = state.config.globalEnv[kind.key];
  const run = (job: () => Promise<unknown>) => { setError(null); job().catch((e) => setError(messageOf(e))); };
  const choose = (next: boolean) => run(async () => {
    await api.patchConfig({ local: { [kind.name]: next } });
    if (next && box.status === 'stopped') await api.startContainer(kind.name);
  });
  return (
    <div role="group" aria-label={kind.label} className="space-y-2 rounded-xl border border-line bg-panel p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">{kind.label}</h3>
        <div className="flex overflow-hidden rounded-lg border border-line">
          <button type="button" className="choice" aria-pressed={!local} onClick={() => choose(false)}>Shared</button>
          <button type="button" className="choice" aria-pressed={local} onClick={() => choose(true)}>Local</button>
        </div>
      </div>
      <p className="text-xs text-quiet">Services connect to <span className="font-mono break-all text-text">{local ? box.address : shared || 'the address in their own config'}</span></p>
      <div className="flex items-center gap-2 text-xs text-quiet">
        <span className={`size-2 rounded-full ${STATUS[box.status].tone}`} /><span className="flex-1">Local {kind.label}: {STATUS[box.status].text}</span>
        {box.status === 'stopped'
          ? <button type="button" className="btn-small" aria-label={`Start local ${kind.label}`} onClick={() => run(() => api.startContainer(kind.name))}>Start</button>
          : <button type="button" className="btn-small" aria-label={`Stop local ${kind.label}`} disabled={box.status === 'starting'} onClick={() => run(() => api.stopContainer(kind.name))}>Stop</button>}
      </div>
      {(error ?? box.error) && <p role="alert" className="text-xs text-stop">{error ?? box.error}</p>}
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
