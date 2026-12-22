import { useEffect, useRef, useState } from 'react';
import type { ServiceStatus, ServiceView } from '../../../server/types.ts';
import { api, messageOf } from '../api.ts';

const BADGE: Record<ServiceStatus, string> = {
  Stopped: 'text-quiet before:bg-quiet', Starting: 'text-wait before:bg-wait before:animate-pulse motion-reduce:before:animate-none',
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
        className="w-16 rounded border border-line bg-ground px-1.5 py-0.5 text-right font-mono text-xs tabular-nums aria-invalid:border-stop"
        onChange={(e) => setText(e.target.value)} onBlur={() => void save()} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
      {error && <p className="basis-full text-xs text-stop">{error}</p>}
    </>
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
    <li aria-label={id} className="border-b border-line px-3 py-2.5">
      <div className="flex items-center gap-2">
        <input type="checkbox" aria-label={`Select ${id}`} className="size-4 shrink-0 accent-go" checked={ticked ?? config.selected}
          onChange={(e) => { setTicked(e.target.checked); void api.patchService(id, { selected: e.target.checked }).catch(() => setTicked(null)); }} />
        <button type="button" aria-label={`Show logs of ${id}`} title={id} onClick={onOpen} className="min-w-0 flex-1 truncate text-left font-medium hover:underline">{id}</button>
        <span className={`flex shrink-0 items-center gap-1.5 text-xs font-medium before:size-2 before:rounded-full before:content-[''] ${BADGE[status]}`}><span>{status}</span></span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-xs text-quiet">
        <PortInput id={id} port={config.port} />
        <span>{service.runnerLabel}</span>
        {view.branch && <span title={view.branch} className="max-w-36 truncate font-mono">{view.branch}</span>}
        {view.phase && <span>{view.phase}</span>}
        {view.memoryMb !== null && <span className="tabular-nums">{view.memoryMb} MB</span>}
        <span className="ml-auto flex gap-1">
          <button type="button" className="btn px-2 py-0.5" aria-label={`Start ${id}`} disabled={active} onClick={onStart}>Start</button>
          <button type="button" className="btn px-2 py-0.5" aria-label={`Stop ${id}`} disabled={!active || stopping} onClick={onStop}>Stop</button>
          <button type="button" className="btn px-2 py-0.5" aria-label={`Restart ${id}`} disabled={!active || stopping} onClick={onRestart}>Restart</button>
          <button type="button" className="btn px-2 py-0.5" aria-label={`Settings of ${id}`} onClick={onSettings}>Edit</button>
        </span>
      </div>
      <div className="space-y-0.5 pl-6 text-xs">
        {view.targets.map((t) => <p key={t.label + t.value} className="mt-1 flex gap-1.5 text-quiet"><span>{t.label}</span><span title={t.value} className="truncate font-mono text-text/80">{t.value}</span></p>)}
        {service.warning && <p className="text-wait">{service.warning}</p>}
        {view.restartNeeded && <p className="text-wait">Restart to apply changes</p>}
        {view.slowStart && <p className="text-wait">Slow start</p>}
        {notes.map((n) => <p key={n} className={error === n || status === 'Crashed' ? 'break-words text-stop' : 'text-quiet'}>{n}</p>)}
      </div>
    </li>
  );
}
