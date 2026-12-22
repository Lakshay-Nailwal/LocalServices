import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DashboardState } from '../../../server/types.ts';
import { ApiError, api } from '../api.ts';
import { state, view } from '../fixtures.ts';
import { Sidebar } from './Sidebar.tsx';

afterEach(cleanup);
beforeEach(() => { for (const key of Object.keys(api) as (keyof typeof api)[]) vi.spyOn(api, key).mockResolvedValue(undefined as never); });
const show = (s: DashboardState) => { const props = { onOpen: vi.fn(), onSettings: vi.fn() }; const r = render(<Sidebar state={s} {...props} />); return { ...props, update: (n: DashboardState) => r.rerender(<Sidebar state={n} {...props} />) }; };
const row = (id: string) => within(screen.getByRole('listitem', { name: id }));

test('a row shows runner, branch, port, state and memory', () => {
  show(state([view('a', { status: 'Starting', phase: 'building', branch: 'SCS-1' }), view('b', { status: 'Healthy', memoryMb: 612, targets: [{ label: 'Database', value: 'h/db', source: 'global' }] }, { port: 8082 })]));
  expect(row('a').getByText('Gradle')).toBeTruthy();
  expect(row('a').getByText('SCS-1')).toBeTruthy();
  expect(row('a').getByText('Starting')).toBeTruthy();
  expect(row('a').getByText('building')).toBeTruthy();
  expect(row('b').getByText('612 MB')).toBeTruthy();
  expect(row('b').getByText('h/db')).toBeTruthy();
  expect((row('b').getByLabelText('Port') as HTMLInputElement).value).toBe('8082');
});
test('buttons follow the state', () => {
  show(state([view('a'), view('b', { status: 'Healthy' }), view('c', { status: 'Crashed', detail: 'Exited with code 1' }), view('d', { status: 'Healthy', detail: 'Stopping' })]));
  fireEvent.click(screen.getByRole('button', { name: /^All/ }));
  const disabled = (id: string) => ['Start', 'Stop', 'Restart'].map((n) => (row(id).getByRole('button', { name: `${n} ${id}` }) as HTMLButtonElement).disabled);
  expect(disabled('a')).toEqual([false, true, true]);
  expect(disabled('b')).toEqual([true, false, false]);
  expect(disabled('c')).toEqual([false, true, true]);
  expect(disabled('d')).toEqual([true, true, true]);
  expect(row('c').getByText('Exited with code 1')).toBeTruthy();
});
test('a refused port shows why and keeps what was typed', async () => {
  vi.mocked(api.patchService).mockRejectedValue(new ApiError('Port 8082 is assigned to both a and b.', 'BAD_CONFIG'));
  const s = state([view('a')]); const { update } = show(s);
  const port = row('a').getByLabelText('Port') as HTMLInputElement;
  await userEvent.clear(port); await userEvent.type(port, '8082{Enter}');
  await waitFor(() => expect(row('a').getByText(/assigned to both/)).toBeTruthy());
  update({ ...s });
  expect(port.value).toBe('8082');
  expect(api.patchService).toHaveBeenCalledTimes(1);
  expect(api.patchService).toHaveBeenCalledWith('a', { port: 8082 });
});
test('start selected sends the checked ones, and puts each error on its row', async () => {
  vi.mocked(api.start).mockResolvedValue({ results: [{ id: 'a', ok: false, error: 'Port 8081 is already in use by java (pid 5).' }, { id: 'c', ok: true }] });
  const { onOpen } = show(state([view('a', {}, { selected: true }), view('b'), view('c', {}, { selected: true })]));
  await userEvent.click(screen.getByLabelText('Skip build'));
  await userEvent.click(screen.getByRole('button', { name: 'Start selected' }));
  expect(api.start).toHaveBeenCalledWith(['a', 'c'], true);
  await waitFor(() => expect(row('a').getByText(/already in use by java/)).toBeTruthy());
  expect(row('b').queryByText(/already in use/)).toBeNull();
  expect(onOpen).toHaveBeenCalledWith(['a', 'c']);
});
test('stop selected, stop all, and nothing selected', async () => {
  const { update } = show(state([view('a')]));
  expect((screen.getByRole('button', { name: 'Start selected' }) as HTMLButtonElement).disabled).toBe(true);
  update(state([view('a', { status: 'Healthy' }, { selected: true })]));
  await userEvent.click(screen.getByRole('button', { name: 'Stop selected' }));
  expect(api.stop).toHaveBeenCalledWith(['a']);
  await userEvent.click(screen.getByRole('button', { name: 'Stop all' }));
  expect(api.stopAll).toHaveBeenCalled();
});
test('checking a box saves it', async () => {
  show(state([view('a')]));
  fireEvent.click(row('a').getByRole('checkbox'));
  expect(api.patchService).toHaveBeenCalledWith('a', { selected: true });
});
test('notes: restart needed, slow start, warning, low memory', () => {
  show(state([view('a', { status: 'Healthy', restartNeeded: true }), view('b', { status: 'Starting', slowStart: true }), { ...view('m'), service: { ...view('m').service, warning: 'Runs database migrations' } }], { lowMemory: true, freeMemoryMb: 900 }));
  fireEvent.click(screen.getByRole('button', { name: /^All/ }));
  expect(row('a').getByText('Restart to apply changes')).toBeTruthy();
  expect(row('b').getByText('Slow start')).toBeTruthy();
  expect(row('m').getByText('Runs database migrations')).toBeTruthy();
  expect(screen.getByText(/0\.9 GB free/).textContent).toMatch(/low/i);
});
test('a tick shows at once, and goes back if it could not be saved', async () => {
  let refuse = (_: Error) => {};
  vi.mocked(api.patchService).mockReturnValue(new Promise((_, no) => { refuse = no; }) as never);
  show(state([view('a')]));
  const box = row('a').getByRole('checkbox') as HTMLInputElement;
  await userEvent.click(box);
  expect(box.checked).toBe(true);
  refuse(new Error('x'));
  await waitFor(() => expect(box.checked).toBe(false));
});
test('search looks at names and branches, and a long branch is shown in full', async () => {
  const long = 'SCS-27596-1-28579-28649-29057-SCS-29249-29154';
  show(state([view('inward-edge', { branch: long }), view('core-service', {}, { selected: true })]));
  expect(row('inward-edge').getByText(long).className).not.toMatch(/truncate/);
  const box = screen.getByLabelText('Search services');
  const ids = () => screen.queryAllByRole('listitem').map((l) => l.getAttribute('aria-label'));
  await userEvent.type(box, 'CORE');
  expect(ids()).toEqual(['core-service']);
  await userEvent.clear(box); await userEvent.type(box, '29154');
  expect(ids()).toEqual(['inward-edge']);
  await userEvent.type(box, 'zzz');
  expect(screen.getByText(/No service matches/)).toBeTruthy();
});
test('Kafka and Redis can be switched, started and stopped from the main page', async () => {
  const s = state([view('a')]);
  s.containers = { ...s.containers, redis: { status: 'running', address: 'localhost:6379' } };
  show(s);
  await userEvent.click(within(screen.getByRole('group', { name: 'Kafka switch' })).getByRole('button', { name: 'Local' }));
  expect(api.patchConfig).toHaveBeenCalledWith({ local: { kafka: true } });
  await waitFor(() => expect(api.startContainer).toHaveBeenCalledWith('kafka'));
  await userEvent.click(screen.getByRole('button', { name: 'Stop local Redis' }));
  expect(api.stopContainer).toHaveBeenCalledWith('redis');
});
test('only a service that is starting shows progress', () => {
  show(state([view('a', { status: 'Starting' }), view('b', { status: 'Healthy' })]));
  expect(screen.getAllByRole('progressbar').map((p) => p.getAttribute('aria-label'))).toEqual(['a is starting']);
});
test('the running filter shows every state but stopped, and is on when something runs', async () => {
  const ids = () => screen.queryAllByRole('listitem').map((l) => l.getAttribute('aria-label'));
  const { update } = show(state([view('xyz'), view('b', { status: 'Starting', phase: 'building' }), view('c', { status: 'Healthy' }), view('d', { status: 'Healthy', detail: 'Stopping' }), view('e', { status: 'Crashed' })]));
  expect(ids()).toEqual(['b', 'c', 'd', 'e']);
  expect(screen.getByRole('button', { name: 'Running (4)' }).getAttribute('aria-pressed')).toBe('true');
  await userEvent.type(screen.getByLabelText('Search services'), 'xyz');
  expect(screen.getByText('No running service matches "xyz".')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Search all services' }));
  expect(ids()).toEqual(['xyz']);
  await userEvent.clear(screen.getByLabelText('Search services'));
  await userEvent.click(screen.getByRole('button', { name: 'Running (4)' }));
  update(state([view('a')]));
  expect(screen.getByText('Nothing is running.')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Show all services' }));
  expect(ids()).toEqual(['a']);
});
test('the list opens on all when nothing runs, and stays there when a service starts', () => {
  const { update } = show(state([view('a'), view('b')]));
  update(state([view('a', { status: 'Starting' }), view('b')]));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});
test('each service has its own environment, QA2 unless chosen', async () => {
  show(state([view('a', { status: 'Healthy', runsOn: 'qa2' }, { environment: 'staging' }), view('b', { status: 'Healthy' })]));
  const pressed = (id: string) => within(row(id).getByRole('group', { name: `Environment of ${id}` })).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
  expect([pressed('a'), pressed('b')]).toEqual([['Staging'], ['QA2']]);
  expect(row('a').getByText('Still running on QA2')).toBeTruthy();
  await userEvent.click(row('b').getByRole('button', { name: 'Prod' }));
  expect(api.patchService).toHaveBeenCalledWith('b', { environment: 'prod' });
});
test('starting on prod asks for the typed word, and cancelling starts nothing', async () => {
  show(state([view('a', {}, { selected: true }), view('p', {}, { selected: true, environment: 'prod' })]));
  await userEvent.click(row('a').getByRole('button', { name: 'Start a' }));
  expect(api.start).toHaveBeenCalledWith(['a'], false);
  vi.mocked(api.start).mockClear();
  await userEvent.click(screen.getByRole('button', { name: 'Start selected' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Start on Prod' }));
  expect(dialog.getByText('p')).toBeTruthy();
  await userEvent.keyboard('prod{Enter}');
  expect(api.start).not.toHaveBeenCalled();
  await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Start selected' }));
  await userEvent.keyboard('PROD{Enter}');
  expect(api.start).toHaveBeenCalledWith(['a', 'p'], false, 'PROD');
  expect(screen.queryByRole('dialog')).toBeNull();
});
test('the environment filter works together with running and search', async () => {
  const ids = () => screen.queryAllByRole('listitem').map((l) => l.getAttribute('aria-label'));
  show(state([view('a'), view('b', { status: 'Healthy' }), view('c', { status: 'Healthy' }, { environment: 'staging' }), view('d', {}, { environment: 'staging' })]));
  const filter = within(screen.getByRole('group', { name: 'Filter by environment' }));
  await userEvent.click(filter.getByRole('button', { name: 'Staging (1)' }));
  expect(ids()).toEqual(['c']);
  await userEvent.click(screen.getByRole('button', { name: 'All (2)' }));
  expect(ids()).toEqual(['c', 'd']);
  await userEvent.type(screen.getByLabelText('Search services'), 'zzz');
  expect(screen.getByText('No Staging service matches "zzz".')).toBeTruthy();
  await userEvent.clear(screen.getByLabelText('Search services'));
  await userEvent.click(filter.getByRole('button', { name: 'Prod (0)' }));
  expect(screen.getByText('No service is set to Prod.')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Show all services' }));
  expect(ids()).toEqual(['a', 'b', 'c', 'd']);
});
