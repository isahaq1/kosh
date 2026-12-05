/**
 * The device bridge (RFC 0041 item 10, part 3): receipts as ESC/POS bytes, a network printer sent them over TCP,
 * and the local server — only the pages it was told, pairing by the code it shows, a token after, a few wrong codes
 * locking it — printing, opening the drawer and reading the scale with simulated devices.
 */
import { createServer } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  type Bridge,
  DRAWER_KICK,
  encodeReceipt,
  networkPrinter,
  simulatedDrawer,
  simulatedPrinter,
  simulatedScale,
  startBridge,
} from '../src/index.js';

const ORIGIN = 'https://erp.example.com';
const printer = simulatedPrinter();
const drawer = simulatedDrawer();
const scale = simulatedScale();
let bridge: Bridge;

const ask = (
  path: string,
  init: { method?: string; body?: unknown; token?: string; origin?: string } = {},
) =>
  fetch(`${bridge.url}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      origin: init.origin ?? ORIGIN,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });

beforeAll(async () => {
  bridge = await startBridge({
    devices: { printer, drawer, scale },
    origins: [`${ORIGIN}/`],
    port: 0,
    pairingCode: '482913',
    attempts: 3,
  });
});

afterAll(async () => {
  await bridge?.close();
});

test('a receipt as ESC/POS: initialised, aligned and bold by line, fed and cut, the drawer kicked for cash', () => {
  const bytes = [
    ...encodeReceipt({
      lines: [{ text: 'Padma', center: true, bold: true }, { text: 'Tea x2 160' }],
      kick: true,
    }),
  ];
  expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]);
  expect(bytes.slice(2, 8)).toEqual([0x1b, 0x61, 1, 0x1b, 0x45, 1]);
  expect(Buffer.from(bytes).includes(Buffer.from('Tea x2 160\n'))).toBe(true);
  expect(bytes.slice(-5)).toEqual([...DRAWER_KICK]);
  expect(Buffer.from(bytes).includes(Buffer.from([0x1d, 0x56, 0x42, 0]))).toBe(true);
  // What a receipt printer's plain code page cannot hold is a question mark.
  expect(
    Buffer.from(encodeReceipt({ lines: [{ text: 'চা' }], cut: false })).includes(
      Buffer.from('??\n'),
    ),
  ).toBe(true);
});

test('a network printer gets the bytes on its raw port', async () => {
  const received: Buffer[] = [];
  const fake = createServer((socket) => socket.on('data', (d) => received.push(d)));
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const port = (fake.address() as { port: number }).port;
  await networkPrinter('127.0.0.1', port).write(Uint8Array.from([1, 2, 3]));
  await new Promise((r) => setTimeout(r, 50));
  expect(Buffer.concat(received)).toEqual(Buffer.from([1, 2, 3]));
  await new Promise<void>((resolve) => fake.close(() => resolve()));
  await expect(
    networkPrinter('127.0.0.1', port, 500).write(Uint8Array.from([1])),
  ).rejects.toThrow();
});

test('only the page it was told; nothing before pairing; a wrong code counted', async () => {
  expect((await ask('/status', { origin: 'https://evil.example' })).status).toBe(403);
  const preflight = await ask('/print', { method: 'OPTIONS' });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
  expect((await ask('/status')).status).toBe(401);
  expect((await ask('/status', { token: 'made-up' })).status).toBe(401);
  expect((await ask('/pair', { method: 'POST', body: { code: '000000' } })).status).toBe(401);
});

test('paired: it prints, opens the drawer and reads the scale', async () => {
  const paired = await ask('/pair', { method: 'POST', body: { code: '482913' } });
  expect(paired.status).toBe(200);
  const { token } = (await paired.json()) as { token: string };
  const status = await ask('/status', { token });
  expect(await status.json()).toEqual({
    printer: 'Simulated printer',
    drawer: 'Simulated drawer',
    scale: 'Simulated scale',
  });
  const printed = await ask('/print', {
    method: 'POST',
    token,
    body: {
      lines: [{ text: 'Padma Kitchen', center: true }, { text: 'Total 160.00' }],
      kick: true,
    },
  });
  expect(printed.status).toBe(200);
  expect(printer.printed).toHaveLength(1);
  expect(Buffer.from(printer.printed[0] as Uint8Array).includes(Buffer.from('Total 160.00'))).toBe(
    true,
  );
  expect(
    (await ask('/print', { method: 'POST', token, body: { lines: [{ text: 'x'.repeat(65) }] } }))
      .status,
  ).toBe(400);
  expect((await ask('/drawer', { method: 'POST', token })).status).toBe(200);
  expect(drawer.opened).toBe(1);
  expect(await (await ask('/weight', { token })).json()).toEqual({
    unstable: 'Nothing on the scale.',
  });
  scale.set({ kg: '1.250' });
  expect(await (await ask('/weight', { token })).json()).toEqual({ kg: '1.250' });
});

test('too many wrong codes lock pairing until the bridge starts again', async () => {
  for (let n = 0; n < 2; n += 1)
    expect((await ask('/pair', { method: 'POST', body: { code: '111111' } })).status).toBe(401);
  // Three wrong in all: even the right code is refused now.
  expect((await ask('/pair', { method: 'POST', body: { code: '482913' } })).status).toBe(423);
});

test('with a token file a register stays paired when the bridge starts again, until it unpairs', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'bridge-'));
  const tokenFile = join(dir, 'nested', 'bridge.json');
  const start = () =>
    startBridge({
      devices: { drawer },
      origins: [ORIGIN],
      port: 0,
      pairingCode: '424242',
      tokenFile,
    });
  const call = (b: Bridge, path: string, token: string, method = 'GET') =>
    fetch(`${b.url}${path}`, {
      method,
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
    });
  try {
    const first = await start();
    const paired = await fetch(`${first.url}/pair`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: '424242' }),
    });
    const { token } = (await paired.json()) as { token: string };
    await first.close();
    // Only the token's hash is kept.
    const saved = await readFile(tokenFile, 'utf8');
    expect(saved).not.toContain(token);
    expect(JSON.parse(saved).tokens).toHaveLength(1);
    const second = await start();
    expect((await call(second, '/status', token)).status).toBe(200);
    expect((await call(second, '/unpair', token, 'POST')).status).toBe(200);
    expect((await call(second, '/status', token)).status).toBe(401);
    await second.close();
    const third = await start();
    expect((await call(third, '/status', token)).status).toBe(401);
    await third.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
