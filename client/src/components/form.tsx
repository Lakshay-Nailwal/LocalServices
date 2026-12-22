import { useState, type ReactNode } from 'react';
import { messageOf } from '../api.ts';

const MASK = '••••••••';
export const isSecret = (name: string, value = '') => value.includes(MASK) || /password|passwd|secret|token|credential|api[-_.]?key|access[-_.]?key/i.test(name);

/** Follows the saved value until the user edits it. */
export function useDraft<T>(saved: T) {
  const key = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [base, setBase] = useState(key);
  const dirty = JSON.stringify(draft) !== base;
  if (key !== base && !dirty) { setBase(key); setDraft(saved); }
  return { draft, setDraft, dirty, settle: () => setBase(JSON.stringify(draft)) };
}

export interface Row { name: string; value: string }
export const toRows = (map: Record<string, string>): Row[] => Object.entries(map).map(([name, value]) => ({ name, value }));
export function fromRows(rows: Row[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (!name && !row.value) continue;
    if (!name) throw new Error('Each value needs a name.');
    if (Object.hasOwn(map, name)) throw new Error(`${name} is listed twice.`);
    map[name] = row.value;
  }
  return map;
}

export function Section({ name, intro, dirty, onSave, children }: { name: string; intro?: string; dirty: boolean; onSave(): Promise<void>; children: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try { await onSave(); setError(null); } catch (e) { setError(messageOf(e)); }
    setSaving(false);
  };
  return (
    <section aria-label={name} className="space-y-3 border-b border-line pb-6">
      <h2 className="text-base font-semibold">{name}</h2>
      {intro && <p className="max-w-prose text-quiet">{intro}</p>}
      {children}
      <div className="flex items-center gap-3">
        <button type="button" className="btn-main" disabled={saving} onClick={() => void save()}>Save</button>
        {dirty && !error && <span className="text-xs text-wait">Not saved yet</span>}
        {error && <p role="alert" className="text-stop">{error}</p>}
      </div>
    </section>
  );
}

export function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return <div className="space-y-1"><label className="block"><span className="mb-1 block text-xs text-quiet">{label}</span>{children}</label>{note && <p className="text-xs text-quiet">{note}</p>}</div>;
}

export function TextInput({ value, onChange, secret, placeholder, label }: { value: string; onChange(v: string): void; secret?: boolean; placeholder?: string; label?: string }) {
  return (
    <input className="field" type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'} spellCheck={false} aria-label={label} placeholder={placeholder} value={value}
      onFocus={(e) => { if (value.includes(MASK)) e.target.select(); }} onChange={(e) => onChange(e.target.value)} />
  );
}

export function KeyValueRows({ rows, onChange, add }: { rows: Row[]; onChange(rows: Row[]): void; add: string }) {
  const set = (i: number, change: Partial<Row>) => onChange(rows.map((r, n) => (n === i ? { ...r, ...change } : r)));
  return (
    <div className="space-y-1.5">
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <TextInput label="Name" placeholder="Name" value={row.name} onChange={(name) => set(i, { name })} />
          <TextInput label="Value" placeholder="Value" secret={isSecret(row.name, row.value)} value={row.value} onChange={(value) => set(i, { value })} />
          <button type="button" className="btn" aria-label={`Remove ${row.name || 'row'}`} onClick={() => onChange(rows.filter((_, n) => n !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="btn text-xs" onClick={() => onChange([...rows, { name: '', value: '' }])}>{add}</button>
    </div>
  );
}
