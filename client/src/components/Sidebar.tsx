import { useState } from 'react';
import type { DashboardState } from '../../../server/types.ts';
import { api, messageOf } from '../api.ts';
import { ServiceRow } from './ServiceRow.tsx';

export function Sidebar({ state, onOpen, onSettings }: { state: DashboardState; onOpen(ids: string[]): void; onSettings(id: string): void }) {
  const [skipBuild, setSkipBuild] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const selected = state.services.filter((s) => s.config.selected).map((s) => s.service.id);
  const isActive = (id: string) => state.services.some((s) => s.service.id === id && (s.status === 'Starting' || s.status === 'Healthy'));

  const act = async (ids: string[], job: () => Promise<Record<string, string> | void>) => {
    setErrors((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !ids.includes(id))));
    const failed = await job().catch((e) => Object.fromEntries(ids.map((id) => [id, messageOf(e)])));
    if (failed) setErrors((old) => ({ ...old, ...failed }));
  };
  const start = (ids: string[]) => {
    onOpen(ids);
    return act(ids, async () => {
      const reply = await api.start(ids, skipBuild);
      return Object.fromEntries((reply?.results ?? []).filter((r) => !r.ok).map((r) => [r.id, r.error ?? 'Could not start.']));
    });
  };
  const all = state.services.map((s) => s.service.id);

  return (
    <aside className="flex h-full w-[26rem] shrink-0 flex-col border-r border-line bg-panel">
      <div className="space-y-2.5 border-b border-line p-3">
        <div className="flex gap-2">
          <button type="button" className="btn-main" disabled={!selected.length} onClick={() => void start(selected)}>Start selected</button>
          <button type="button" className="btn" disabled={!selected.some(isActive)} onClick={() => void act(selected, () => api.stop(selected))}>Stop selected</button>
          <button type="button" className="btn" disabled={!all.some(isActive)} onClick={() => void act(all, () => api.stopAll())}>Stop all</button>
        </div>
        <div className="flex items-center justify-between text-xs text-quiet">
          <label className="flex items-center gap-1.5" title="Runs what was built last time"><input type="checkbox" className="accent-go" checked={skipBuild} onChange={(e) => setSkipBuild(e.target.checked)} />Skip build</label>
          <span className={`tabular-nums ${state.lowMemory ? 'font-medium text-wait' : ''}`}>{(state.freeMemoryMb / 1000).toFixed(1)} GB free{state.lowMemory && ', memory is low'}</span>
        </div>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {state.services.map((view) => {
          const { id } = view.service;
          return (
            <ServiceRow key={id} view={view} error={errors[id]} onOpen={() => onOpen([id])} onSettings={() => onSettings(id)}
              onStart={() => void start([id])} onStop={() => void act([id], () => api.stop([id]))} onRestart={() => void act([id], () => api.restart(id, skipBuild))} />
          );
        })}
      </ul>
    </aside>
  );
}
