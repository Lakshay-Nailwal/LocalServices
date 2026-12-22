import { useState } from 'react';
import type { DashboardState, Environment, ServiceView } from '../../../server/types.ts';
import { api, messageOf } from '../api.ts';
import { ENVIRONMENTS, environmentOf, labelOf } from '../environments.ts';
import { ProdDialog } from './ProdDialog.tsx';
import { ServiceRow } from './ServiceRow.tsx';

/** Anything that was started and is not stopped, so a crashed service stays in view. */
const isRunning = (s: ServiceView) => s.status !== 'Stopped';

export function Sidebar({ state, empty = 'No services were found in this folder.', onOpen, onSettings }: { state: DashboardState; empty?: string; onOpen(ids: string[]): void; onSettings(id: string): void }) {
  const [skipBuild, setSkipBuild] = useState(false);
  const [query, setQuery] = useState('');
  // Chosen once, when the page opens: the list must not change under someone who is starting services from it.
  const [onlyRunning, setOnlyRunning] = useState(() => state.services.some(isRunning));
  const [environment, setEnvironment] = useState<Environment | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState<{ ids: string[]; go(word: string): void } | null>(null);
  const selected = state.services.filter((s) => s.config.selected).map((s) => s.service.id);
  const isActive = (id: string) => state.services.some((s) => s.service.id === id && (s.status === 'Starting' || s.status === 'Healthy'));

  const act = async (ids: string[], job: () => Promise<Record<string, string> | void>) => {
    setErrors((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !ids.includes(id))));
    const failed = await job().catch((e) => Object.fromEntries(ids.map((id) => [id, messageOf(e)])));
    if (failed) setErrors((old) => ({ ...old, ...failed }));
  };
  /** Runs the job at once, or after the user has typed the word when a service is on Prod. */
  const allowed = (ids: string[], go: (word?: string) => void) => {
    const prod = state.services.filter((s) => ids.includes(s.service.id) && environmentOf(s.config) === 'prod').map((s) => s.service.id);
    if (prod.length) setAsking({ ids: prod, go }); else go();
  };
  const start = (ids: string[], word?: string) => {
    onOpen(ids);
    return act(ids, async () => {
      const reply = await (word ? api.start(ids, skipBuild, word) : api.start(ids, skipBuild));
      return Object.fromEntries((reply?.results ?? []).filter((r) => !r.ok).map((r) => [r.id, r.error ?? 'Could not start.']));
    });
  };
  const wanted = query.trim().toLowerCase();
  const inEnvironment = state.services.filter((s) => !environment || environmentOf(s.config) === environment);
  const running = inEnvironment.filter(isRunning);
  // Each filter counts what the other one leaves, so a number is what a click will show.
  const countable = state.services.filter((s) => !onlyRunning || isRunning(s));
  const hasEnvironments = state.services.some((s) => !s.service.followsServices);
  const name = environment ? `${labelOf(environment)} ` : '';
  const shown = (onlyRunning ? running : inEnvironment).filter((s) => !wanted || s.service.id.toLowerCase().includes(wanted) || s.branch?.toLowerCase().includes(wanted));
  const all = state.services.map((s) => s.service.id);

  return (
    <div className="flex h-full flex-col">
      {asking && <ProdDialog ids={asking.ids} onCancel={() => setAsking(null)} onConfirm={(word) => { asking.go(word); setAsking(null); }} />}
      <div className="space-y-3 px-4 pb-3">
        <input type="search" aria-label="Search services" placeholder="Search by name or branch" value={query} onChange={(e) => setQuery(e.target.value)} className="w-full rounded-lg border border-line bg-panel px-3 py-2 placeholder:text-quiet" />
        {hasEnvironments && <div role="group" aria-label="Filter by environment" className="grid grid-cols-4 overflow-hidden rounded-lg border border-line bg-panel">
          {[{ id: null, label: 'Any env' }, ...ENVIRONMENTS].map((e) => (
            <button key={e.label} type="button" className="choice px-1 tabular-nums" aria-pressed={environment === e.id} onClick={() => setEnvironment(e.id)}>
              {e.label} ({countable.filter((s) => !e.id || environmentOf(s.config) === e.id).length})
            </button>
          ))}
        </div>}
        <div role="group" aria-label="Show services" className="grid grid-cols-2 overflow-hidden rounded-lg border border-line bg-panel">
          {([['All', false, inEnvironment.length], ['Running', true, running.length]] as const).map(([label, value, count]) => (
            <button key={label} type="button" aria-pressed={onlyRunning === value} title={value ? 'Starting, healthy, stopping or crashed' : undefined} onClick={() => setOnlyRunning(value)}
              className="choice tabular-nums">{label} ({count})</button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2 *:px-1">
          <button type="button" className="btn-main" disabled={!selected.length} onClick={() => allowed(selected, (word) => void start(selected, word))}>Start selected</button>
          <button type="button" className="btn" disabled={!selected.some(isActive)} onClick={() => void act(selected, () => api.stop(selected))}>Stop selected</button>
          <button type="button" className="btn" disabled={!all.some(isActive)} onClick={() => { const ids = all.filter(isActive); void act(ids, () => api.stop(ids)); }}>Stop all</button>
        </div>
        <div className="flex items-center justify-between text-xs text-quiet">
          <label className="flex items-center gap-1.5" title="Runs what was built last time"><input type="checkbox" className="accent-accent" checked={skipBuild} onChange={(e) => setSkipBuild(e.target.checked)} />Skip build</label>
          <span className={`tabular-nums ${state.lowMemory ? 'font-medium text-wait' : ''}`}>{(state.freeMemoryMb / 1000).toFixed(1)} GB free{state.lowMemory && ', memory is low'}</span>
        </div>
      </div>
      {!shown.length && (
        <div className="space-y-3 px-4 py-6 text-quiet">
          <p>{wanted ? `No ${onlyRunning ? 'running ' : ''}${name}service matches "${query.trim()}".` : onlyRunning ? `Nothing is running${environment ? ` on ${labelOf(environment)}` : ''}.` : environment ? `No service is set to ${labelOf(environment)}.` : empty}</p>
          {(onlyRunning || environment) && <button type="button" className="btn" onClick={() => { setOnlyRunning(false); setEnvironment(null); }}>{wanted ? 'Search all services' : 'Show all services'}</button>}
        </div>
      )}
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {shown.map((view) => {
          const { id } = view.service;
          return (
            <ServiceRow key={id} view={view} error={errors[id]} onOpen={() => onOpen([id])} onSettings={() => onSettings(id)}
              onStart={() => allowed([id], (word) => void start([id], word))} onStop={() => void act([id], () => api.stop([id]))} onRestart={() => allowed([id], (word) => void act([id], () => (word ? api.restart(id, skipBuild, word) : api.restart(id, skipBuild))))} />
          );
        })}
      </ul>
    </div>
  );
}
