import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DashboardState, LogEntry } from '../../server/types.ts';
import { ApiError, api } from './api.ts';
import { App } from './App.tsx';
import { Skeleton } from './components/Skeleton.tsx';
import type { DashboardClient } from './dashboardClient.ts';
import { state, view } from './fixtures.ts';

vi.mock('./components/LogTerminal.tsx', () => ({ LogTerminal: ({ id, visible }: { id: string; visible: boolean }) => <div data-testid={`term-${id}`} hidden={!visible} /> }));
afterEach(cleanup);
beforeEach(() => { localStorage.clear(); for (const key of Object.keys(api) as (keyof typeof api)[]) vi.spyOn(api, key).mockResolvedValue(undefined as never); });

function start(initial: DashboardState | null, connected = true) {
  let notify = () => {};
  let newLogs = () => {};
  const client = { state: initial, connected, subscribe: (f: () => void) => { notify = f; return () => {}; }, follow: vi.fn(), unfollow: vi.fn(), entries: vi.fn((): LogEntry[] => []), onLogs: (_: string, f: () => void) => { newLogs = f; return () => {}; } };
  render(<App client={client as unknown as DashboardClient} />);
  return { client, set: (s: Partial<typeof client>) => act(() => { Object.assign(client, s); notify(); }), log: () => act(() => { client.entries.mockReturnValue([{ seq: 1, stream: 'stdout', level: null, line: 'x' }]); newLogs(); }) };
}
test('the first run asks for the folder and shows a refusal', async () => {
  vi.mocked(api.setRoot).mockRejectedValue(new ApiError('Enter the full path of a folder that exists.', 'BAD_CONFIG'));
  const s = state([]); s.config.rootDir = null;
  start(s);
  await userEvent.type(screen.getByLabelText('Folder that holds your repos'), '/nope');
  await userEvent.click(screen.getByRole('button', { name: 'Scan folder' }));
  expect(api.setRoot).toHaveBeenCalledWith('/nope');
  expect((await screen.findByRole('alert')).textContent).toMatch(/full path/);
});
test('a lost connection is announced and goes away', () => {
  const t = start(state([view('a')]), false);
  expect(screen.getByText(/Connection lost/)).toBeTruthy();
  t.set({ connected: true });
  expect(screen.queryByText(/Connection lost/)).toBeNull();
});
test('notices, scan errors and processes left behind', async () => {
  start(state([view('a')], { notices: ['Old file kept.'], scanErrors: [{ dir: 'bad', message: 'boom' }], survivors: [{ serviceId: 'a', pid: 77 }] }));
  expect(screen.getByText('Old file kept.')).toBeTruthy();
  expect(screen.getByText(/bad.*boom/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Stop a (pid 77)' }));
  expect(api.stopSurvivor).toHaveBeenCalledWith(77);
});
test('tabs show one log, split shows all open ones, and closing stops following', async () => {
  const { client } = start(state([view('a'), view('b')]));
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of a' }));
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of b' }));
  const shown = () => ['a', 'b'].filter((id) => screen.queryByTestId(`term-${id}`) && !screen.getByTestId(`term-${id}`).hidden);
  expect(shown()).toEqual(['b']);
  expect(client.follow.mock.calls.map((c) => c[0])).toEqual(['a', 'b']);
  await userEvent.click(screen.getByRole('tab', { name: 'a' }));
  expect(shown()).toEqual(['a']);
  await userEvent.click(screen.getByRole('button', { name: 'Split' }));
  expect(shown()).toEqual(['a', 'b']);
  await userEvent.click(screen.getByRole('button', { name: 'Close a' }));
  expect(client.unfollow).toHaveBeenCalledWith('a');
  expect(shown()).toEqual(['b']);
});
test('the theme changes at once and is remembered', async () => {
  start(state([view('a')]));
  await userEvent.selectOptions(screen.getByLabelText('Theme'), 'Dusk');
  expect(document.documentElement.dataset.theme).toBe('dusk');
  expect(localStorage.getItem('dashboard-theme')).toBe('dusk');
});
test('global settings are a page of their own, and unsaved edits survive leaving it', async () => {
  start(state([view('a')]));
  await userEvent.click(screen.getByRole('button', { name: 'Global settings' }));
  await userEvent.type(screen.getAllByLabelText('Redis host')[0]!, 'r');
  await userEvent.click(screen.getByRole('button', { name: 'Back to logs' }));
  await userEvent.click(screen.getByRole('button', { name: 'Global settings' }));
  expect((screen.getAllByLabelText('Redis host')[0]! as HTMLInputElement).value).toBe('r');
});
test('a skeleton shows until the first state, then the page', () => {
  const t = start(null, false);
  expect(screen.getByRole('status').textContent).toBe('Finding your services');
  t.set({ state: state([view('a')]), connected: true });
  expect(screen.queryByText('Finding your services')).toBeNull();
  expect(screen.getByRole('listitem', { name: 'a' })).toBeTruthy();
});
test('a skeleton that waits too long says what to check', async () => {
  render(<Skeleton slowAfterMs={10} />);
  expect(await screen.findByText(/npm start/)).toBeTruthy();
});
test('an empty log shows a skeleton while its service starts, until the first line', async () => {
  const t = start(state([view('a', { status: 'Starting', detail: 'Waiting for local Kafka' })]));
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of a' }));
  expect(screen.getByRole('status').textContent).toBe('Waiting for local Kafka');
  t.log();
  expect(screen.queryByRole('status')).toBeNull();
});
test('backend, UI and app have their own screen, list and logs', async () => {
  const web = view('web'); web.service = { ...web.service, area: 'ui', followsServices: true };
  start(state([view('api'), web]));
  const go = (name: string) => userEvent.click(within(screen.getByRole('navigation', { name: 'Screens' })).getByRole('button', { name }));
  const rows = () => screen.queryAllByRole('listitem').map((l) => l.getAttribute('aria-label'));
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of api' }));
  await userEvent.type(screen.getByLabelText('Search services', { selector: ':not([hidden] *)' }), 'ap');
  expect(rows()).toEqual(['api']);
  await go('UI');
  expect(rows()).toEqual(['web']);
  expect(screen.queryByRole('tab', { name: 'api' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^(Any env|Prod) \(/ })).toBeNull();
  expect(within(screen.getByRole('listitem', { name: 'web' })).queryByRole('group', { name: /environment/i })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of web' }));
  expect([screen.getByTestId('term-web').hidden, screen.getByTestId('term-api').hidden]).toEqual([false, true]);
  await go('App');
  expect(screen.getByText(/not supported yet/)).toBeTruthy();
  await go('Backend');
  expect(screen.getByTestId('term-api').hidden).toBe(false);
  expect((screen.getByRole('searchbox', { name: 'Search services' }) as HTMLInputElement).value).toBe('ap');
  expect(localStorage.getItem('dashboard-area')).toBe('backend');
});
test('Close all closes the logs of this screen only', async () => {
  const web = view('web'); web.service = { ...web.service, area: 'ui', followsServices: true };
  const { client } = start(state([view('a'), view('b'), web]));
  const go = (name: string) => userEvent.click(within(screen.getByRole('navigation', { name: 'Screens' })).getByRole('button', { name }));
  await go('UI');
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of web' }));
  await go('Backend');
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of a' }));
  expect(screen.queryByRole('button', { name: 'Close all' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show logs of b' }));
  await userEvent.click(screen.getByRole('button', { name: 'Close all' }));
  expect(screen.queryAllByRole('tab')).toEqual([]);
  expect(client.unfollow.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'b']);
  await go('UI');
  expect(screen.getByRole('tab', { name: 'web' })).toBeTruthy();
});
