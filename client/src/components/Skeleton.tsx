import { useEffect, useState } from 'react';

const Bar = ({ className }: { className: string }) => <div className={`skeleton rounded-md ${className}`} />;
const LINES = ['w-3/5', 'w-4/5', 'w-2/3', 'w-11/12', 'w-1/2', 'w-3/4', 'w-5/6', 'w-2/5', 'w-4/5', 'w-3/5'];

/** Lines in place of a log that has nothing in it yet. */
export function LogSkeleton({ label }: { label: string }) {
  return (
    <div className="absolute inset-0 space-y-3 bg-panel p-4">
      <p role="status" className="pb-1 text-xs text-quiet">{label}</p>
      <div aria-hidden="true" className="space-y-3">{LINES.map((width, n) => <Bar key={n} className={`h-3 ${width}`} />)}</div>
    </div>
  );
}

/** The shape of the page while the first state is on its way. */
export function Skeleton({ slowAfterMs = 8000 }: { slowAfterMs?: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSlow(true), slowAfterMs); return () => clearTimeout(timer); }, [slowAfterMs]);
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-4 border-b border-line bg-panel px-4 py-2.5">
        <h1 className="flex-1 text-base font-semibold">Local services</h1>
        <p role="status" className={slow ? 'text-wait' : 'text-quiet'}>{slow ? 'Still waiting. Check that "npm start" is running in your terminal.' : 'Finding your services'}</p>
        <div aria-hidden="true" className="flex gap-3"><Bar className="h-8 w-28" /><Bar className="h-8 w-32" /></div>
      </header>
      <div aria-hidden="true" className="flex min-h-0 flex-1">
        <div className="w-[27rem] shrink-0 space-y-3 px-4 py-3">
          <Bar className="h-4 w-3/4" />
          <div className="space-y-2 rounded-xl border border-line bg-panel px-3 py-3"><Bar className="h-3 w-3/5" /><Bar className="h-6 w-full" /><Bar className="h-6 w-full" /></div>
          <Bar className="h-9 w-full" />
          <div className="grid grid-cols-3 gap-2"><Bar className="h-8" /><Bar className="h-8" /><Bar className="h-8" /></div>
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="space-y-2.5 rounded-xl border border-line bg-panel px-3 py-3">
              <div className="flex justify-between"><Bar className="h-4 w-40" /><Bar className="h-4 w-16" /></div>
              <Bar className="h-3 w-3/5" /><Bar className="h-3 w-4/5" />
              <div className="grid grid-cols-4 gap-1.5"><Bar className="h-6" /><Bar className="h-6" /><Bar className="h-6" /><Bar className="h-6" /></div>
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3 py-3 pr-4 pb-4">
          <div className="flex gap-2"><Bar className="h-8 w-32" /><Bar className="h-8 w-32" /></div>
          <div className="flex-1 space-y-3 rounded-xl border border-line bg-panel p-4">{LINES.map((width, n) => <Bar key={n} className={`h-3 ${width}`} />)}</div>
        </div>
      </div>
    </div>
  );
}
