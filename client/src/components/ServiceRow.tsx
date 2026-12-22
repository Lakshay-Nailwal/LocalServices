import { useEffect, useRef, useState } from 'react';
import type { ServiceStatus, ServiceView } from '../../../server/types.ts';
import { api, messageOf } from '../api.ts';
import { ENVIRONMENTS, environmentOf, labelOf } from '../environments.ts';
import { GitActions } from './GitActions.tsx';

const BADGE: Record<ServiceStatus, string> = {
  Stopped: 'text-quiet before:bg-quiet/60', Starting: 'text-wait before:bg-wait before:animate-pulse motion-reduce:before:animate-none',
  Healthy: 'text-go before:bg-go', Crashed: 'text-stop before:bg-stop',
};

function PortInput({ id, port }: { id: string; port: number }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tried = useRef<string | null>(null);
  useEffect(() => { setText(null); setError(null); tried.current = null; }, [port]);

  const save = async () => {
    if (text === null || text === tried.current) return;
    if (text === String(port)) { setText(null); setError(null); return; }
    tried.current = text;
    try {
      await api.patchService(id, { port: text.trim() === '' ? NaN : Number(text) });
      setError(null);
    } catch (e) { setError(messageOf(e)); }
  };
  return (
    <>
      <input aria-label="Port" inputMode="numeric" aria-invalid={error !== null} value={text ?? port}
        className="w-16 rounded-md border border-line bg-panel px-1.5 py-0.5 text-right font-mono text-xs tabular-nums aria-invalid:border-stop"
        onChange={(e) => setText(e.target.value)} onBlur={() => void save()} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
      {error && <p className="basis-full text-xs text-stop">{error}</p>}
    </>
  );
}

function EnvironmentSwitch({ view }: { view: ServiceView }) {
  const [error, setError] = useState<string | null>(null);
  const { id } = view.service;
  const chosen = environmentOf(view.config);
  const choose = (environment: typeof chosen) => { setError(null); api.patchService(id, { environment }).catch((e) => setError(messageOf(e))); };
  return (
    <div className="mt-2 pl-6 text-xs">
      <div role="group" aria-label={`Environment of ${id}`} className="grid grid-cols-3 overflow-hidden rounded-lg border border-line">
        {ENVIRONMENTS.map((e) => (
          <button key={e.id} type="button" aria-pressed={chosen === e.id} className={`choice ${e.id === 'prod' ? 'aria-pressed:bg-stop' : ''}`} onClick={() => { if (chosen !== e.id) choose(e.id); }}>{e.label}</button>
        ))}
      </div>
      {chosen === 'prod' && <p className="mt-1 text-stop">Prod database, read-only</p>}
      {view.runsOn && view.runsOn !== chosen && <p className="mt-1 text-wait">Still running on {labelOf(view.runsOn)}</p>}
      {error && <p role="alert" className="mt-1 text-stop">{error}</p>}
    </div>
  );
}

export function ServiceRow({ view, error, onStart, onStop, onRestart, onOpen, onSettings }: {
  view: ServiceView; error?: string;
  onStart(): void; onStop(): void; onRestart(): void; onOpen(): void; onSettings(): void;
}) {
  const { service, config, status, detail } = view;
  const { id } = service;
  // Shown until the saved value arrives, so a click never looks ignored.
  const [ticked, setTicked] = useState<boolean | null>(null);
  useEffect(() => setTicked(null), [config.selected]);
  const active = status === 'Starting' || status === 'Healthy';
  const stopping = active && detail === 'Stopping';
  const notes = [error, status === 'Healthy' ? null : detail].filter(Boolean);
  return (
    <li aria-label={id} className={`rounded-xl border bg-panel px-3 py-2.5 ${active ? 'border-accent/60' : 'border-line'}`}>
      <div className="flex items-center gap-2">
        <input type="checkbox" aria-label={`Select ${id}`} className="size-4 shrink-0 accent-accent" checked={ticked ?? config.selected}
          onChange={(e) => { setTicked(e.target.checked); void api.patchService(id, { selected: e.target.checked }).catch(() => setTicked(null)); }} />
        <button type="button" aria-label={`Show logs of ${id}`} onClick={onOpen} className="min-w-0 flex-1 text-left font-semibold break-words hover:text-accent">{id}</button>
        <span className={`flex shrink-0 items-center gap-1.5 text-xs font-medium before:size-2 before:rounded-full before:content-[''] ${BADGE[status]}`}><span>{status}</span></span>
      </div>
      {view.branch && <p className="mt-0.5 pl-6 font-mono text-xs break-all text-quiet">{view.branch}</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-6 text-xs text-quiet">
        <PortInput id={id} port={config.port} />
        <span>{service.runnerLabel}</span>
        {view.phase && <span>{view.phase}</span>}
        {service.area === 'ui' && status === 'Healthy' && <a className="text-accent underline" href={`http://localhost:${config.port}`} target="_blank" rel="noreferrer">Open page</a>}
        {view.memoryMb !== null && <span className="tabular-nums">{view.memoryMb} MB</span>}
      </div>
      {service.followsServices ? <p className="mt-2 pl-6 text-xs text-quiet">Shows data from your backend services, each on its own environment</p> : <EnvironmentSwitch view={view} />}
      <div className="space-y-0.5 pl-6 text-xs">
        {view.targets.map((t) => <p key={t.label + t.value} className="mt-1 flex gap-1.5 text-quiet"><span className="w-14 shrink-0">{t.label}</span><span className="min-w-0 font-mono break-all text-text">{t.value}</span>{t.source === 'local' && <span className="shrink-0 rounded-full bg-raised px-1.5">local</span>}</p>)}
        {service.warning && <p className="text-wait">{service.warning}</p>}
        {view.restartNeeded && <p className="text-wait">Restart to apply changes</p>}
        {view.slowStart && <p className="text-wait">Slow start</p>}
        {notes.map((n) => <p key={n} className={error === n || status === 'Crashed' ? 'break-words text-stop' : 'text-quiet'}>{n}</p>)}
      </div>
      {status === 'Starting' && <div role="progressbar" aria-label={`${id} is starting`} className="progress mt-2 ml-6" />}
      <div className="mt-2 grid grid-cols-4 gap-1.5 pl-6">
        <button type="button" className="btn-row" aria-label={`Start ${id}`} disabled={active} onClick={onStart}>Start</button>
        <button type="button" className="btn-row" aria-label={`Stop ${id}`} disabled={!active || stopping} onClick={onStop}>Stop</button>
        <button type="button" className="btn-row" aria-label={`Restart ${id}`} disabled={!active || stopping} onClick={onRestart}>Restart</button>
        <button type="button" className="btn-row" aria-label={`Settings of ${id}`} onClick={onSettings}>Edit</button>
      </div>
      {view.branch && <GitActions id={id} busy={view.git} />}
    </li>
  );
}
