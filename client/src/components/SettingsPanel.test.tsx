import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DashboardState } from '../../../server/types.ts';
import { ApiError, api } from '../api.ts';
import { state, view } from '../fixtures.ts';
import { GlobalSettings, ServiceSettings } from './SettingsPanel.tsx';

const MASK = '••••••••';
afterEach(cleanup);
beforeEach(() => { for (const key of Object.keys(api) as (keyof typeof api)[]) vi.spyOn(api, key).mockResolvedValue(undefined as never); });
const page = (s: DashboardState, id: string) => <><ServiceSettings state={s} serviceId={id} onService={() => {}} /><GlobalSettings state={s} /></>;
const show = (s: DashboardState, serviceId = 'a') => { const r = render(page(s, serviceId)); return (n: DashboardState) => r.rerender(page(n, serviceId)); };
const section = (name: string) => within(screen.getByRole('region', { name }));
const save = (name: string) => userEvent.click(section(name).getByRole('button', { name: 'Save' }));
const withEnv = (globalEnv: Record<string, string>) => { const s = state([view('a'), view('b', {}, { port: 8082 })]); s.config.globalEnv = globalEnv; return s; };

const withAddresses = (qa2: Record<string, string>) => { const s = withEnv({}); s.config.environments.qa2 = qa2; return s; };
const QA2 = 'QA2 addresses and logins';

test('each environment is saved by itself, and the password stays masked', async () => {
  show(withAddresses({ SPRING_DATASOURCE_PASSWORD: MASK }));
  expect((section(QA2).getByLabelText('Database password') as HTMLInputElement).type).toBe('password');
  await userEvent.type(section(QA2).getByLabelText('Kafka brokers'), ' localhost:9092');
  await save(QA2);
  expect(api.patchConfig).toHaveBeenCalledWith({ environments: { qa2: { SPRING_DATASOURCE_PASSWORD: MASK, SPRING_KAFKA_BOOTSTRAP_SERVERS: 'localhost:9092' } } });
  await userEvent.type(section(QA2).getByLabelText('Redis host'), 'draft');
  await userEvent.click(within(screen.getByRole('group', { name: 'Environment to edit' })).getByRole('button', { name: 'Prod' }));
  const prod = section('Prod addresses and logins');
  expect(screen.queryByRole('region', { name: QA2 })).toBeNull();
  expect(prod.queryByLabelText('Kafka brokers')).toBeNull();
  await userEvent.type(prod.getByLabelText('Database username'), 'ro');
  await save('Prod addresses and logins');
  expect(api.patchConfig).toHaveBeenLastCalledWith({ environments: { prod: { SPRING_DATASOURCE_USERNAME: 'ro' } } });
  await userEvent.click(within(screen.getByRole('group', { name: 'Environment to edit' })).getByRole('button', { name: 'QA2' }));
  expect((section(QA2).getByLabelText('Redis host') as HTMLInputElement).value).toBe('draft');
});
test('variables for every service: blank and repeated names are refused', async () => {
  const name = 'Variables for every service';
  show(withEnv({ X: '1' }));
  const g = section(name);
  await userEvent.click(g.getByRole('button', { name: 'Add variable' }));
  await userEvent.type(g.getAllByLabelText('Value').at(-1)!, 'v');
  await save(name);
  expect(g.getByRole('alert').textContent).toMatch(/needs a name/);
  await userEvent.type(g.getAllByLabelText('Name').at(-1)!, 'X');
  await save(name);
  expect(g.getByRole('alert').textContent).toMatch(/X is listed twice/);
  expect(api.patchConfig).not.toHaveBeenCalled();
});
test('unsaved edits survive live updates; untouched fields follow them', async () => {
  const field = () => section(QA2).getByLabelText('Kafka brokers') as HTMLInputElement;
  const update = show(withAddresses({ SPRING_KAFKA_BOOTSTRAP_SERVERS: '1' }));
  update(withAddresses({ SPRING_KAFKA_BOOTSTRAP_SERVERS: '2' }));
  expect(field().value).toBe('2');
  await userEvent.type(field(), 'k');
  update(withAddresses({ SPRING_KAFKA_BOOTSTRAP_SERVERS: '3' }));
  expect(field().value).toBe('2k');
});
test('a refused save shows the reason and keeps the edit', async () => {
  vi.mocked(api.patchConfig).mockRejectedValue(new ApiError('Nope.', 'BAD_CONFIG'));
  show(withEnv({}));
  await userEvent.type(section(QA2).getByLabelText('Kafka brokers'), 'k');
  await save(QA2);
  await waitFor(() => expect(section(QA2).getByRole('alert').textContent).toBe('Nope.'));
  expect((section(QA2).getByLabelText('Kafka brokers') as HTMLInputElement).value).toBe('k');
});
test('hosts: matched automatically, collapsed, and only exceptions are saved', async () => {
  show(state([view('a'), view('b')]));
  const h = section('Hosts');
  expect(h.getByText('Matched automatically').closest('details')!.open).toBe(false);
  const urls = h.getAllByLabelText('QA2 URL when not running');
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
test('Kafka and Redis: choosing Local saves it and starts the container; trouble shows', async () => {
  const s = withAddresses({ SPRING_KAFKA_BOOTSTRAP_SERVERS: 'shared:9094' });
  const update = show(s);
  const kafka = () => within(screen.getByRole('group', { name: 'Kafka' }));
  expect(kafka().getByText('the address of their environment')).toBeTruthy();
  await userEvent.click(kafka().getByRole('button', { name: 'Local' }));
  expect(api.patchConfig).toHaveBeenCalledWith({ local: { kafka: true } });
  await waitFor(() => expect(api.startContainer).toHaveBeenCalledWith('kafka'));
  const on = withAddresses({ SPRING_KAFKA_BOOTSTRAP_SERVERS: 'shared:9094' });
  on.config.local.kafka = true;
  on.containers = { ...on.containers, docker: 'off', kafka: { status: 'stopped', address: 'localhost:9092', error: 'Port 9092 is already in use.' } };
  update(on);
  expect(kafka().getByText('localhost:9092')).toBeTruthy();
  expect(kafka().getByRole('alert').textContent).toMatch(/9092/);
  expect(screen.getByText(/Open Docker Desktop/)).toBeTruthy();
  expect(section(QA2).getByText('Not used while the local one is on.')).toBeTruthy();
});
test('a running local container can be stopped', async () => {
  const s = withEnv({});
  s.containers = { ...s.containers, redis: { status: 'running', address: 'localhost:6379' } };
  show(s);
  await userEvent.click(screen.getByRole('button', { name: 'Stop local Redis' }));
  expect(api.stopContainer).toHaveBeenCalledWith('redis');
});
test('adding a host that is matched already sets its URL', async () => {
  render(<GlobalSettings state={state([view('a'), view('b')])} />);
  const h = section('Hosts');
  const add = async (host: string, url: string) => {
    await userEvent.click(h.getByRole('button', { name: 'Add host' }));
    await userEvent.type(h.getAllByLabelText('Host').at(-1)!, host);
    if (url) await userEvent.type(h.getAllByLabelText('QA2 URL when not running').at(-1)!, url);
  };
  await add('B', 'https://qa2/b');
  await userEvent.type(h.getAllByLabelText('Staging URL when not running').at(-1)!, 'https://st/b');
  await save('Hosts');
  expect(api.patchConfig).toHaveBeenLastCalledWith({ hostRoutes: { b: { url: 'https://qa2/b', stagingUrl: 'https://st/b' } } });
});
test('a host added twice by hand is refused', async () => {
  render(<GlobalSettings state={state([view('a')])} />);
  const h = section('Hosts');
  for (const url of ['https://x', 'https://y']) {
    await userEvent.click(h.getByRole('button', { name: 'Add host' }));
    await userEvent.type(h.getAllByLabelText('Host').at(-1)!, 'pricing');
    await userEvent.type(h.getAllByLabelText('QA2 URL when not running').at(-1)!, url);
  }
  await save('Hosts');
  expect(h.getByText('pricing is listed twice.')).toBeTruthy();
});
