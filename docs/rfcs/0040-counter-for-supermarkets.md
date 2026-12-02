# RFC 0040 — A Counter for supermarkets: scan-first, keyboard-fast, touch-easy

Status: **accepted 2026-11-30, complete 2026-11-30** (the owner asked for the point-of-sale screen to be "the most advanced, the most
modern and the easiest to use — a super shop can use it")

## 1. Why

The Counter (RFC 0021) sells well at a small shop: tiles with pictures, split payments, refunds, offline sales,
receipts, loyalty, QR and card payments. A **super shop** works differently:

- **Most items are scanned, not tapped.** A trolley of 40 items goes through in a minute; the screen is the cart,
  not a grid of pictures. Loose goods (rice, vegetables, fish) are weighed and come as **weight barcodes** from the
  scale, or are picked from a few quick keys.
- **The cashier never takes their hands off the scanner and the keyboard.** Every action has a key; nothing needs
  the mouse.
- **The queue does not wait.** A customer who forgot something has their sale **held** while the next one is rung
  up; a price check does not touch the sale; cash change is worked out with one key per note.
- **The customer watches.** A second screen facing them shows each item, the savings and the total.
- **The manager is called rarely, and safely.** A price override, a line discount or a void needs a manager's PIN,
  recorded; the shift ends with an X report (mid-day) and a Z report (the close) that add up.

Odoo's Point of Sale does much of this, but weight barcodes need configuration nomenclatures, holding a sale is
a separate "orders" screen, and the customer display needs an IoT box. Here they come with the Counter.

## 2. The screen

```
┌──────────────────────────────────────────────────────────────┬───────────────────────────────┐
│ ▸ Scan or search…  [ 3 × ]                    Shop · Session │  Customer: Rina (01711…) Gold │
├──────────────────────────────────────────────────────────────┤───────────────────────────────┤
│ #  Item                         Qty      Price      Amount   │  Items            23          │
│ 21 Miniket rice 5 kg            2        420.00     840.00   │  Subtotal      4,215.00       │
│ 22 Tomato (0.742 kg)            0.742    120.00      89.04   │  Savings         -185.00      │
│ 23 Pran mango juice 1 l    ▶    3        110.00     330.00   │  VAT incl.        549.78      │
│                                                              │ ┌───────────────────────────┐ │
│                                                              │ │  TOTAL    4,030.00 ৳      │ │
│                                                              │ └───────────────────────────┘ │
│                                                              │  [F9  Pay]                    │
├──────────────────────────────────────────────────────────────┤  [F8  Hold]   [F7 Recall (2)] │
│ Quick keys: [Potato] [Onion] [Egg ×12] [Bag] … (F3 Browse)   │  [F2 Customer] [F6 Price chk] │
└──────────────────────────────────────────────────────────────┴───────────────────────────────┘
```

- **The cart is the screen**: large rows, the last item highlighted and scrolled to, quantities and amounts in
  tabular figures, the running count of items. Phones and narrow tablets stack the panes (cart, then totals, then
  the pay button as a fixed bar).
- **The scan box always has the focus**, and gets it back after every action. What it takes:
  - a product barcode → added; scanning the same item again adds one to its line (not a new line);
  - a **weight or price barcode** (EAN-13 starting with the shop's prefix, 20–29 by default: item code, then the
    weight in grams or the price) → the item with that weight or price;
  - `3*` then a scan → three of it; `*0.5` → the selected line's quantity to 0.5;
  - a receipt's number → that sale, to print again or to return (as today);
  - a customer's card number or phone → the customer (as today);
  - text → search, with the results under the box; Enter adds the first.
- **Quick keys** — the shop's favourite loose items and bags, configured per shop with a colour — under the cart;
  **Browse** (F3) opens the category grid with pictures, as today, for what has no barcode.
- **Totals** on the right in a large, high-contrast block; the savings (promotions, loyalty) shown separately so
  the customer sees them.

## 3. Keys (shown on the buttons, listed with `?`)

| Key | Does |
| --- | --- |
| Enter | Add what is in the scan box |
| ↑ / ↓ | Select a line |
| + / − | One more / one less of the selected line |
| Delete | Remove the selected line (a manager's PIN once the sale has a held or quoted state) |
| F2 | Customer: phone, card or email |
| F3 | Browse categories |
| F4 | Quantity of the selected line |
| F5 | Price or discount of the selected line — a manager's PIN, recorded with the reason |
| F6 | Price check: scan an item to see its price, nothing added |
| F7 | Hold this sale and start the next |
| Shift+F7 | Recall a held sale (the count shown) |
| F9 | Pay |
| F10 | Cash in / out of the drawer (float, a supplier paid from the till), with the reason |
| Esc | Back, close, cancel what is open |
| In the payment screen | **E** exact cash · **1–9** the shop's notes · **C** card · **M** mobile wallet (bKash / Nagad QR) · **Enter** finish |

Every key has a button as well: the screen works with a mouse, a touch screen, or only a keyboard and a scanner.

## 4. Payment, change and the receipt

- One screen: the amount due very large; methods as large buttons; **notes** add up the cash tendered; the
  **change** in large green figures; several methods on one sale as today.
- **Finish** prints the receipt by itself (80 mm thermal layout, the shop's choice: off, ask, always), opens the
  cash drawer (an ESC/POS pulse in the print job), shows the change on the customer display, and is ready for the
  next scan in under a second.
- The receipt keeps what exists (the Mushak 6.3 receipt where the shop issues them, email and text).

## 5. The customer display

A second browser window — `/counter/display/<session>` on any screen facing the customer (a cheap monitor, a
tablet) — follows the register through the realtime gateway already there: each item as it is scanned, the
savings, the total, during payment the amount due and the change, and the QR to pay by bKash / Nagad / card.
Idle, it shows the shop's message or offers. No IoT box.

## 6. Held sales, returns, and the manager

- **Hold** keeps the cart on the device (and on the server when online, so another register of the same session
  may recall it); held sales older than the session are kept for the next.
- **Returns**: a receipt scanned → its lines; take back some or all (today: the whole sale), each with a reason,
  paid back in the method it was paid with or in cash.
- **Manager PIN**: a manager of the shop sets a 4–6 digit PIN (hashed, server-checked, three tries then a pause).
  Price overrides, discounts beyond the cashier's limit, voids after a hold, cash out of the drawer and refunds
  ask for it; each is recorded on the sale and in the session with who allowed it.

## 7. The shift: X and Z reports

- **X report** at any time: sales, returns, by method, the cash expected, the cash moves — nothing closed.
- **Z report** at the close (today's close, extended): the count of notes, the difference, the same figures, the
  sale numbers from first to last; printed on the thermal printer and kept as a PDF on the session.

## 8. Speed and scale (a super shop has 20 000 items and four registers)

- The catalogue is cached on the device (IndexedDB) with its barcodes and prices, refreshed by changes, so a scan
  is matched in milliseconds and the register works offline (sales queue as today).
- Nothing is re-rendered per keystroke but the scan box: each cart line is drawn by a memoized row (decided
  2026-12-01 instead of virtualizing, which would take lines out of the page for screen readers and the keyboard).
- Budgets measured in E2E: a scan to its line on screen < 50 ms; Pay to ready for the next sale < 1 s;
  a 20 000-item catalogue loads in < 2 s.

## 9. Not in this RFC

- Scales and printers through a local driver (an IoT bridge) — weight barcodes from the shop's scale cover most
  supermarkets; a direct scale connection is a later step.
- Self-checkout kiosks.
- The restaurant (floors, tables, kitchen screen) — RFC 0038 #9.

## 10. Steps

1. **The register screen**: the two-pane layout, the scan box with quantities and same-item merging, keys F2–F9,
   quick keys per shop, browse as a dialog; light and dark, English and Bangla, phone widths. E2E for a scan-only
   sale and a keyboard-only sale.
2. **Weight and price barcodes**: the shop's prefix and layout, tested with real EAN-13 checksums.
3. **Payment screen**: notes, exact cash, change, auto-print and the drawer pulse, 80 mm receipt layout.
4. **Held sales and price check**; the customer display window through realtime.
5. **Manager PIN**, price overrides and line discounts with their reasons; cash in / out of the drawer.
6. **Partial returns**; X and Z reports.
7. **Speed**: the cached catalogue, virtualization, the budgets in E2E with a 20 000-item shop.

Each step ends with typecheck, lint, the tests (permission tests for the PIN and the drawer moves) and the browser
suites, and a commit.

## Implementation notes — step 1, the register screen (2026-11-30)

- **As built** (`modules/pos/src/web/Register.tsx`): the sale as a table of large lines (number, item, quantity
  with − and +, price, amount, remove), the selected line highlighted — the last item added, or the one chosen with
  the arrows or a tap —; on the right the customer, then items, subtotal, what promotions and cards take off, the
  savings, the VAT (inside the prices or added) and the total in a large block, Pay (F9) as a large button with
  the keys listed under it; categories with pictures in a **Browse** dialog (F3), a family's variants in their
  chooser as before.
- **The scan box** (a combobox with its matches under it, arrows and Enter) keeps the focus — given back after
  every action and after a dialog closes (a dialog gives the focus back to what had it, so the register takes it
  a moment later). An exact barcode or code adds at once; `3*` is kept as the next item's quantity (shown in the
  box); `*0.5` sets the selected line; words show the matches; a receipt's number finds its sale.
- **Keys**: F2 customer, F3 browse, F4 quantity, F9 pay; ↑ ↓, + −, Delete and Esc in the scan box while it is
  empty. The payment dialog is a form: Enter confirms when the cash covers the sale.
- **Quick keys**: `pos.shop.quickKeys` (products), on the shop's form, sent with `/api/v1/counter/shops`.
- **Found on the way**: the shell already takes **F8** (the notifications); holding a sale (step 4) gets another
  key.
- **Tests**: the server sends a shop's quick keys; E2E — the existing sale, customer, gift card and provider
  payments on the new screen, Browse with F3, and a sale rung up with the keyboard only (`2*` before an item, the
  same item again, + and −, `*1`, F9, Enter, the focus back in the scan box).
- **Next**: weight and price barcodes (step 2).

## Implementation notes — step 2, weight and price barcodes (2026-11-30)

- **As built**: `modules/pos/src/barcodes.ts`, shared by the register and the tests — the EAN-13 check digit,
  `readScaleBarcode` (prefix, item, weight in grams or price in poisha), `codeMatches` (the item is the product whose
  code has the same number: P00012 ↔ 00012), `scaleBarcode` to make one. The shop's `weightPrefix` (21),
  `pricePrefix` (22) and `scaleItemDigits` (5), refused when a prefix is not 20–29, both are the same, or the item
  is not 4 to 6 digits; sent to the register with the shop.
- **At the register**: a label adds its item with the weight as the quantity, or with the quantity a price label
  comes to (to three decimals: a label made by the scale from the weight gives the weight back); a second bag of
  the same item adds to its line; a label naming no product says so and adds nothing. Anything else in the box is
  read as before.
- **Tests**: real EAN-13 check digits, labels read and refused (a product's own barcode, a wrong check digit,
  another prefix, nothing weighed); the shop's scale settings sent and checked; E2E: a weight label scanned at the
  register, a label of an unknown item refused.
- **Next**: the payment screen — notes, exact cash, the change, printing and the drawer (step 3).

## Implementation notes — step 3, the payment screen (2026-11-30)

- **As built**: the dialog shows what is due, what was handed over and the change in large type, the change green
  and announced; *Exact* and the shop's notes as buttons under the cash method, the cursor back in the cash box
  after a tap so Enter confirms. Keys: E exact, 1–9 the notes (outside a box), C / M the rest to the card / mobile
  method. F12 was planned for Exact and dropped: browsers keep it for their developer tools. The shop's
  `cashNotes` (amounts above zero separated by commas, refused otherwise) and `receiptPrinting` (`ask` /
  `always` / `off`) are sent with the shop.
- **Receipts on a roll**: `paper: 'Receipt80'` in `@kosh/views` layouts — small type, one column, no running
  header and footer; the PDF is one page 80 mm wide as tall as the body (measured in the page). The Counter's
  receipt and `l10n_bd_pos`'s Mushak 6.3 receipt use it. `always` prints through a hidden frame (the print dialog,
  or none in kiosk printing).
- **The drawer**: a browser cannot send the ESC/POS pulse; the printer driver's "open the drawer after printing"
  does it — documented in docs/modules.md rather than built.
- **Tests**: the shop's notes and printing sent, bad notes refused; the receipt's page and its PDF 80 mm wide
  (`packages/reporting/test/receipt.test.ts`); E2E: Exact, a 1,000 note, the change, Enter confirms.
- **Next**: held sales, price check and the customer display (step 4); F8 is the app's notifications key, so Hold
  takes another.

## Implementation notes — step 4, held sales, price check, the customer display (2026-11-30)

- **Keys changed**: F8 jumps to the notifications (Radix Toast), so Hold is F7 and Recall Shift+F7; the table above
  says so. F9 pressed while the sale is being priced again (after `+`, a customer) opens the payment once the new
  total is in — found by the E2E: Exact had taken the old total.
- **Held sales**: `pos.held` — the shop, the session it was held in, a name (the customer's, or *Held sale n*), the
  customer, the lines as JSON, the total, who held it and when. Shared by the shop's registers and kept across
  sessions; recalled through `POST /counter/held/:id/recall`, which deletes it before answering: two registers
  recalling at once get it once (the other 404, or 409 when both deleted at the same instant). Kept on the server
  only — holding a sale needs the network; a device copy for offline holds is left for step 7 with the catalogue.
- **Price check**: from the register's catalogue (barcode, code, name, scale labels with the label's amount);
  stock is not shown yet — the catalogue does not carry it (with step 7).
- **Customer display**: `counter.action_display?session=…`, a full-screen page. The register writes `pos.display`
  (one per session, left out of the activity log — rewritten at every scan) 300 ms after the sale settles and
  posts the same on a `BroadcastChannel` at once; the display follows the record through the realtime gateway,
  asks a register on the same device to say it again when it opens, and refetches every 10 s after a missed
  change. Only a register that opened a display writes it. The shop's *Customer display message* between sales.
- **Tests**: held sales made, refused (no lines, no quantity, an unknown product, another cashier's session, no
  name), seen by another register, recalled at once by two — served once; the display written, rewritten in place,
  refused when not an object, closed to another cashier and to people outside the Counter; E2E: hold, recall,
  price check, and a display window following the sale to *Thank you!*.
- **Next**: the manager PIN, price overrides and line discounts with their reasons, cash in / out of the drawer
  (step 5).

## Implementation notes — step 5, the manager PIN, overrides and cash in / out (2026-11-30)

- **PINs**: `pos.pin`, one per manager, a salted scrypt hash (Node's crypto), read only by the server and left out
  of the activity log; set through `PUT /counter/pin` by holders of `pos.override` (Counter managers), refused when
  one digit repeated, a run, or another manager's. The PIN names the manager: at `POST /counter/approvals` the
  server finds whose it is and checks they still hold `pos.manager` in the session's company (`groupsOf`) and are
  not the cashier. Three wrong PINs in a row (counted on the session, committed although the answer is an error)
  pause it for a minute (429).
- **Approvals**: `pos.approval` — the session, `override` or `cash_out`, the reason, the manager, the cashier,
  when; used once (on a sale or a cash move) within 15 minutes. Cashiers read their own sessions' approvals,
  managers all.
- **The sale enforces it**: before, the counter route took any `priceUnit` or `discount` it was sent. Now a price
  other than the one the server works out, or a discount beyond the shop's `cashierDiscount` (0 % by default),
  needs an `approval` on the line, or `pos.override` with a `reason`; the line keeps `approvedBy` and
  `overrideReason`. Held sales keep products and quantities only: a recalled sale asks again.
- **Cash in / out**: `pos.cash.move` with its reason (and `approvedBy` for out), in the session's expected cash.
- **Not built**: voids after a hold and refunds with the PIN — refunds already need the cashier's own open session
  or `pos.refund_any`.
- **Tests**: PINs refused and set, the hash out of reach of the API, a discount refused alone and allowed once,
  an approval for one thing not used for another, cash in and out in the expected cash, another cashier refused,
  three wrong PINs pausing even the right one; E2E: a manager sets a PIN, a cashier gets a discount (after a wrong
  PIN said with the tries left) and takes cash out.
- **Next**: partial returns, X and Z reports (step 6).

## Implementation notes — step 6, returns, X and Z reports (2026-11-30)

- **Returns**: the refund route already took `lines`; it did not subtract what earlier returns of the same sale
  took back, so an item could be refunded twice. Now each line may come back up to what was sold less what was
  returned, and a sale's lines say what was returned (`returned`). The till's *Return items*: a quantity per line,
  the reason, the method paid back in (the shop's cash by default). One reason per return, not per line.
- **X / Z**: `sessionFigures` — sales and returns (count and amount), each method's money taken and paid back net
  of the change, cash in and out, the cash expected, counted and the difference, the first and last sale number,
  the lines a manager allowed — at `GET /counter/sessions/:id/report`, as the caller (their own session, managers
  any). At the close the figures are written on the session (`salesCount`, `returnTotal`, `cashIn`, `firstSale`
  and the rest, `pos.session.total` per method) once, by the server: the `z_report` document (Receipt80) prints
  them identically ever after. Not kept as a PDF: the figures are kept, and a PDF would need file storage at the
  till. The X and Z print through a hidden frame at 80 mm.
- **Demo**: yesterday's session closed with its Z report; the demo's methods now have journals (cash, bank), which
  a session needs to close.
- **Tests**: one back then the rest, then nothing left; the X report's figures, closed to another cashier and to
  people outside the Counter; the Z figures equal the X before closing and stay on the session; E2E: three sold,
  one back with its reason, the X report, the Z report at the close.
- **Next**: speed — the cached catalogue, virtualization, budgets with a 20 000-item shop (step 7).

## Implementation notes — step 7, speed (2026-11-30)

- **Found on the way**: the catalogue stopped at 2 000 products (`limit: 2000`) — a larger shop's registers could
  not find the rest — and a shop with a price list priced each product with `priceFor`, four queries a product.
- **Prices in bulk**: `pricesFor` in Products — the products, every category's parent and the list's rules read
  once, products whose rule starts from another list priced on it together. `priceFor` is now `pricesFor` of one
  product, so there is one way to price; the price-list tests of Products, Sales, Counter and Loyalty pass as they
  were.
- **The catalogue**: every product on sale, the taxes sent once and named by id, a `version`; with `since`, only the
  products saved after it and the ids of those no longer on sale. The whole catalogue again when the shop's price
  list, a tax or a category changed, when `since` is older than a day, or for a customer's own prices (never kept).
- **On the device**: the register keeps the shop's catalogue in IndexedDB (`kvGet` / `kvSet`, now exported by
  `@kosh/ui`), shows it at once — offline too — and asks for what changed every minute; scans are found through an
  index by barcode and code.
- **Measured** (`pnpm bench counter`, 20 000 products with VAT in 20 aisles, a price list on one): the whole
  catalogue in 1.3 s (budget 2 s), 3.3 MB, 174 bytes a product; nothing changed 73 ms; ten changed 47 ms. In the
  browser (E2E): a scan's line on screen within 50 ms, timed in the page; Enter on the payment to the next sale
  ready within a second.
- **Not done**: the cart is not virtualized — a supermarket trolley is tens of lines, matches are capped at 8 and
  Browse at 200 tiles; worth it only if a sale of hundreds of lines appears. Left from earlier steps: stock in the
  price check (the catalogue does not carry it), holding a sale offline, the PIN for voids after a hold.

## Implementation notes — leftovers taken (2026-12-01)

- **Stock in the price check**: `pos_stock` serves `GET /api/v1/counter/stock?shop=&product=` — the quantity on hand
  in the shop's warehouse (its stock location and those inside it), counted as the system for anyone who may read
  the shop and the product; the price check shows it under the price. Without Stockroom the route is not there and
  nothing is said.
- **Holding offline**: a hold that fails for want of the network keeps the sale on the device (per shop), listed
  first in *Held* as *On this device* and recalled from it; once the held sales load again from the server, each
  is handed over and leaves the device. E2E with the browser offline.
- **Voids after a hold**: `POST /counter/held/:id/void` with the reason and a manager's approval for `void` (or
  the person is a manager), recorded among the session's approvals; cashiers lost the right to delete held sales
  through the API. A recall now locks the held sale's row first (`FOR UPDATE`): the second of two registers
  recalling at once waits and is refused as a conflict before anything else runs.
- **The cart at hundreds of lines (2026-12-01).** Measured first, in the browser, with a held sale of 200 lines
  recalled: a scan took 24–35 ms to show and typing in the scan box 40 ms a key against 14 ms on an empty sale — the
  whole cart was drawn again on every keystroke, which §5 said it would not be. Each line is now a memoized
  `CartRow` with one actions object made once (setters and refs only), so a keystroke draws no line and a scan only
  the one it changed: a scan in 7–15 ms, typing as fast as on an empty sale (212 ms for twelve keys against 189 ms).
  Not virtualized: every line stays in the page for screen readers, the keyboard and the browser's own search. The
  measurement is not kept as a test (it makes 200 products in the shared E2E data); the 50 ms scan budget stays.
  Found on the way: 25 products created at once through the REST API hung the E2E server (one at a time, 150 ms
  each): Shutro took each number on a second connection of the pool while holding one — fixed in Shutro (request
  #45), proved by `packages/cli/test/concurrency.integration.test.ts` (25 at once in under a second). RFC 0040's
  leftovers are done.
