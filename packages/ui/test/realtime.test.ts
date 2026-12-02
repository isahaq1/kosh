/**
 * The realtime client's presence for lists (RFC 0033 §3.5), with a fake socket: a list says which records it
 * shows, is told who has each open, several watchers of a model (a board's columns) watch together, and a
 * reconnect watches again.
 */
import { expect, test } from 'vitest';
import { createRealtimeClient, type PresenceUser } from '../src/realtime.js';

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  readonly sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  watches(): unknown[] {
    return this.sent.filter((m) => m['type'] === 'watch');
  }
}

const client = () =>
  createRealtimeClient({
    url: 'ws://test/api/v1/realtime',
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });

test('a list watches its records and is told who has each open; others are not its business', () => {
  const realtime = client();
  const socket = FakeSocket.last;
  socket.open();
  const seen: [number, readonly PresenceUser[]][] = [];
  const stop = realtime.watchPresence('sale.order', [4, 5], (id, users) => seen.push([id, users]));
  expect(socket.watches()).toEqual([{ type: 'watch', model: 'sale.order', ids: [4, 5] }]);
  socket.receive({
    type: 'presence',
    model: 'sale.order',
    id: 5,
    users: [{ uid: 7, name: 'Rahim' }],
  });
  socket.receive({
    type: 'presence',
    model: 'sale.order',
    id: 9,
    users: [{ uid: 7, name: 'Rahim' }],
  });
  socket.receive({
    type: 'presence',
    model: 'res.partner',
    id: 5,
    users: [{ uid: 7, name: 'Rahim' }],
  });
  expect(seen).toEqual([[5, [{ uid: 7, name: 'Rahim' }]]]);
  stop();
  expect(socket.watches().at(-1)).toEqual({ type: 'watch', model: 'sale.order', ids: [] });
  realtime.close();
});

test('a board’s columns watch together; one leaving keeps the others’ records', () => {
  const realtime = client();
  const socket = FakeSocket.last;
  socket.open();
  const first: number[] = [];
  const second: number[] = [];
  const stopFirst = realtime.watchPresence('crm.deal', [1, 2], (id) => first.push(id));
  realtime.watchPresence('crm.deal', [3], (id) => second.push(id));
  expect(socket.watches().at(-1)).toEqual({ type: 'watch', model: 'crm.deal', ids: [1, 2, 3] });
  socket.receive({ type: 'presence', model: 'crm.deal', id: 3, users: [] });
  expect([first, second]).toEqual([[], [3]]);
  stopFirst();
  expect(socket.watches().at(-1)).toEqual({ type: 'watch', model: 'crm.deal', ids: [3] });
  // Nothing shown: nothing asked.
  realtime.watchPresence('crm.deal', [], () => undefined)();
  expect(socket.watches().at(-1)).toEqual({ type: 'watch', model: 'crm.deal', ids: [3] });
  realtime.close();
});

test('after a reconnect the lists are watched again', () => {
  const realtime = client();
  const before = FakeSocket.last;
  realtime.watchPresence('sale.order', [4], () => undefined); // asked before the socket is open: sent on open
  expect(before.watches()).toEqual([]);
  before.open();
  expect(before.watches()).toEqual([{ type: 'watch', model: 'sale.order', ids: [4] }]);
  realtime.close();
});
