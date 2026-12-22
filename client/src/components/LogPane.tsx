import { useRef, useState } from 'react';
import { api } from '../api.ts';
import type { DashboardClient } from '../dashboardClient.ts';
import { FILTERS, type LevelFilter } from '../logView.ts';
import { LogTerminal, type TerminalSearch } from './LogTerminal.tsx';

export function LogPane({ id, client, visible }: { id: string; client: DashboardClient; visible: boolean }) {
  const [filter, setFilter] = useState<LevelFilter>('ALL');
  const [text, setText] = useState('');
  const [found, setFound] = useState(true);
  const terminal = useRef<TerminalSearch>(null);
  const latest = useRef('');
  const find = async (value: string, direction: 'next' | 'previous', typing = false) => {
    latest.current = value;
    const hit = (await terminal.current?.find(value, direction, typing)) ?? true;
    if (latest.current === value) setFound(hit);
  };
  return (
    <section aria-label={`Logs of ${id}`} className={visible ? 'flex min-h-0 min-w-0 flex-col bg-ground outline outline-line' : 'hidden'}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
        <span className="min-w-0 truncate font-medium" title={id}>{id}</span>
        <div role="group" aria-label="Level" className="flex overflow-hidden rounded border border-line">
          {FILTERS.map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className="px-2 py-0.5 text-quiet aria-pressed:bg-raised aria-pressed:text-text">{f}</button>)}
        </div>
        <span className="ml-auto flex items-center gap-1">
          {!found && <span className="text-wait">No match</span>}
          <input type="search" aria-label={`Search logs of ${id}`} placeholder="Search" value={text} className="field w-36 py-0.5"
            onChange={(e) => { setText(e.target.value); void find(e.target.value, 'next', true); }}
            onKeyDown={(e) => { if (e.key === 'Enter') void find(text, e.shiftKey ? 'previous' : 'next'); }} />
          <button type="button" className="btn px-2 py-0.5" aria-label="Previous match" disabled={!text} onClick={() => void find(text, 'previous')}>↑</button>
          <button type="button" className="btn px-2 py-0.5" aria-label="Next match" disabled={!text} onClick={() => void find(text, 'next')}>↓</button>
          <button type="button" className="btn px-2 py-0.5" onClick={() => void api.clearLogs(id).catch(() => {})}>Clear logs</button>
        </span>
      </div>
      <LogTerminal ref={terminal} id={id} client={client} filter={filter} visible={visible} />
    </section>
  );
}
