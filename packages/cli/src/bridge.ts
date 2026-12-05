/**
 * `shutro-erp bridge` (RFC 0041 item 10, part 3): the device bridge on the till's computer — the receipt printer,
 * the cash drawer and the scale the register uses, reached by the register's page on 127.0.0.1. It shows the code
 * to pair the register with once, and runs until stopped (Ctrl+C).
 *
 *   shutro-erp bridge --origin https://erp.example.com --printer tcp://192.168.1.50:9100
 *   shutro-erp bridge --origin http://localhost:5173 --simulate      a printer, drawer and scale that are not there
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  type Devices,
  networkPrinter,
  printerDrawer,
  simulatedDrawer,
  simulatedPrinter,
  simulatedScale,
  startBridge,
} from '@kosh/device-bridge';

const HELP = `shutro-erp bridge — the till's printer, drawer and scale for the register

  --origin <url>      the Shutro ERP address the register is opened at (repeatable; default KOSH_BASE_URL)
  --port <n>          where the bridge listens on 127.0.0.1 (default 8790)
  --printer <where>   tcp://host:port of a network receipt printer (ESC/POS; port 9100 when left out)
  --drawer printer    the cash drawer on the printer's drawer port
  --simulate          a printer, drawer and scale that are not there: to try the register without them
  --tokens <file>     where paired registers are remembered (default ~/.shutro-erp/bridge-tokens.json)
`;

/** The printer named on the command line: a network printer by its address. */
function printerOf(where: string) {
  const match = /^tcp:\/\/([^:/]+)(?::(\d{1,5}))?\/?$/.exec(where.trim());
  if (match === null)
    throw new Error(`--printer ${where}: write tcp://host:port (a network receipt printer).`);
  return networkPrinter(match[1] as string, match[2] === undefined ? 9100 : Number(match[2]));
}

export async function runBridge(
  argv: readonly string[],
  write: (text: string) => void,
  _cwd: string,
  until: Promise<void> = new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  }),
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      origin: { type: 'string', multiple: true },
      port: { type: 'string' },
      printer: { type: 'string' },
      drawer: { type: 'string' },
      simulate: { type: 'boolean' },
      tokens: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help === true) {
    write(HELP);
    return 0;
  }
  const origins =
    values.origin ??
    (process.env['KOSH_BASE_URL'] === undefined ? [] : [process.env['KOSH_BASE_URL']]);
  if (origins.length === 0) {
    write(
      'shutro-erp bridge: say which address the register is opened at: --origin https://erp.example.com\n',
    );
    return 2;
  }
  const port = values.port === undefined ? 8790 : Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    write('shutro-erp bridge: --port is a port number.\n');
    return 2;
  }
  let devices: Devices;
  if (values.simulate === true)
    devices = { printer: simulatedPrinter(), drawer: simulatedDrawer(), scale: simulatedScale() };
  else {
    const printer = values.printer === undefined ? undefined : printerOf(values.printer);
    if (values.drawer !== undefined && values.drawer !== 'printer') {
      write(
        'shutro-erp bridge: --drawer printer is the drawer this bridge opens (on the printer’s port).\n',
      );
      return 2;
    }
    if (values.drawer === 'printer' && printer === undefined) {
      write('shutro-erp bridge: --drawer printer needs --printer.\n');
      return 2;
    }
    devices = {
      ...(printer === undefined ? {} : { printer }),
      ...(values.drawer === 'printer' && printer !== undefined
        ? { drawer: printerDrawer(printer) }
        : {}),
    };
  }
  const tokenFile = values.tokens ?? join(homedir(), '.shutro-erp', 'bridge-tokens.json');
  const bridge = await startBridge({ devices, origins, port, tokenFile });
  write(
    [
      `Device bridge on ${bridge.url}, for ${origins.join(', ')}`,
      `  printer: ${devices.printer?.name ?? 'none'}`,
      `  drawer:  ${devices.drawer?.name ?? 'none'}`,
      `  scale:   ${devices.scale?.name ?? 'none'}`,
      '',
      `Pairing code: ${bridge.pairingCode}`,
      'Type it at the register (Device bridge) — once per browser: it stays paired when the bridge starts again.',
      'Ctrl+C stops the bridge.',
      '',
    ].join('\n'),
  );
  await until;
  await bridge.close();
  write('Device bridge stopped.\n');
  return 0;
}
