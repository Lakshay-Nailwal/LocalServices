import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import type { DashboardClient } from '../dashboardClient.ts';
import { FILTERS, type LevelFilter } from '../logView.ts';
import type { ThemeId } from '../themes.ts';
import { LogSkeleton } from './Skeleton.tsx';
import { LogTerminal, type TerminalSearch } from './LogTerminal.tsx';

export function LogPane({ id, client, visible, theme }: { id: string; client: DashboardClient; visible: boolean; theme: ThemeId }) {
  const [filter, setFilter] = useState<LevelFilter>('ALL');
  const [text, setText] = useState('');
  const [found, setFound] = useState(true);
  const terminal = useRef<TerminalSearch>(null);
  const [empty, setEmpty] = useState(() => !client.entries(id).length);
  useEffect(() => { setEmpty(!client.entries(id).length); return client.onLogs(id, () => setEmpty(!client.entries(id).length)); }, [client, id]);
  const service = client.state?.services.find((s) => s.service.id === id);
  const latest = useRef('');
  const find = async (value: string, direction: 'next' | 'previous', typing = false) => {
    latest.current = value;
    const hit = (await terminal.current?.find(value, direction, typing)) ?? true;
    if (latest.current === value) setFound(hit);
  };
  return (
    <section aria-label={`Logs of ${id}`} className={visible ? 'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-panel' : 'hidden'}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
        <span className="min-w-0 font-medium">{id}</span>
        <div role="group" aria-label="Level" className="flex overflow-hidden rounded-lg border border-line">
          {FILTERS.map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className="choice px-2 py-0.5">{f}</button>)}
        </div>
        <span className="flex flex-1 basis-72 items-center justify-end gap-1">
          {!found && <span className="text-wait">No match</span>}
          <input type="search" aria-label={`Search logs of ${id}`} placeholder="Search" value={text} className="field flex-1 py-1"
            onChange={(e) => { setText(e.target.value); void find(e.target.value, 'next', true); }}
            onKeyDown={(e) => { if (e.key === 'Enter') void find(text, e.shiftKey ? 'previous' : 'next'); }} />
          <button type="button" className="btn-small" aria-label={text ? 'Previous match' : 'Go to oldest'} title={text ? 'Previous match' : 'Go to oldest'} onClick={() => (text ? void find(text, 'previous') : terminal.current?.goTo('oldest'))}>↑</button>
          <button type="button" className="btn-small" aria-label={text ? 'Next match' : 'Go to latest'} title={text ? 'Next match' : 'Go to latest'} onClick={() => (text ? void find(text, 'next') : terminal.current?.goTo('latest'))}>↓</button>
          <button type="button" className="btn-small" onClick={() => void api.clearLogs(id).catch(() => {})}>Clear logs</button>
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <LogTerminal ref={terminal} id={id} client={client} filter={filter} visible={visible} theme={theme} />
        {empty && service?.status === 'Starting' && <LogSkeleton label={service.detail ?? 'Waiting for the first log lines'} />}
      </div>
    </section>
  );
}
