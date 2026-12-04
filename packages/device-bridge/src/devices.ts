/**
 * The devices behind the bridge (RFC 0041 item 10, part 3): a receipt printer, a cash drawer, a scale — each a
 * driver with a **simulated** twin for tests and development. A network receipt printer (raw TCP, port 9100) is
 * real; scales on a serial port need a serial library and a scale to certify against (RFC 0034 step 2), so only
 * the simulated one is here yet.
 */
import { connect } from 'node:net';
import { DRAWER_KICK } from './escpos.js';

export interface Printer {
  readonly name: string;
  /** Sends raw ESC/POS bytes. */
  write(bytes: Uint8Array): Promise<void>;
}

export interface Drawer {
  readonly name: string;
  open(): Promise<void>;
}

/** A stable weight in kilograms, or why there is none (moving, below zero, over the scale's range). */
export type Reading = { readonly kg: string } | { readonly unstable: string };

export interface Scale {
  readonly name: string;
  read(): Promise<Reading>;
}

export interface Devices {
  readonly printer?: Printer;
  readonly drawer?: Drawer;
  readonly scale?: Scale;
}

/** A receipt printer on the network: the bytes sent to its raw port, the connection closed after. */
export function networkPrinter(host: string, port = 9100, timeoutMs = 5000): Printer {
  return {
    name: `Network printer ${host}:${port}`,
    write: (bytes) =>
      new Promise<void>((resolve, reject) => {
        const socket = connect({ host, port });
        const fail = (error: Error) => {
          socket.destroy();
          reject(error);
        };
        socket.setTimeout(timeoutMs, () =>
          fail(new Error(`The printer at ${host}:${port} did not answer.`)),
        );
        socket.once('error', fail);
        socket.once('connect', () => {
          socket.end(Buffer.from(bytes), () => resolve());
        });
      }),
  };
}

/** The drawer on a printer's drawer port: opened by the printer's pulse. */
export function printerDrawer(printer: Printer): Drawer {
  return {
    name: `Drawer of ${printer.name}`,
    open: () => printer.write(Uint8Array.from(DRAWER_KICK)),
  };
}

/** A printer that keeps what it is sent. */
export interface SimulatedPrinter extends Printer {
  readonly printed: Uint8Array[];
}

export function simulatedPrinter(): SimulatedPrinter {
  const printed: Uint8Array[] = [];
  return {
    name: 'Simulated printer',
    printed,
    async write(bytes) {
      printed.push(bytes);
    },
  };
}

/** A drawer that counts its openings. */
export interface SimulatedDrawer extends Drawer {
  readonly opened: number;
}

export function simulatedDrawer(): SimulatedDrawer {
  let opened = 0;
  return {
    name: 'Simulated drawer',
    get opened() {
      return opened;
    },
    async open() {
      opened += 1;
    },
  };
}

/** A scale whose weight a test or a developer sets; unsteady until set. */
export interface SimulatedScale extends Scale {
  set(reading: Reading): void;
}

export function simulatedScale(): SimulatedScale {
  let reading: Reading = { unstable: 'Nothing on the scale.' };
  return {
    name: 'Simulated scale',
    set(next) {
      reading = next;
    },
    async read() {
      return reading;
    },
  };
}
