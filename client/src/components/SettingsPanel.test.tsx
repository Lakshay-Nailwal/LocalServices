import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DashboardState } from '../../../server/types.ts';
import { ApiError, api } from '../api.ts';
import { state, view } from '../fixtures.ts';
import { SettingsPanel } from './SettingsPanel.tsx';

const MASK = '••••••••';
afterEach(cleanup);
beforeEach(() => { for (const key of Object.keys(api) as (keyof typeof api)[]) vi.spyOn(api, key).mockResolvedValue(undefined as never); });
const show = (s: DashboardState, serviceId = 'a') => { const r = render(<SettingsPanel state={s} serviceId={serviceId} onService={() => {}} />); return (n: DashboardState) => r.rerender(<SettingsPanel state={n} serviceId={serviceId} onService={() => {}} />); };
const section = (name: string) => within(screen.getByRole('region', { name }));
const save = (name: string) => userEvent.click(section(name).getByRole('button', { name: 'Save' }));
const withEnv = (globalEnv: Record<string, string>) => { const s = state([view('a'), view('b', {}, { port: 8082 })]); s.config.globalEnv = globalEnv; return s; };

test('global: known fields and custom rows are saved together, and the password stays masked', async () => {
  show(withEnv({ SPRING_DATASOURCE_PASSWORD: MASK, X: '1' }));
  const g = section('Global');
  expect(g.getByText('Services use the database and Kafka from their own config unless you override them here. Workers will consume real messages.')).toBeTruthy();
  expect(g.getByText('Only the host and port are used. Each service keeps its own database name.')).toBeTruthy();
  expect((g.getByLabelText('Database password') as HTMLInputElement).type).toBe('password');
  await userEvent.type(g.getByLabelText('Kafka brokers'), 'localhost:9092');
  await userEvent.type(g.getByLabelText('Database URL'), 'jdbc:mysql://localhost:3306');
  await save('Global');
  expect(api.patchConfig).toHaveBeenCalledWith({ globalEnv: { SPRING_DATASOURCE_PASSWORD: MASK, X: '1', SPRING_KAFKA_BOOTSTRAP_SERVERS: 'localhost:9092', SPRING_DATASOURCE_URL: 'jdbc:mysql://localhost:3306' } });
});
test('global: blank and repeated names are refused', async () => {
  show(withEnv({ X: '1' }));
  const g = section('Global');
  await userEvent.click(g.getByRole('button', { name: 'Add variable' }));
  await userEvent.type(g.getAllByLabelText('Value').at(-1)!, 'v');
  await save('Global');
  expect(g.getByRole('alert').textContent).toMatch(/needs a name/);
  await userEvent.type(g.getAllByLabelText('Name').at(-1)!, 'X');
  await save('Global');
  expect(g.getByRole('alert').textContent).toMatch(/X is listed twice/);
  expect(api.patchConfig).not.toHaveBeenCalled();
});
test('unsaved edits survive live updates; untouched fields follow them', async () => {
  const update = show(withEnv({ X: '1' }));
  update(withEnv({ X: '2' }));
  expect((section('Global').getByLabelText('Value') as HTMLInputElement).value).toBe('2');
  await userEvent.type(section('Global').getByLabelText('Kafka brokers'), 'k');
  update(withEnv({ X: '3' }));
  expect((section('Global').getByLabelText('Kafka brokers') as HTMLInputElement).value).toBe('k');
});
test('a refused save shows the reason and keeps the edit', async () => {
  vi.mocked(api.patchConfig).mockRejectedValue(new ApiError('Nope.', 'BAD_CONFIG'));
  show(withEnv({}));
  await userEvent.type(section('Global').getByLabelText('Kafka brokers'), 'k');
  await save('Global');
  await waitFor(() => expect(section('Global').getByRole('alert').textContent).toBe('Nope.'));
  expect((section('Global').getByLabelText('Kafka brokers') as HTMLInputElement).value).toBe('k');
});
test('hosts: matched automatically, collapsed, and only exceptions are saved', async () => {
  show(state([view('a'), view('b')]));
  const h = section('Hosts');
  expect(h.getByText('Matched automatically').closest('details')!.open).toBe(false);
  const urls = h.getAllByLabelText('Used when the service is not running');
  await userEvent.type(urls[1]!, 'https://staging/b');
  await userEvent.click(h.getByRole('button', { name: 'Add host' }));
  await userEvent.type(h.getAllByLabelText('Host').at(-1)!, 'Pricing');
  await userEvent.selectOptions(h.getAllByLabelText('Service').at(-1)!, 'a');
  await save('Hosts');
  expect(api.patchConfig).toHaveBeenCalledWith({ hostRoutes: { b: { url: 'https://staging/b' }, pricing: { serviceId: 'a' } } });
});
test('variables: name, target and the address it becomes', async () => {
  const s = state([view('a'), view('b', {}, { port: 8082 })]); s.config.envMappings = { APP_B_URL: 'b' };
  show(s);
  const v = section('Variables');
  expect(v.getByText('http://localhost:8082')).toBeTruthy();
  await userEvent.selectOptions(v.getByLabelText('Service'), 'a');
  expect(v.getByText('http://localhost:8081')).toBeTruthy();
  await save('Variables');
  expect(api.patchConfig).toHaveBeenCalledWith({ envMappings: { APP_B_URL: 'a' } });
});
test('service: runner fields, database keys, properties, variables and command', async () => {
  const a = view('a', { targets: [{ label: 'Database', value: 'h/db', source: 'own file' }] }, { properties: { 'x.y': '1' } });
  a.service = { ...a.service, defaultSettings: { jdk: '/j11', args: '-Xmx768m' }, settingFields: [{ key: 'jdk', label: 'Java', options: ['/j11', '/j17'] }, { key: 'args', label: 'JVM arguments' }],
    propertyHints: [{ key: 'spring.datasource.url', group: 'datasource', secret: false }, { key: 'spring.datasource.password', group: 'datasource', secret: true }] };
  show(state([a, view('b')]));
  const v = section('Service');
  expect(v.getByText('h/db')).toBeTruthy();
  expect(v.getByText('own file')).toBeTruthy();
  expect((v.getByLabelText('spring.datasource.password') as HTMLInputElement).type).toBe('password');
  await userEvent.selectOptions(v.getByLabelText('Java'), '/j17');
  await userEvent.type(v.getByLabelText('spring.datasource.url'), 'jdbc:mysql://m/d');
  await userEvent.type(v.getByLabelText('Start command'), 'run me');
  await save('Service');
  expect(api.patchService).toHaveBeenCalledWith('a', { settings: { jdk: '/j17' }, env: {}, properties: { 'x.y': '1', 'spring.datasource.url': 'jdbc:mysql://m/d' }, commandOverride: 'run me' });
});
