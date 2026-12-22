import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError, api } from '../api.ts';
import { GitActions } from './GitActions.tsx';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

test('pull shows what happened', async () => {
  const pull = vi.spyOn(api, 'pull').mockResolvedValue({ message: 'Pulled 2 new commits into main.' });
  render(<GitActions id="a" />);
  await userEvent.click(button('Git pull a'));
  expect(pull).toHaveBeenCalledWith('a');
  expect(await screen.findByText('Pulled 2 new commits into main.')).toBeTruthy();
});
test('switch asks for a name, keeps it when refused, and closes when done', async () => {
  const change = vi.spyOn(api, 'switchBranch').mockRejectedValueOnce(new ApiError('There is no branch called "x".', 'ERROR')).mockResolvedValue({ message: 'Switched to xy.' });
  render(<GitActions id="a" />);
  expect(screen.queryByRole('textbox')).toBeNull();
  await userEvent.click(button('Switch branch of a'));
  expect(button('Switch').disabled).toBe(true);
  await userEvent.keyboard('x{Enter}');
  expect(await screen.findByText(/There is no branch/)).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('x');
  await userEvent.type(screen.getByRole('textbox'), 'y{Enter}');
  expect(change).toHaveBeenLastCalledWith('a', 'xy');
  expect(await screen.findByText('Switched to xy.')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});
test('both wait while git is busy', () => {
  render(<GitActions id="a" busy="Pulling from origin" />);
  expect([button('Git pull a').disabled, button('Switch branch of a').disabled]).toEqual([true, true]);
  expect(screen.getByText('Pulling from origin')).toBeTruthy();
});
test('good news goes away after 4 seconds, a failure stays', async () => {
  vi.useFakeTimers();
  vi.spyOn(api, 'pull').mockResolvedValueOnce({ message: 'Pulled.' }).mockRejectedValue(new ApiError('Refused.', 'ERROR'));
  render(<GitActions id="a" />);
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  fireEvent.click(button('Git pull a')); await wait(0); await wait(3900);
  expect(screen.getByText('Pulled.')).toBeTruthy();
  await wait(200);
  expect(screen.queryByText('Pulled.')).toBeNull();
  fireEvent.click(button('Git pull a')); await wait(0); await wait(60_000);
  expect(screen.getByText('Refused.')).toBeTruthy();
});
