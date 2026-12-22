import { useState, type FormEvent } from 'react';

const WORD = 'PROD';

/** Asks for a typed word before anything starts on the prod database. */
export function ProdDialog({ ids, onConfirm, onCancel }: { ids: string[]; onConfirm(word: string): void; onCancel(): void }) {
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => { event.preventDefault(); if (text === WORD) onConfirm(text); };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
      <form role="dialog" aria-modal="true" aria-label="Start on Prod" onSubmit={submit} className="w-full max-w-md space-y-3 rounded-xl border border-stop bg-panel p-5">
        <h2 className="text-base font-semibold text-stop">Start on the prod database?</h2>
        <p className="font-mono text-xs break-all">{ids.join(', ')}</p>
        <ul className="list-disc space-y-1 pl-5 text-quiet">
          <li>It reads live data. The database refuses every write, so some features will fail.</li>
          <li>Kafka and Redis are those of Staging, or local when switched to Local.</li>
          <li>Heavy queries can still slow Prod down.</li>
        </ul>
        <label className="block"><span className="mb-1 block text-xs text-quiet">Type {WORD} to continue</span>
          <input autoFocus className="field" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn border-stop text-stop" disabled={text !== WORD}>Start on Prod</button>
        </div>
      </form>
    </div>
  );
}
