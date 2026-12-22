import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LogEntry } from '../../server/types.ts';
import { DashboardClient } from './dashboardClient.ts';
import { state } from './fixtures.ts';

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: any[] = [];
  onopen?: () => void; onclose?: () => void; onmessage?: (e: { data: string }) => void;
  constructor() { FakeSocket.all.push(this); }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.onclose?.(); }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}
const entry = (seq: number, line = `l${seq}`): LogEntry => ({ seq, line, stream: 'stdout', level: null });
const latest = () => FakeSocket.all.at(-1)!;
let client: DashboardClient;
beforeEach(() => { vi.useFakeTimers(); FakeSocket.all = []; client = new DashboardClient(() => new FakeSocket() as unknown as WebSocket); client.connect(); });
afterEach(() => { client.close(); vi.useRealTimers(); });
const open = (serverId = 's1') => { latest().onopen?.(); latest().receive({ type: 'state', state: state([], { serverId }) }); };

test('reconnects and continues after the last line it has', () => {
  open(); client.follow('a');
  latest().receive({ type: 'logs', serviceId: 'a', entries: [entry(1), entry(2)] });
  expect(client.connected).toBe(true);
  latest().close();
  expect(client.connected).toBe(false);
  vi.advanceTimersByTime(5000);
  expect(FakeSocket.all).toHaveLength(2);
  open();
  expect(latest().sent).toEqual([{ type: 'subscribe', serviceId: 'a', afterSeq: 2 }]);
  latest().receive({ type: 'logs', serviceId: 'a', entries: [entry(3)] });
  expect(client.entries('a').map((e) => e.seq)).toEqual([1, 2, 3]);
});
test('a restarted server means the old logs are dropped', () => {
  open(); client.follow('a');
  const resets = vi.fn(); client.onLogs('a', (added) => { if (added === null) resets(); });
  latest().receive({ type: 'logs', serviceId: 'a', entries: [entry(50)] });
  latest().close(); vi.advanceTimersByTime(5000); open('s2');
  expect(latest().sent).toEqual([{ type: 'subscribe', serviceId: 'a', afterSeq: 0 }]);
  expect(client.entries('a')).toEqual([]);
  expect(resets).toHaveBeenCalledTimes(1);
});
test('a cleared log is emptied but its position is kept', () => {
  open(); client.follow('a');
  latest().receive({ type: 'logs', serviceId: 'a', entries: [entry(5)] });
  latest().receive({ type: 'cleared', serviceId: 'a' });
  expect(client.entries('a')).toEqual([]);
  latest().close(); vi.advanceTimersByTime(5000); open();
  expect(latest().sent[0].afterSeq).toBe(5);
});
test('keeps the last 10,000 lines', () => {
  open(); client.follow('a');
  latest().receive({ type: 'logs', serviceId: 'a', entries: Array.from({ length: 10_050 }, (_, i) => entry(i + 1)) });
  expect(client.entries('a')).toHaveLength(10_000);
  expect(client.entries('a')[0]!.seq).toBe(51);
});
test('unfollow stops the lines and forgets them', () => {
  open(); client.follow('a'); client.unfollow('a');
  expect(latest().sent.at(-1)).toEqual({ type: 'unsubscribe', serviceId: 'a' });
  expect(client.entries('a')).toEqual([]);
});
