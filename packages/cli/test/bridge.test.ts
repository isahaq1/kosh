/**
 * `shutro-erp bridge` (RFC 0041 item 10, part 3): started with simulated devices it says where it listens and the
 * code to pair with, answers the page it was told, and stops when asked; without an origin it says what is missing.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { runBridge } from '../src/bridge.js';

test('the bridge starts, shows its pairing code, answers the register’s page, and stops', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-cli-'));
  const out: string[] = [];
  let stop: () => void = () => undefined;
  const until = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const running = runBridge(
    [
      '--origin',
      'https://erp.example.com',
      '--port',
      '18790',
      '--simulate',
      '--tokens',
      join(dir, 'tokens.json'),
    ],
    (text) => out.push(text),
    '.',
    until,
  );
  await expect.poll(() => out.join('').includes('Pairing code:')).toBe(true);
  const text = out.join('');
  expect(text).toContain('Device bridge on http://127.0.0.1:18790, for https://erp.example.com');
  expect(text).toContain('printer: Simulated printer');
  const code = /Pairing code: (\d{6})/.exec(text)?.[1] ?? '';
  const paired = await fetch('http://127.0.0.1:18790/pair', {
    method: 'POST',
    headers: { origin: 'https://erp.example.com', 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  expect(paired.status).toBe(200);
  stop();
  expect(await running).toBe(0);
  expect(out.join('')).toContain('Device bridge stopped.');
  await rm(dir, { recursive: true, force: true });
});

test('without the register’s address, or with a printer it cannot read, it says so', async () => {
  const saved = process.env['KOSH_BASE_URL'];
  delete process.env['KOSH_BASE_URL'];
  const out: string[] = [];
  expect(await runBridge([], (t) => out.push(t), '.', Promise.resolve())).toBe(2);
  expect(out.join('')).toContain('--origin');
  await expect(
    runBridge(
      ['--origin', 'https://erp.example.com', '--printer', 'usb:1'],
      () => undefined,
      '.',
      Promise.resolve(),
    ),
  ).rejects.toThrow('tcp://host:port');
  if (saved !== undefined) process.env['KOSH_BASE_URL'] = saved;
});
