/**
 * @packageDocumentation
 * `@kosh/device-bridge` (RFC 0041 item 10, part 3): the small local program the register talks to for its
 * hardware — a receipt printer, a cash drawer, a scale — instead of a box to buy. `npx shutro-erp bridge` starts it.
 */
export {
  type Devices,
  type Drawer,
  networkPrinter,
  type Printer,
  printerDrawer,
  type Reading,
  type Scale,
  type SimulatedDrawer,
  type SimulatedPrinter,
  type SimulatedScale,
  simulatedDrawer,
  simulatedPrinter,
  simulatedScale,
} from './devices.js';
export { asciiOf, DRAWER_KICK, encodeReceipt, type Receipt, type ReceiptLine } from './escpos.js';
export { type Bridge, type BridgeOptions, startBridge } from './server.js';
