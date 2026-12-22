import { useState } from 'react';
import type { DashboardState, Environment, HostRoute, LocalName, ServiceView } from '../../../server/types.ts';
import { api } from '../api.ts';
import { ENVIRONMENTS, labelOf } from '../environments.ts';
import { Connections } from './Connections.tsx';
import { Field, fromRows, isSecret, KeyValueRows, Section, TextInput, toRows, useDraft, type Row } from './form.tsx';

const omit = (map: Record<string, string>, keys: string[]) => Object.fromEntries(Object.entries(map).filter(([k]) => !keys.includes(k)));
const filled = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).filter(([, v]) => v !== ''));
const pick = (map: Record<string, string>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, map[k] ?? '']));

function ServicePicker({ state, value, onChange, blank }: { state: DashboardState; value: string; onChange(id: string): void; blank?: string }) {
  const known = state.services.some((s) => s.service.id === value);
  return (
    <select aria-label="Service" className="field" value={value} onChange={(e) => onChange(e.target.value)}>
      {blank !== undefined && <option value="">{blank}</option>}
      {value && !known && <option value={value}>{value} (not found)</option>}
      {state.services.map((s) => <option key={s.service.id}>{s.service.id}</option>)}
    </select>
  );
}

const GLOBAL_FIELDS = [
  { key: 'SPRING_KAFKA_BOOTSTRAP_SERVERS', label: 'Kafka brokers', placeholder: 'localhost:9092', local: 'kafka' },
  { key: 'SPRING_REDIS_HOST', label: 'Redis host', placeholder: 'localhost', local: 'redis' },
  { key: 'SPRING_DATASOURCE_URL', label: 'Database URL', placeholder: 'jdbc:mysql://localhost:3306', note: 'Only the host and port are used. Each service keeps its own database name.' },
  { key: 'SPRING_DATASOURCE_USERNAME', label: 'Database username' },
  { key: 'SPRING_DATASOURCE_PASSWORD', label: 'Database password' },
] as { key: string; label: string; placeholder?: string; note?: string; local?: LocalName }[];
const PROD_FIELDS = GLOBAL_FIELDS.filter((f) => !f.local);
const INTRO: Record<Environment, string> = {
  qa2: 'For services set to QA2. An empty field leaves each service on its own config. Workers will consume real messages.',
  staging: 'For services set to Staging. An empty field leaves each service on its own config. Workers will consume real messages.',
  prod: 'For services set to Prod. Kafka and Redis are those of Staging. The dashboard makes the connection read-only and turns migrations off. Use a read-only login as well if you can get one.',
};

function AddressSection({ state, environment }: { state: DashboardState; environment: Environment }) {
  const fields = environment === 'prod' ? PROD_FIELDS : GLOBAL_FIELDS;
  const { draft, setDraft, dirty, settle } = useDraft(pick(state.config.environments[environment], fields.map((f) => f.key)));
  const save = async () => {
    await api.patchConfig({ environments: { [environment]: filled(Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim()]))) } });
    settle();
  };
  return (
    <Section name={`${labelOf(environment)} addresses and logins`} dirty={dirty} onSave={save} intro={INTRO[environment]}>
      {fields.map((f) => (
        <Field key={f.key} label={f.label} note={f.local && state.config.local[f.local] ? 'Not used while the local one is on.' : f.note}>
          <TextInput secret={isSecret(f.key)} placeholder={f.placeholder} value={draft[f.key] ?? ''} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />
        </Field>
      ))}
    </Section>
  );
}
/** All three stay mounted, so edits that are not saved yet survive a look at another one. */
function Environments({ state }: { state: DashboardState }) {
  const [open, setOpen] = useState<Environment>('qa2');
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Environment to edit" className="inline-flex overflow-hidden rounded-lg border border-line bg-panel">
        {ENVIRONMENTS.map((e) => <button key={e.id} type="button" className="choice" aria-pressed={open === e.id} onClick={() => setOpen(e.id)}>{e.label}</button>)}
      </div>
      {ENVIRONMENTS.map((e) => <div key={e.id} hidden={open !== e.id}><AddressSection state={state} environment={e.id} /></div>)}
    </div>
  );
}

function SharedVariablesSection({ state }: { state: DashboardState }) {
  const { draft, setDraft, dirty, settle } = useDraft(toRows(state.config.globalEnv));
  const save = async () => { await api.patchConfig({ globalEnv: fromRows(draft) }); settle(); };
  return (
    <Section name="Variables for every service" dirty={dirty} onSave={save} intro="Passed to every service as they are, whatever its environment.">
      <KeyValueRows rows={draft} onChange={setDraft} add="Add variable" />
    </Section>
  );
}

interface HostRow { host: string; serviceId: string; url: string; stagingUrl: string; auto: string | null }
function hostRows(state: DashboardState): HostRow[] {
  const auto = new Map(state.services.flatMap((s) => s.service.hostAliases.map((h) => [h.toLowerCase(), s.service.id] as const)));
  const saved = state.config.hostRoutes;
  const matched = [...auto].map(([host, id]) => ({ host, serviceId: saved[host]?.serviceId ?? id, url: saved[host]?.url ?? '', stagingUrl: saved[host]?.stagingUrl ?? '', auto: id }));
  const added = Object.entries(saved).filter(([h]) => !auto.has(h)).map(([host, r]) => ({ host, serviceId: r.serviceId ?? '', url: r.url ?? '', stagingUrl: r.stagingUrl ?? '', auto: null }));
  return [...matched, ...added];
}
function HostsSection({ state }: { state: DashboardState }) {
  const { draft, setDraft, dirty, settle } = useDraft(hostRows(state));
  const set = (i: number, change: Partial<HostRow>) => setDraft(draft.map((r, n) => (n === i ? { ...r, ...change } : r)));
  const save = async () => {
    const routes: Record<string, HostRoute> = {};
    const seen = new Set<string>();
    // A host added by hand may be one that is matched already. What was typed then belongs to that row.
    const matched = new Map(draft.flatMap((r) => (r.auto ? [[r.host, r] as const] : [])));
    for (const row of [...draft].sort((a, b) => Number(!!a.auto) - Number(!!b.auto))) {
      const host = row.host.trim().toLowerCase();
      const url = row.url.trim();
      const staging = row.stagingUrl.trim();
      if (!host && !row.serviceId && !url && !staging) continue;
      if (!host) throw new Error('Each row needs a host.');
      if (row.auto && seen.has(host)) continue;
      if (seen.has(host)) throw new Error(`${host} is listed twice.`);
      seen.add(host);
      const twin = row.auto ? undefined : matched.get(host);
      if (!row.auto && !row.serviceId && !url && !staging) throw new Error(`Choose a service or a URL for ${host}.`);
      const serviceId = row.serviceId || twin?.serviceId;
      const address = url || twin?.url.trim();
      const stagingUrl = staging || twin?.stagingUrl.trim();
      const route = { ...(serviceId && serviceId !== (row.auto ?? twin?.auto) ? { serviceId } : {}), ...(address ? { url: address } : {}), ...(stagingUrl ? { stagingUrl } : {}) };
      if (Object.keys(route).length) routes[host] = route;
    }
    await api.patchConfig({ hostRoutes: routes });
    settle();
  };
  const row = (r: HostRow, i: number) => (
    <div key={i} className="flex items-center gap-2">
      {r.auto ? <span className="w-full min-w-0 truncate font-mono text-xs" title={r.host}>{r.host}</span> : <TextInput label="Host" placeholder="Host" value={r.host} onChange={(host) => set(i, { host })} />}
      <ServicePicker state={state} value={r.serviceId} blank={r.auto ? undefined : 'No local service'} onChange={(serviceId) => set(i, { serviceId })} />
      <TextInput label="QA2 URL when not running" placeholder={r.auto ? 'QA2: automatic' : 'QA2 URL'} value={r.url} onChange={(url) => set(i, { url })} />
      <TextInput label="Staging URL when not running" placeholder={r.auto ? 'Staging: automatic' : 'Staging URL'} value={r.stagingUrl} onChange={(stagingUrl) => set(i, { stagingUrl })} />
      {r.auto === null && <button type="button" className="btn" aria-label={`Remove ${r.host || 'row'}`} onClick={() => setDraft(draft.filter((_, n) => n !== i))}>Remove</button>}
    </div>
  );
  return (
    <Section name="Hosts" dirty={dirty} onSave={save} intro="Calls between services go to your local copies. When one is not running, calls go to the shared copy in the environment chosen for it. Add URLs only for a host that is not in your folder, or to use another address. For a host that is not in your folder, the environment of the service that calls it decides which one is used.">
      <details>
        <summary className="cursor-pointer text-quiet">Matched automatically</summary>
        <div className="mt-2 space-y-1.5">{draft.map((r, i) => (r.auto === null ? null : row(r, i)))}</div>
      </details>
      <div className="space-y-1.5">{draft.map((r, i) => (r.auto === null ? row(r, i) : null))}</div>
      <button type="button" className="btn text-xs" onClick={() => setDraft([...draft, { host: '', serviceId: '', url: '', stagingUrl: '', auto: null }])}>Add host</button>
    </Section>
  );
}

function VariablesSection({ state }: { state: DashboardState }) {
  const { draft, setDraft, dirty, settle } = useDraft(toRows(state.config.envMappings));
  const set = (i: number, change: Partial<Row>) => setDraft(draft.map((r, n) => (n === i ? { ...r, ...change } : r)));
  const save = async () => {
    const map = fromRows(draft);
    const open = Object.keys(map).find((k) => !map[k]);
    if (open) throw new Error(`Choose a service for ${open}.`);
    await api.patchConfig({ envMappings: map });
    settle();
  };
  return (
    <Section name="Variables" dirty={dirty} onSave={save} intro="For clients whose address is a setting. Every service receives the variable, set to the local address of the service you choose.">
      <div className="space-y-1.5">
        {draft.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <TextInput label="Name" placeholder="APP_USER_URL" value={r.name} onChange={(name) => set(i, { name })} />
            <ServicePicker state={state} value={r.value} blank="Choose a service" onChange={(value) => set(i, { value })} />
            <span className="w-full min-w-0 truncate font-mono text-xs text-quiet">{state.config.services[r.value] ? `http://localhost:${state.config.services[r.value]!.port}` : ''}</span>
            <button type="button" className="btn" aria-label={`Remove ${r.name || 'row'}`} onClick={() => setDraft(draft.filter((_, n) => n !== i))}>Remove</button>
          </div>
        ))}
      </div>
      <button type="button" className="btn text-xs" onClick={() => setDraft([...draft, { name: '', value: '' }])}>Add variable</button>
    </Section>
  );
}

function ServiceSection({ view }: { view: ServiceView }) {
  const { service, config } = view;
  const hints = service.propertyHints.map((h) => h.key);
  const { draft, setDraft, dirty, settle } = useDraft({
    settings: { ...service.defaultSettings, ...config.settings }, known: pick(config.properties, hints),
    properties: toRows(omit(config.properties, hints)), env: toRows(config.env), command: config.commandOverride ?? '',
  });
  const save = async () => {
    await api.patchService(service.id, {
      settings: Object.fromEntries(Object.entries(draft.settings).filter(([k, v]) => v !== service.defaultSettings[k])),
      env: fromRows(draft.env), properties: { ...fromRows(draft.properties), ...filled(draft.known) }, commandOverride: draft.command,
    });
    settle();
  };
  return (
    <Section name="Service" dirty={dirty} onSave={save} intro={`These values are for ${service.id} only and win over the global ones.`}>
      {view.targets.length > 0 && (
        <table className="text-left text-xs">
          <caption className="pb-1 text-left text-quiet">It will connect to</caption>
          <tbody>{view.targets.map((t) => <tr key={t.label + t.value}><th className="pr-4 font-normal text-quiet">{t.label}</th><td className="pr-4 font-mono">{t.value}</td><td className="text-quiet">{t.source}</td></tr>)}</tbody>
        </table>
      )}
      {service.settingFields.map((f) => {
        const value = draft.settings[f.key] ?? '';
        const change = (v: string) => setDraft({ ...draft, settings: { ...draft.settings, [f.key]: v } });
        return (
          <Field key={f.key} label={f.label}>
            {f.options ? <select className="field" value={value} onChange={(e) => change(e.target.value)}>{[...new Set([value, ...f.options])].map((o) => <option key={o}>{o}</option>)}</select>
              : <TextInput value={value} onChange={change} />}
          </Field>
        );
      })}
      {service.propertyHints.map((h) => (
        <Field key={h.key} label={h.key}>
          <TextInput secret={h.secret} placeholder="Global value, or the service's own" value={draft.known[h.key] ?? ''} onChange={(v) => setDraft({ ...draft, known: { ...draft.known, [h.key]: v } })} />
        </Field>
      ))}
      <h3 className="text-xs text-quiet">Other properties</h3>
      <KeyValueRows rows={draft.properties} onChange={(properties) => setDraft({ ...draft, properties })} add="Add property" />
      <h3 className="text-xs text-quiet">Variables</h3>
      <KeyValueRows rows={draft.env} onChange={(env) => setDraft({ ...draft, env })} add="Add variable" />
      <Field label="Start command" note="Replaces the build and run steps. Runs in the service's folder.">
        <TextInput value={draft.command} onChange={(command) => setDraft({ ...draft, command })} />
      </Field>
    </Section>
  );
}

export function GlobalSettings({ state }: { state: DashboardState }) {
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-6">
      <h1 className="text-xl font-semibold">Global settings</h1>
      <Connections state={state} />
      <Environments state={state} />
      <SharedVariablesSection state={state} />
      <HostsSection state={state} />
      <VariablesSection state={state} />
    </div>
  );
}

export function ServiceSettings({ state, serviceId, onService }: { state: DashboardState; serviceId: string | null; onService(id: string): void }) {
  const view = state.services.find((s) => s.service.id === serviceId) ?? state.services[0];
  if (!view) return null;
  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <label className="block max-w-sm"><span className="mb-1 block text-xs text-quiet">Settings for one service</span>
        <select className="field" value={view.service.id} onChange={(e) => onService(e.target.value)}>{state.services.map((s) => <option key={s.service.id}>{s.service.id}</option>)}</select></label>
      <ServiceSection key={view.service.id} view={view} />
    </div>
  );
}
