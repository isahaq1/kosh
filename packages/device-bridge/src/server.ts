/**
 * The device bridge's local server (RFC 0041 item 10, part 3): on the till's computer, listening on 127.0.0.1 only.
 * The register's page reaches it from the browser: only the origins it is told (the Shutro ERP server's address)
 * are answered, and only after **pairing** — the code the bridge shows when it starts, typed once at the register,
 * gives that browser a token; a few wrong codes lock pairing until the bridge is started again. With a token file,
 * the tokens' SHA-256 hashes are kept there, so a register stays paired when the bridge starts again.
 *
 * - `POST /pair`    `{ code }` → `{ token }`
 * - `POST /unpair`  this register's token forgotten
 * - `GET  /status`  the devices there
 * - `POST /print`   `{ lines: [{ text, bold?, center? }], cut?, kick? }` a receipt (and the drawer, for cash)
 * - `POST /drawer`  the cash drawer opened
 * - `GET  /weight`  `{ kg }` a stable weight, or `{ unstable }` why there is none
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import type { Devices } from './devices.js';
import { encodeReceipt, type ReceiptLine } from './escpos.js';

export interface BridgeOptions {
  readonly devices: Devices;
  /** The pages allowed to call the bridge: the server's own address, `https://erp.example.com`. */
  readonly origins: readonly string[];
  /** 0 picks a free port (tests). */
  readonly port?: number;
  /** A fixed code (tests); a random six-digit one otherwise. */
  readonly pairingCode?: string;
  /** Wrong codes before pairing is locked. */
  readonly attempts?: number;
  /** Where the paired registers' token hashes are kept across restarts; in memory only without it. */
  readonly tokenFile?: string;
}

export interface Bridge {
  readonly url: string;
  readonly pairingCode: string;
  close(): Promise<void>;
}

const MAX_BODY = 64 * 1024;

const sameText = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('too large');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? {} : JSON.parse(text);
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The token hashes a token file keeps; none when there is no file yet. */
async function savedTokens(file: string | undefined): Promise<string[]> {
  if (file === undefined) return [];
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as { tokens?: unknown };
    return Array.isArray(saved.tokens)
      ? saved.tokens.filter((t): t is string => typeof t === 'string' && /^[0-9a-f]{64}$/.test(t))
      : [];
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return [];
    throw e;
  }
}

/** Lines as a receipt has them: text up to 64 characters, at most 200 lines. */
function linesOf(value: unknown): ReceiptLine[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) return null;
  const out: ReceiptLine[] = [];
  for (const raw of value) {
    const l = (raw ?? {}) as { text?: unknown; bold?: unknown; center?: unknown };
    if (typeof l.text !== 'string' || l.text.length > 64) return null;
    out.push({ text: l.text, bold: l.bold === true, center: l.center === true });
  }
  return out;
}

/** Starts the bridge; resolves once it listens. */
export async function startBridge(options: BridgeOptions): Promise<Bridge> {
  const pairingCode = options.pairingCode ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
  // The tokens' SHA-256 hashes: a token file read by somebody else pairs nobody.
  const tokens = new Set<string>(await savedTokens(options.tokenFile));
  const save = async (): Promise<void> => {
    if (options.tokenFile === undefined) return;
    await mkdir(dirname(options.tokenFile), { recursive: true });
    await writeFile(options.tokenFile, JSON.stringify({ tokens: [...tokens] }), { mode: 0o600 });
  };
  let wrong = 0;
  const allowedWrong = options.attempts ?? 5;
  const origins = new Set(options.origins.map((o) => o.replace(/\/+$/, '')));
  const { printer, drawer, scale } = options.devices;

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent)
        send(response, 500, { error: 'The bridge failed; see its window.' });
    });
  });

  const send = (response: ServerResponse, status: number, body: unknown, origin?: string) => {
    response.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...(origin === undefined ? {} : { 'access-control-allow-origin': origin, vary: 'Origin' }),
    });
    response.end(JSON.stringify(body));
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = String(request.headers.origin ?? '');
    // Only the pages it was told: a page from anywhere else gets nothing it can read.
    if (!origins.has(origin))
      return send(response, 403, { error: 'This page may not use the bridge.' });
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': 'authorization, content-type',
        // A page on the network calling the till's own computer (Private Network Access).
        'access-control-allow-private-network': 'true',
        'access-control-max-age': '600',
        vary: 'Origin',
      });
      response.end();
      return;
    }
    const path = new URL(request.url ?? '/', 'http://bridge').pathname;
    let body: unknown = {};
    if (request.method === 'POST') {
      try {
        body = await bodyOf(request);
      } catch {
        return send(response, 400, { error: 'The request is not JSON the bridge reads.' }, origin);
      }
    }
    if (path === '/pair' && request.method === 'POST') {
      if (wrong >= allowedWrong)
        return send(
          response,
          423,
          { error: 'Too many wrong codes: start the bridge again.' },
          origin,
        );
      const code = String((body as { code?: unknown }).code ?? '');
      if (!sameText(code, pairingCode)) {
        wrong += 1;
        return send(response, 401, { error: 'That is not the code the bridge shows.' }, origin);
      }
      const token = randomBytes(24).toString('base64url');
      tokens.add(hashOf(token));
      await save();
      return send(response, 200, { token }, origin);
    }
    const bearer = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const hash = hashOf(bearer);
    if (bearer === '' || ![...tokens].some((t) => sameText(t, hash)))
      return send(response, 401, { error: 'Pair this register with the bridge first.' }, origin);
    if (path === '/unpair' && request.method === 'POST') {
      tokens.delete(hash);
      await save();
      return send(response, 200, { unpaired: true }, origin);
    }
    if (path === '/status' && request.method === 'GET')
      return send(
        response,
        200,
        {
          printer: printer?.name ?? null,
          drawer: drawer?.name ?? null,
          scale: scale?.name ?? null,
        },
        origin,
      );
    if (path === '/print' && request.method === 'POST') {
      if (printer === undefined)
        return send(response, 409, { error: 'No printer is set up.' }, origin);
      const b = body as { lines?: unknown; cut?: unknown; kick?: unknown };
      const lines = linesOf(b.lines);
      if (lines === null)
        return send(response, 400, { error: 'lines: 1 to 200, each up to 64 characters.' }, origin);
      await printer.write(encodeReceipt({ lines, cut: b.cut !== false, kick: b.kick === true }));
      return send(response, 200, { printed: lines.length }, origin);
    }
    if (path === '/drawer' && request.method === 'POST') {
      if (drawer === undefined)
        return send(response, 409, { error: 'No drawer is set up.' }, origin);
      await drawer.open();
      return send(response, 200, { opened: true }, origin);
    }
    if (path === '/weight' && request.method === 'GET') {
      if (scale === undefined) return send(response, 409, { error: 'No scale is set up.' }, origin);
      return send(response, 200, await scale.read(), origin);
    }
    return send(response, 404, { error: 'The bridge has no such request.' }, origin);
  }

  await new Promise<void>((resolve) => server.listen(options.port ?? 8790, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    pairingCode,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
