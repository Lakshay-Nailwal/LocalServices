import { useEffect, useReducer, useRef, useState } from 'react';
import type { Area, DashboardState } from '../../server/types.ts';
import { api, messageOf } from './api.ts';
import { LogPane } from './components/LogPane.tsx';
import { GlobalSettings, ServiceSettings } from './components/SettingsPanel.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Skeleton } from './components/Skeleton.tsx';
import { ThemePicker } from './components/ThemePicker.tsx';
import { AREAS, areaOf } from './environments.ts';
import { applyTheme, savedTheme } from './themes.ts';
import type { DashboardClient } from './dashboardClient.ts';

const LAYOUT = 'dashboard-layout';
const AREA = 'dashboard-area';
interface Layout { open: string[]; active: string | null; split: boolean }
function savedLayout(): Layout {
  try {
    const l = JSON.parse(localStorage.getItem(LAYOUT) ?? '');
    if (Array.isArray(l.open)) return { open: l.open, active: l.active ?? null, split: l.split === true };
  } catch { /* first visit */ }
  return { open: [], active: null, split: false };
}

function RootFolder({ current, onDone }: { current: string | null; onDone?(): void }) {
  const [folder, setFolder] = useState(current ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scan = async () => {
    setBusy(true);
    try { await api.setRoot(folder.trim()); setError(null); onDone?.(); } catch (e) { setError(messageOf(e)); }
    setBusy(false);
  };
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void scan(); }}>
      <label className="block"><span className="mb-1 block text-quiet">Folder that holds your repos</span>
        <input className="field text-sm" value={folder} placeholder="/Users/you/code" spellCheck={false} onChange={(e) => setFolder(e.target.value)} /></label>
      <button type="submit" className="btn-main" disabled={busy || !folder.trim()}>{busy ? 'Scanning' : 'Scan folder'}</button>
      {error && <p role="alert" className="text-stop">{error}</p>}
    </form>
  );
}

function Notices({ state, connected }: { state: DashboardState; connected: boolean }) {
  return (
    <div className="shrink-0 text-wait *:border-b *:border-line *:bg-panel *:px-4 *:py-2">
      {!connected && <p role="status">Connection lost. Trying to reconnect. Your services keep running unless the dashboard was stopped.</p>}
      {state.notices.map((n) => <p key={n}>{n}</p>)}
      {state.scanErrors.map((e) => <p key={e.dir}>{e.dir} could not be scanned: {e.message}</p>)}
      {state.survivors.map((s) => (
        <p key={s.pid} className="flex items-center gap-3">{s.serviceId} is still running from an earlier session.
          <button type="button" className="btn text-text" onClick={() => void api.stopSurvivor(s.pid).catch(() => {})}>Stop {s.serviceId} (pid {s.pid})</button></p>
      ))}
    </div>
  );
}

export function App({ client }: { client: DashboardClient }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [layout, setLayout] = useState(savedLayout);
  const [area, setArea] = useState<Area>(() => AREAS.find((a) => a.id === localStorage.getItem(AREA))?.id ?? 'backend');
  const [page, setPage] = useState<'logs' | 'global' | 'service'>('logs');
  const [theme, setTheme] = useState(savedTheme);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [changingRoot, setChangingRoot] = useState(false);
  const followed = useRef(new Set<string>());

  useEffect(() => { redraw(); return client.subscribe(redraw); }, [client]);
  useEffect(() => {
    localStorage.setItem(LAYOUT, JSON.stringify(layout));
    for (const id of layout.open) if (!followed.current.has(id)) { followed.current.add(id); client.follow(id); }
    for (const id of followed.current) if (!layout.open.includes(id)) { followed.current.delete(id); client.unfollow(id); }
  }, [client, layout]);

  const { state, connected } = client;
  if (!state) return <Skeleton />;
  // The page is read from disk, so after an update it can be newer than the server that is still running.
  if (!state.config.environments) return <main className="mx-auto max-w-lg space-y-2 px-6 pt-24"><h1 className="text-xl font-semibold">Restart the dashboard</h1><p>It was updated. Press Ctrl+C in its terminal, then run npm start. This stops the services it runs.</p></main>;
  if (!state.config.rootDir) return <main className="mx-auto max-w-lg space-y-4 px-6 pt-24"><h1 className="text-xl font-semibold">Local services</h1><RootFolder current={null} /></main>;

  const settings = page !== 'logs';
  const show = (ids: string[]) => { setPage('logs'); setLayout((l) => ({ ...l, open: [...new Set([...l.open, ...ids])], active: ids.at(-1) ?? l.active })); };
  const close = (id: string) => setLayout((l) => { const open = l.open.filter((o) => o !== id); return { ...l, open, active: l.active === id ? open.at(-1) ?? null : l.active }; });
  // Only this screen's logs: those of the other screens are out of sight.
  const closeAll = () => setLayout((l) => ({ ...l, open: l.open.filter((id) => !here.includes(id)), active: null }));
  // Every open log stays mounted. Each screen shows its own.
  const areaOfId = (id: string) => areaOf(state.services.find((s) => s.service.id === id)?.service);
  const here = layout.open.filter((id) => areaOfId(id) === area);
  const active = layout.active && here.includes(layout.active) ? layout.active : here.at(-1) ?? null;
  const columns = !layout.split || here.length < 2 ? 1 : here.length > 4 ? 3 : 2;

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-4 border-b border-line bg-panel px-4 py-2.5">
        <h1 className="text-base font-semibold">Local services</h1>
        <nav aria-label="Screens" className="flex flex-1 gap-1">
          {AREAS.map((a) => (
            <button key={a.id} type="button" aria-current={area === a.id ? 'page' : undefined} onClick={() => { setArea(a.id); localStorage.setItem(AREA, a.id); setPage('logs'); }}
              className="rounded-lg px-3 py-1.5 text-quiet transition-colors hover:bg-raised aria-[current=page]:bg-raised aria-[current=page]:font-semibold aria-[current=page]:text-accent">{a.label}</button>
          ))}
        </nav>
        <ThemePicker theme={theme} onTheme={(id) => { applyTheme(id); setTheme(id); }} />
        <button type="button" aria-pressed={page === 'global'} className="btn aria-pressed:border-accent aria-pressed:bg-raised aria-pressed:text-accent" onClick={() => setPage(page === 'global' ? 'logs' : 'global')}>Global settings</button>
      </header>
      <Notices state={state} connected={connected} />
      <div className="flex min-h-0 flex-1">
        <aside aria-label="Services" className="flex h-full w-[27rem] shrink-0 flex-col">
          <div className="px-4 py-3 text-xs text-quiet">
            {changingRoot ? <div className="space-y-2"><RootFolder current={state.config.rootDir} onDone={() => setChangingRoot(false)} /><button type="button" className="btn" onClick={() => setChangingRoot(false)}>Cancel</button></div> : (
              <div className="flex items-center gap-1"><span className="min-w-0 flex-1 truncate font-mono" title={state.config.rootDir}>{state.config.rootDir}</span>
                <button type="button" className="btn-small" onClick={() => void api.rescan().catch(() => {})}>Rescan</button><button type="button" className="btn-small" onClick={() => setChangingRoot(true)}>Change</button></div>)}
          </div>
          {/* All stay mounted, so a search or an error on one screen survives a look at another. */}
          {AREAS.map((a) => {
            const services = state.services.filter((s) => areaOf(s.service) === a.id);
            return <div key={a.id} hidden={a.id !== area} className="min-h-0 flex-1">{a.id === 'app' && !services.length ? <p className="px-4 py-6 text-quiet">{a.empty}</p> : <Sidebar state={{ ...state, services }} empty={a.empty} onOpen={show} onSettings={(id) => { setSettingsFor(id); setPage('service'); }} />}</div>;
          })}
        </aside>
        <main className="flex min-w-0 flex-1 flex-col pr-4 pb-4">
          <div className="flex shrink-0 items-start gap-3 py-3">
            <div role="tablist" aria-label="Open logs" className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {here.map((id) => (
                <span key={id} className={`flex shrink-0 items-center rounded-lg border pr-1 ${!settings && (layout.split || active === id) ? 'border-accent bg-raised font-semibold text-accent' : 'border-line bg-panel text-quiet hover:bg-raised'}`}>
                  <button type="button" role="tab" aria-selected={!settings && active === id} className="py-1.5 pl-3 pr-1" onClick={() => show([id])}>{id}</button>
                  <button type="button" aria-label={`Close ${id}`} className="rounded px-1.5 text-quiet hover:text-text" onClick={() => close(id)}>×</button>
                </span>
              ))}
            </div>
            {!settings && here.length > 1 && <button type="button" className="btn shrink-0" onClick={closeAll}>Close all</button>}
            {settings ? <button type="button" className="btn" onClick={() => setPage('logs')}>Back to logs</button> : (
              <div role="group" aria-label="View" className="flex shrink-0 overflow-hidden rounded-lg border border-line bg-panel">
                {[false, true].map((split) => <button key={String(split)} type="button" aria-pressed={layout.split === split} className="choice" onClick={() => setLayout((l) => ({ ...l, split }))}>{split ? 'Split' : 'Tabs'}</button>)}
              </div>)}
          </div>
          {/* Settings stay mounted, so edits that are not saved yet survive a look at the logs. */}
          <div className={page === 'global' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}><GlobalSettings state={state} /></div>
          <div className={page === 'service' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}><ServiceSettings state={state} serviceId={settingsFor} onService={setSettingsFor} /></div>
          <div className={settings ? 'hidden' : 'grid min-h-0 flex-1 auto-rows-fr gap-3'} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {here.length === 0 && area !== 'app' && <p className="p-8 text-quiet">Start a service, or click its name to see its logs.</p>}
            {layout.open.map((id) => <LogPane key={id} id={id} client={client} visible={here.includes(id) && (layout.split || active === id)} theme={theme} />)}
          </div>
        </main>
      </div>
    </div>
  );
}
