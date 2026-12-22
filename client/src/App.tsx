import { useEffect, useReducer, useRef, useState } from 'react';
import type { DashboardState } from '../../server/types.ts';
import { api, messageOf } from './api.ts';
import { LogPane } from './components/LogPane.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import type { DashboardClient } from './dashboardClient.ts';

const LAYOUT = 'dashboard-layout';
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
  const [settings, setSettings] = useState(false);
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
  if (!state) return <p className="p-8 text-quiet">Connecting to the dashboard server.</p>;
  if (!state.config.rootDir) return <main className="mx-auto max-w-lg space-y-4 px-6 pt-24"><h1 className="text-xl font-semibold">Local services</h1><RootFolder current={null} /></main>;

  const show = (ids: string[]) => { setSettings(false); setLayout((l) => ({ ...l, open: [...new Set([...l.open, ...ids])], active: ids.at(-1) ?? l.active })); };
  const close = (id: string) => setLayout((l) => { const open = l.open.filter((o) => o !== id); return { ...l, open, active: l.active === id ? open.at(-1) ?? null : l.active }; });
  const columns = !layout.split || layout.open.length < 2 ? 1 : layout.open.length > 4 ? 3 : 2;

  return (
    <div className="flex h-full flex-col">
      <Notices state={state} connected={connected} />
      <div className="flex min-h-0 flex-1">
        <div className="flex h-full flex-col">
          <div className="w-[26rem] border-r border-b border-line bg-panel px-3 py-2 text-xs text-quiet">
            {changingRoot ? <div className="space-y-2"><RootFolder current={state.config.rootDir} onDone={() => setChangingRoot(false)} /><button type="button" className="btn" onClick={() => setChangingRoot(false)}>Cancel</button></div> : (
              <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate font-mono" title={state.config.rootDir}>{state.config.rootDir}</span>
                <button type="button" className="btn" onClick={() => void api.rescan().catch(() => {})}>Rescan</button><button type="button" className="btn" onClick={() => setChangingRoot(true)}>Change</button></div>)}
          </div>
          <div className="min-h-0 flex-1"><Sidebar state={state} onOpen={show} onSettings={(id) => { setSettingsFor(id); setSettings(true); }} /></div>
        </div>
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-stretch border-b border-line bg-panel">
            <div role="tablist" aria-label="Open logs" className="flex min-w-0 flex-1 overflow-x-auto">
              {layout.open.map((id) => (
                <span key={id} className={`flex shrink-0 items-center gap-1 border-r border-line pr-1.5 ${!settings && (layout.split || layout.active === id) ? 'bg-ground' : 'text-quiet'}`}>
                  <button type="button" role="tab" aria-selected={!settings && layout.active === id} className="py-2 pl-3" onClick={() => show([id])}>{id}</button>
                  <button type="button" aria-label={`Close ${id}`} className="rounded px-1.5 text-quiet hover:text-text" onClick={() => close(id)}>×</button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2 px-3">
              <div role="group" aria-label="View" className="flex overflow-hidden rounded border border-line text-xs">
                {[false, true].map((split) => <button key={String(split)} type="button" aria-pressed={layout.split === split} className="px-2 py-1 text-quiet aria-pressed:bg-raised aria-pressed:text-text" onClick={() => { setSettings(false); setLayout((l) => ({ ...l, split })); }}>{split ? 'Split' : 'Tabs'}</button>)}
              </div>
              <button type="button" aria-pressed={settings} className="btn text-xs aria-pressed:border-note" onClick={() => setSettings(!settings)}>Settings</button>
            </div>
          </div>
          <div className={settings ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}><SettingsPanel state={state} serviceId={settingsFor} onService={setSettingsFor} /></div>
          <div className={settings ? 'hidden' : 'grid min-h-0 flex-1 auto-rows-fr gap-px bg-ground'} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {layout.open.length === 0 && <p className="bg-ground p-8 text-quiet">Start a service, or click its name to see its logs.</p>}
            {layout.open.map((id) => <LogPane key={id} id={id} client={client} visible={layout.split || layout.active === id} />)}
          </div>
        </main>
      </div>
    </div>
  );
}
