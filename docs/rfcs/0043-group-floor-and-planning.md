# RFC 0043 — Inter-company documents, packages, the shop floor and Planning

Status: **accepted 2026-12-22** (proposed the same day, from the comparison with Odoo of 2026-12-22: the four gaps that matter most to a
group of companies that makes, stores and ships goods)

## 1. Why

Four things Odoo has and Shutro ERP does not, each used every day by the companies this ERP is for:

| Gap | What Odoo does | What is here today |
|---|---|---|
| **Inter-company** | A purchase order to a sister company makes its sales order (and the reverse); an invoice makes the bill | Consolidation removes inter-company balances in the group figures, but each company types the other side by hand |
| **Packages** | *Put in pack*, package types, packages moved, counted and shipped whole | Stock is by product, location and lot only; a pallet is not a thing |
| **Shop floor** | A tablet screen per work centre: start, pause, finish, instructions, quality checks | Work orders and their Gantt chart from the back-office; nobody on the floor uses them |
| **Planning** | Shifts for people on roles, projects and work centres; published, claimed, conflicts shown | Shifts and rosters in Attendance, which say when a person is expected, not what they work on |

Each part goes further than Odoo where it counts for a group in Bangladesh: groups of sister concerns trading with
each other at agreed transfer prices, garment and food factories whose floors have no desk, and labour-law limits on
hours.

## 2. Inter-company documents (`inter_company`, with Sales, Purchase and Accounting)

### 2.1 Who is who

- Each company names the **contact that stands for it** in the other companies' books, once (*Settings › Companies ›
  Inter-company*): "Padma Foods" in Padma Traders' books is the contact Padma Foods Ltd. Consolidation's *Known as*
  (RFC 0041 item 8) reads the same list, so the group's links are declared in one place.
- A document is **inter-company** when its partner is a contact that stands for another company in the same
  installation. Groups across installations are out of scope (they need a network protocol, not a rule).

### 2.2 Rules

`inter_company.rule`, per pair of companies and direction, kept by Administrators:

- **What makes what**: a confirmed purchase order makes the sister's sales order; a confirmed sales order makes the
  sister's purchase order; a posted customer invoice makes the sister's vendor bill; a posted credit note its refund.
- **As whom**: a user of the target company the rule names (a service account, never an Administrator), so the
  target's record rules, approvals and credit limits apply as they would to a person. What the rule may not do is
  refused and said on the source's chatter, never forced.
- **Draft or confirmed**: the made document is a draft by default; confirmed or posted when the rule says so and
  the target's own checks pass (approval policies, credit control, a locked period).
- **Warehouse** of the target, and **transfer pricing**: the source's price (Odoo's only choice), the target's
  price list, or *cost plus* a percentage, with the price kept on the line with the reason, as price lists do
  (RFC 0028).

### 2.3 Made once, kept in step

- Made through the outbox after the source commits, once per source document (a unique link from the source to what
  it made), retried on failure, each attempt on the source's chatter with its outcome.
- **Taxes** are the target's own: its products' taxes through its fiscal positions (RFC 0029), never copied.
- **Changes**: a source cancelled cancels a target that is still a draft; a confirmed or posted target is not
  touched — the target's people get an activity saying what changed. Lines added to a source in draft are carried
  until the target is confirmed.
- **Stock in transit**: with Stockroom, the source's delivery and the target's receipt are linked; the receipt
  proposes what was delivered with its lots and packages, and receiving more than was delivered is refused.
- **The pair view**: each inter-company document beside its twin, with what disagrees — quantities, amounts, dates —
  and a data check (RFC 0036) that every posted inter-company invoice has its bill for the same amount.
  Consolidation's eliminations then find matching pairs instead of differences.

## 3. Packages (in `stock`; labels and the Scanner in `stock_barcode`)

### 3.1 The models

- `stock.package.type`: name, barcode, inside dimensions, the empty weight, the most it may hold (weight, and
  optionally units of one product), for cartons, crates and pallets.
- `stock.package`: a number (`PACK/…`, or an **SSCC-18** when the company has a GS1 prefix), its type, where it
  is, the package it is inside (a carton on a pallet), its state (open, closed, shipped). Its weight is the contents
  plus the empty weight; a weighed weight may be entered, and a difference beyond the type's tolerance is flagged.
- `stock.quant` and `stock.lot.line` gain the package (taken from) and the result package (put into). A package is
  in one location: what it holds is where it is, enforced by a constraint, never assumed.

### 3.2 Using them

- **Put in pack** on a transfer: the lines done but not packed go into a new package of a chosen type, refused when
  over its limit. Packing by scan: the package, then each product.
- **Whole packages**: a reservation may take a package whole; moving a package moves everything in it, in one
  scan on the Scanner (RFC 0041 item 4). Unpacking empties it in place.
- **Receiving packages**: a vendor's SSCC is kept on the package received; the inter-company receipt (§2.3) proposes
  the sender's packages.
- **Counting** by package: a closed package counted by its scan, opened only when its contents are in doubt.
- **Shipping**: each package of a delivery is a parcel of its shipment (RFC 0024 step 7, `stock_delivery`) with its
  weight and label; couriers that take one parcel per booking get one booking per package.
- **Labels**: the package label with its barcode (GS1-128 for an SSCC) and its contents, printed on a 100 × 150 mm
  page, through `@kosh/reporting`'s barcodes.
- Valuation is unchanged: a package is a container, never a product, and holds no value of its own.

## 4. The shop floor (`production_floor`, with Production)

### 4.1 The screen

A page made for a tablet fixed at a work centre, and for phones:

- **Signed in once per device** by a Production manager, then **operators identified by badge or PIN** — the
  Attendance kiosk's badges and PINs (RFC 0024 step 2), checked by the server and paused after three wrong as the
  Counter's managers' PINs are (RFC 0040) — so a device is shared
  without sharing a password. Every action is recorded as the operator.
- **The queue**: the work centre's work orders by planned start, what each waits for (components short, the work
  order before it, a quality hold), large enough to use with gloves, in English and Bangla.
- **The work order**: start, pause with a reason, finish; several operators on one work order, each with their own
  time; the operation's **instructions as steps** — rich text with pictures (RFC 0034 step 7), ticked one by one
  when the operation asks for it —; quantities produced and scrapped with a reason; components consumed with their
  lots scanned; the order's quality checks (`quality_production`) done in place, a failed one holding the order as
  it does today.
- **Stopping the line**: *Raise a problem* stops the work centre with a reason; with Asset Care it opens a
  breakdown request and the downtime runs until it is solved.

### 4.2 What it gives back

- `production.workorder.time`: who, from, to, productive or the reason for a pause — the actual minutes and the
  labour cost come from these, not from a typed total.
- **OEE** per work centre and shift from the logs: availability (planned time less stops), performance (the
  operation's minutes against the time taken) and quality (good against produced), set against the work centre's
  OEE target (RFC 0031) on its page and the Production overview.
- Live through the realtime gateway: the planner's Gantt chart moves as the floor works.
- Offline for a short loss of Wi-Fi: actions kept on the device in order and sent once, each with a device
  reference, as the Scanner and the register do.

## 5. Planning (`planning`, with Workforce and Working time)

### 5.1 Shifts

- `planning.role` (a cashier, a line operator, a site engineer) with the people who may take it.
- `planning.slot`: a person, or **open** for anyone with the role; the role; from and to in the company's time
  zone; what it is for — a project or task (with Projects), a work centre (with Production), a shop (with the
  Counter) —; a note. Drafts are seen by planners only.
- **Templates** (morning, evening, night) and **repeating** slots on Agenda's rules (RFC 0034 step 6); *Copy last
  week*.
- **The board**: by person, role, project or work centre, a week or a month, with each person's planned hours against
  what their contract and working calendar expect.

### 5.2 Checked by the server

On save, and again on publish, each slot is checked against:

- approved leave, half days, tours and home-office days (Workforce, RFC 0039), public holidays and personal days off
  (Working time);
- the person's other slots (no overlap) and the role (the person may take it);
- **hours limits** as data per company, with Bangladesh's defaults to verify: hours in a day and a week, overtime
  within its cap, rest between two shifts, a weekly day off.

A planner sees every conflict in words before publishing; one that breaks a limit is refused unless the company
lets a Planning manager override it with a reason.

### 5.3 Published

- *Publish* sends each person their week once (in-app and email, in their language), and their shifts appear in
  *My schedule* and in Agenda.
- **Open shifts** are claimed by people with the role, first come under a lock, within the same checks.
- **Swaps** go through Attendance's swap request (RFC 0039): asked, accepted by the colleague, approved.
- **Attendance follows**: with `planning_attendance`, a published slot is the shift expected that day — it takes
  the place of the roster for that day — so lateness, overtime and absence are counted against what was planned.
- **Projects follow**: with `planning_project`, planned hours per project and person sit beside the allocation
  (RFC 0026) and the timesheets.
- **At scale**: published in the background in batches, read in sets, measured at 30 000 people (RFC 0039's
  standard), with `pnpm bench planning`.

## 6. Steps

1. **Inter-company**: who is who, the rules, purchase ↔ sale and invoice → bill made once as the rule's user, the
   pair view and the data check; then the stock link and transfer pricing.
2. **Packages**: types and packages, Put in pack, whole-package moves and reservations, labels; then the Scanner,
   counts, shipping with parcels, SSCC.
3. **Shop floor**: the screen with badges and PINs, the queue, start / pause / finish with time logs, steps,
   produced and scrapped; then quality checks in place, Raise a problem, OEE, offline.
4. **Planning**: roles, slots, templates, the board, the checks, publishing and My schedule; then open shifts,
   swaps, `planning_attendance`, `planning_project`, the benchmark at 30 000 people.

Each step with its tests on PostgreSQL, permission tests, E2E, demo data, Bangla and the module standard.

## 7. Open questions

1. **Inter-company**: should a made document be a draft by default (recommended: a person in the target company
   confirms it until the group trusts the rule), or confirmed when the rule says so from the start?
2. **Who is who**: the company's contacts declared once by Inter-company and read by Consolidation (recommended),
   or kept in Consolidation and read by Inter-company?
3. **Packages**: does the company print **SSCC** labels with a GS1 prefix of its own now, or only internal package
   numbers until a customer asks for SSCC?
4. **Shop floor**: operators by **badge or PIN** on a shared tablet (recommended), or each operator signed in on
   their own phone?
5. **Planning and Attendance**: should a published slot take the place of the roster for its day (recommended), or
   should rosters stay the only expected shift with Planning for project work only?
6. **Order**: inter-company first, as listed, or packages first as the smallest step that the other parts use?

## Decisions (2026-12-22)

1. **Drafts**: a made document is a draft for a person of the receiving company to confirm; a rule may be switched
   to confirmed later, the target's own checks still applying.
2. **Who is who** is declared once by Inter-company and read by Consolidation (the recommendation, not asked; to
   revisit if the group prefers otherwise).
3. **Internal package numbers first** (`PACK/…` with a barcode); SSCC-18 when the company has a GS1 prefix and a
   customer asks for it, without changing the models.
4. **Operators by badge or PIN** on a shared tablet (the recommendation, not asked; to revisit likewise).
5. **Planning leads**: a published slot is the shift expected that day in Attendance; rosters apply on days without
   one.
6. **Order**: inter-company first, then packages, the shop floor and Planning.

## Implementation notes (2026-12-22): step 1 part 1 — orders between sister companies

- `@kosh/inter_company` (with Sales and Purchase): *Known as* on each company (`res.company.knownAs`, kept under
  *Inter-company › Companies* by Administrators), `inter_company.rule` per company, sister company and direction
  (purchase → sale, sale → purchase), kept by Inter-company managers in their own company, and `inter_company.link`,
  one per source document — unique on the source, so a document makes its sister once however often its event is
  delivered.
- Four outbox subscribers: a confirmed purchase or sales order whose partner is a contact the sister company is
  *known as* makes the sister's sales or purchase order. It is made in one transaction **as the rule's user** in the
  sister company — that user's groups there, its record rules, its price permissions —, with the sister's contact
  for the source company, the source's number as the customer's or vendor's reference, the source's price less its
  discount when the rule says *the sender's price* (else the sister's price list through the form's onchange), and
  the products' taxes of the sister company, never copied. A draft by default (decision 1); with *Confirm what it
  makes*, submitted and confirmed as that user, left a draft with the reason when the sister's own checks refuse.
- Nothing is forced: a missing contact on the other side, a user who may not act there or any error becomes a link
  *Not made* with its message and a note on the source's chatter. A document made by a link makes nothing back.
- `purchase.order.cancelled` (new in Purchase) and `sale.order.cancelled` cancel a made document still in draft or
  sent, as the rule's user; a confirmed one is left alone with a note on it saying what happened.
- Purchase now announces its cancellation; the Phone app's icon (missing from the icon map) is fixed on the way.
- Left for part 2: invoices → bills, the pair view and its data check, cost-plus pricing, the stock link, a retry
  of a link *Not made*, and Consolidation reading *Known as*.

## Implementation notes (2026-12-22): step 1 part 2 — invoices, the two sides, retries, cost plus

- A rule *A customer invoice makes the vendor bill*: a posted customer invoice makes the sister's vendor bill and a
  posted credit note its vendor credit note, at the invoice's prices (it owes what was invoiced), with the
  sister's purchase taxes, its purchases journal and the invoice's number as the reference; a draft unless the rule
  confirms, then posted by the rule's user when the sister's checks allow. Accounts are found when it is posted.
  Inter-company now depends on Accounting. Invoices are reversed, never cancelled, so no cancellation follows.
- **The two sides** on every link (computed when read, in one query): each side's status and untaxed amount —
  untaxed, because the taxes are each company's own — and whether they agree, differ, wait for the other side or
  are gone there. The data check *Each inter-company invoice has its bill, for the same amount* (RFC 0036) lists a
  posted invoice whose bill was posted for another amount, cancelled or deleted.
- **Retry**: `POST /api/v1/inter_company/links/:id/retry` for Inter-company managers takes a link *Not made* of one
  of their companies in a transaction of its own — two retries never make two documents — and makes the sister
  document as the first attempt did, recording the outcome again.
- **Cost plus a margin**: a rule may price at each product's cost raised by its margin (not negative); a line
  without a product keeps its price.
- *Known as* moved onto the company in Accounting (`res.company.knownAs`), the one dependency the two apps share:
  Inter-company makes documents for those contacts and Consolidation, when a member names none of its own,
  eliminates the same ones (decision 2, without a bridge module).
- Left: the stock link (the receipt proposing what was delivered, with lots and packages — with packages, step 2)
  and a Retry button on the link's form (buttons run transitions; the link has
  none).

## Implementation notes (2026-12-22): step 2 part 1 — package types, packages, Put in pack

- In Stockroom: `stock.package.type` (empty weight, most weight and units, inside dimensions; archivable, kept by
  Stockroom managers, with an import template) and `stock.package` (`PACK/0000001` from a sequence that never
  resets, type, location, the package it is inside, contents as its stock lines, the contents' weight and the
  package's, the weighed weight, open / closed / shipped with `stock.package.closed`, chatter, the 100 × 150 mm
  label with its number as a barcode).
- `stock.quant.package`: a stock line is loose or in one package — one line per product (and lot) per package —, and
  a package is in one location, checked from both sides (a stock line in a package is where the package is; a
  package holding stock is not moved away from it).
- *Put in pack* (`pack` on a confirmed transfer) puts the lines done and not packed into a new package of the
  transfer's *Pack into* type (`stock.move.resultPackage`), refused beyond the type's weight or units. Validation
  carries the package: the stock lands in it, the package is placed where the transfer lands — shipped when that is
  not one of the company's locations —, and a package's stock line emptied by a move is removed so that the package
  moves on without it. *Unpack* merges the contents into the loose stock where they stand, their reservations with
  them.
- Valuation, counts, scrap, reservations and the data checks are unchanged: every other app sums stock lines.
- Next part: whole-package moves and reservations (a package taken whole), receiving the sender's packages
  (inter-company), counting by package, packages as a delivery's parcels, packing by scan on the Scanner, packages
  inside packages put together, SSCC.

## Implementation notes (2026-12-22): step 2 part 2 — whole packages and parcels

- *Add package* (`carry` on a draft transfer, the package in `packageToAdd`) makes one line per stock line of the
  package with `restrictPackage` — reservations take from that package only — and `resultPackage` the same package,
  so validation moves the package whole; refused for a package elsewhere, shipped or empty. Moving part of a package
  while keeping it is refused by the package's one-place check.
- A package's location is written by the server alone (`groups: { write: ['base.admin'] }`): a manager's PATCH is
  refused.
- `stock_delivery`: a delivery packed into packages becomes one shipment per package (`delivery.shipment.package`)
  with the package's weight, the cash on delivery on the first parcel; loose lines are one more parcel; drafted once.
- Next: counting by package, the inter-company receipt proposing the sender's packages (the stock link), packing by
  scan on the Scanner, SSCC.

## Implementation notes (2026-12-22): step 2 part 3 — counting by package

- Count lines carry the package (one line per product, lot and package); a count lists the loose stock and each
  package apart, each with what is expected there (`onHandIn` takes the package: one, the loose stock, or all).
- Applying: a gain goes into its package; a loss leaves its package (`restrictPackage`) or the loose stock alone
  (`stock.move.restrictLoose`, honoured by reservations), so a count never takes from a package what was missing
  from the shelf.
- Scanning a package's number on the count counts everything it holds as expected, without opening it; a product's
  barcode counts its loose line.
- Next: the inter-company receipt proposing the sender's packages, packing by scan on the Scanner, SSCC.

## Implementation notes (2026-12-22): the stock link — the sister's delivery on our receipt

- `@kosh/inter_company_stock` (Inter-company ↔ Stockroom, through Sales and Purchase): on `stock.picking.done` of a
  delivery whose sales order an inter-company link joins to one of our purchase orders (either direction of rule),
  `inter_company.shipped` writes down what left — product, quantity in the product's unit, lot with its expiry,
  the package — once per delivery. A delivery's lot lines are not tied to its packages, so lots are paired with
  packages in order: the receiving user may correct the lot lines before validating.
- Proposing on our open receipt: lines without a done quantity receive nothing; delivered quantities become done;
  lots are found or made in our company with the sister's expiry; each sister package becomes one of ours with
  `stock.package.shippedAs`. Stockroom never changes a confirmed transfer's lines (reservations would no longer
  match), so lines are not split: a package takes whole lines nothing was proposed on yet, and what finds no line
  waits — split off on the shipped line — for the next receipt of the order, proposed when a receipt is confirmed
  (`routing`) and when one of ours is validated (its backorder).
- Validating a receipt of such an order (`validated`) refuses, per product, more received over the order's receipts
  than the sister delivered.
- Found on the way: Stockroom's main warehouse for a company made in Settings searched only the request's companies
  and failed to make the new company (a second `WH` for the first); and a rule's *Confirm what it makes* confirmed
  nothing — it used the outer env inside its savepoint — and only noted *Left to confirm*. Both fixed, both tested.
- Next: packing by scan on the Scanner, SSCC, then step 3 (the shop floor).

## Implementation notes (2026-12-22): step 2 part 4 — packing by scan

- On the Scanner, a scan whose barcode is a package type's (looked for when nothing on the transfer has it) packs
  what was scanned and is not packed yet into a new package of that type; a scan sent with `pack: true` — the
  **Pack what is scanned** button — uses the transfer's *Pack into* type. Through Stockroom's `putInPack`, which now
  takes the lines and the type, so the type's weight and units are checked as on the form; refusals
  (`nothing-to-pack`, `too-big`) are said in words and the scan kept with its answer, once by its reference.
- A packed line takes no more scans (`packed`, naming its package): confirmed lines are never split, so the rest of
  it goes to the backorder at validation. Each line of the Scanner's work carries its package.
- Next: SSCC labels and receiving a vendor's SSCC, then step 3 (the shop floor).

## Implementation notes (2026-12-22): step 3 part 1 — the screen, operators and time logs

- `@kosh/production_floor`, a bridge of Production and Attendance. The page `production.Floor` (*Production › Shop
  floor*) for a tablet: the work centre chosen once and kept on the device, its queue by planned start with what each
  work order waits for (components not all reserved, an earlier step not done) and who is on it.
- Operators are named on each action by Attendance's badge, or their name and Attendance PIN, verified by the
  server. Three wrong PINs pause the PIN for 15 minutes in `production.floor.attempt` (a private model); the wrong
  answer is returned, not thrown, so the count commits with the request — a refusal would roll it back. Wrong PINs
  and every action are audited.
- Who may use it: a device user with only `production_floor.device`, or Production's users and managers (both
  access levels of the module). The routes work as the system after that check, scoped to the user's companies.
- `production.workorder.time`: workorder, work centre, employee, `work` or `pause` with a `production.pause.reason`,
  start, stop and stored minutes. Start / join / resume opens a `work` stretch (one open stretch per person
  anywhere: elsewhere is refused with its name), pause closes it and opens a `pause` with its reason, leave closes,
  finish closes every stretch, runs the work order's finish and writes `actualMinutes` from the logs — working
  stretches plus pauses whose reason counts as work — with `producedQty`, `scrappedQty` and `scrapReason` (a scrap
  needs its reason).
- Demo: the first ready work order started this morning by two operators, with a pause for material; the first two
  employees get badges `FLOOR-1` / `FLOOR-2` and the first the PIN 1234 when they have none.
- Next (step 3 part 2): the operation's instructions as steps, components consumed with their lots scanned, the
  order's quality checks in place, *Raise a problem* with Asset Care; then OEE and offline.
