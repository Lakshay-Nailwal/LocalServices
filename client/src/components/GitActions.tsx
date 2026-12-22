import { useEffect, useState, type FormEvent } from 'react';
import { api, messageOf } from '../api.ts';

/** Git pull and Switch branch for one service's repo. `busy` says what git is doing there now. */
export function GitActions({ id, busy }: { id: string; busy?: string }) {
  const [asking, setAsking] = useState(false);
  const [branch, setBranch] = useState('');
  const [sent, setSent] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  // Good news goes away by itself. A failure stays until the next action, so it can be read and acted on.
  useEffect(() => {
    if (!note || note.bad) return;
    const timer = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(timer);
  }, [note]);
  const locked = sent || busy !== undefined;

  const run = async (job: () => Promise<{ message: string }>) => {
    setSent(true); setNote(null);
    try { setNote({ text: (await job())?.message, bad: false }); return true; }
    catch (error) { setNote({ text: messageOf(error), bad: true }); return false; }
    finally { setSent(false); }
  };
  const close = () => { setAsking(false); setBranch(''); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!locked && branch.trim() && (await run(() => api.switchBranch(id, branch.trim())))) close();
  };
  return (
    <div className="mt-1.5 space-y-1.5 pl-6 text-xs">
      <div className="grid grid-cols-2 gap-1.5">
        <button type="button" className="btn-row" aria-label={`Git pull ${id}`} title="Get new commits of this branch from origin" disabled={locked} onClick={() => void run(() => api.pull(id))}>Git pull</button>
        <button type="button" className="btn-row" aria-label={`Switch branch of ${id}`} aria-expanded={asking} disabled={locked} onClick={() => (asking ? close() : setAsking(true))}>Switch branch</button>
      </div>
      {asking && (
        <form className="flex gap-1.5" onSubmit={(e) => void submit(e)}>
          <input autoFocus aria-label={`Branch for ${id}`} placeholder="Branch name" value={branch} readOnly={locked} spellCheck={false} autoCapitalize="off" autoComplete="off"
            className="field flex-1 py-1" onChange={(e) => setBranch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} />
          <button type="submit" className="btn-row" disabled={locked || !branch.trim()}>Switch</button>
          <button type="button" className="btn-row" onClick={close}>Cancel</button>
        </form>
      )}
      <div aria-live="polite">
        {busy ? <p className="text-quiet">{busy}</p> : note?.text && <p className={`break-words whitespace-pre-line ${note.bad ? 'text-stop' : 'text-go'}`}>{note.text}</p>}
      </div>
    </div>
  );
}
