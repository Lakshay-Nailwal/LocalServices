import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import type { DashboardClient } from '../dashboardClient.ts';
import { toTerminal, visible as shown, type LevelFilter } from '../logView.ts';

export interface TerminalSearch { find(text: string, direction: 'next' | 'previous', typing?: boolean): Promise<boolean> }

/** One service's log. Stays mounted while hidden, so its scroll position is kept. */
export function LogTerminal({ id, client, filter, visible, ref }: { id: string; client: DashboardClient; filter: LevelFilter; visible: boolean; ref?: Ref<TerminalSearch> }) {
  const box = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>(null);
  const search = useRef<SearchAddon>(null);

  useEffect(() => {
    const term = new Terminal({
      disableStdin: true, scrollback: 20_000, fontSize: 12, lineHeight: 1.25, cursorInactiveStyle: 'none', cursorStyle: 'bar', cursorWidth: 1,
      fontFamily: '"SF Mono", ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace',
      theme: { background: '#14181c', foreground: '#d5dce1', cursor: '#14181c', selectionBackground: '#3f6e8a', black: '#323b44', red: '#ef7b6c', green: '#4fc08d', yellow: '#e5b454', blue: '#7aa7e0', magenta: '#c99bd8', cyan: '#7fb7d6', white: '#e3e8ec' },
    });
    const fit = new FitAddon();
    const find = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(find);
    term.open(box.current!);
    terminal.current = term;
    search.current = find;
    // Fitting a hidden box would shrink the terminal to nothing.
    const observer = new ResizeObserver(() => { if (box.current?.clientWidth) fit.fit(); });
    observer.observe(box.current!);
    return () => { observer.disconnect(); term.dispose(); };
  }, []);

  useEffect(() => {
    const term = terminal.current!;
    const redraw = () => { term.reset(); term.write(toTerminal(shown(client.entries(id), filter))); };
    redraw();
    return client.onLogs(id, (added) => { if (added) term.write(toTerminal(shown(added, filter))); else redraw(); });
  }, [client, id, filter]);

  useImperativeHandle(ref, () => ({
    async find(text, direction, typing = false) {
      // The terminal draws in the background. Searching earlier would miss lines still on their way.
      await new Promise<void>((resolve) => { terminal.current!.write('', resolve); });
      if (!text) { terminal.current?.clearSelection(); return true; }
      return direction === 'next' ? search.current!.findNext(text, { incremental: typing }) : search.current!.findPrevious(text);
    },
  }), []);

  return <div ref={box} hidden={!visible} className="min-h-0 flex-1 overflow-hidden" />;
}
