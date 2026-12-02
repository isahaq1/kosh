# RFC 0038 — Business apps, part 4: the apps Odoo has and Shutro ERP does not

Status: **complete 2026-12-02** (ten apps built); proposed 2026-11-25 (the owner asked for "the necessary modules" to be more featureful than Odoo; step 1
is being built, the order below is his to change)

## 1. Why

`docs/odoo-gaps/` (2026-11-07) ranked the gaps inside the apps both products have. RFCs 0027–0037 closed nearly
all of them. What is left is of another kind: **whole apps** of Odoo — Community and Enterprise — that have no
counterpart here. This RFC lists them, says what each must do to be *better* than Odoo's rather than a copy, and
orders them by what a trading and manufacturing group needs first.

Not listed, because they exist: accounting, assets, budgets, payroll, attendance, leave and accruals, expenses,
approvals, helpdesk, documents, sign, subscriptions, surveys, loyalty, live chat, projects with billing, trade
finance, events, the website and shop, the Counter, maintenance, production with plans and costing.

## 2. The apps, in order

| # | App (module) | In Odoo | What makes it better here |
| --- | --- | --- | --- |
| 1 | **Quality** (`quality`, `quality_stock`, `quality_production`) | Enterprise | Control points by product, operation and vendor; checks of four kinds (pass / fail, a measure within tolerances, a checklist, a photo); a transfer or a production order **cannot be finished** over a failed or missing check — enforced by the server, not a warning; alerts with a root cause and corrective actions; a vendor's and a product's failure rate from the checks |
| 2 | **Fleet** (`fleet`, `fleet_account`) | Community | Vehicles with drivers and documents that expire (registration, fitness, tax token, insurance — reminded); fuel and service logs with cost per kilometre; trips tied to Stockroom's gate transport details; costs to Accounting by cost centre |
| 3 | **Campaigns** (`marketing`) | Community (email), Enterprise (automation) | Lists and segments by a saved filter of any model; emails and SMS / WhatsApp through the providers already there; unsubscribe and bounces honoured by the server; opens, clicks and the orders that followed; A/B subjects |
| 4 | **Repairs** (`repair`) | Community | A customer's item taken in, diagnosed, quoted, repaired with parts from stock and labour, under warranty or invoiced; tied to lots and serial numbers |
| 5 | **Appraisals and skills** (`hr_appraisal`) | Enterprise | Cycles, goals, self and manager reviews, 360° through Surveys, skills with levels; private to the person, the manager and HR by record rules |
| 6 | **Rental** (`rental`) | Enterprise | Products rented by the hour or the day, availability on a calendar, pick-up and return through Stockroom, late fees, deposits |
| 7 | **Knowledge** (`knowledge`) | Enterprise | Articles in a tree with rich text, permissions per article, linked from any record, searched with everything else, read by the AI assistant |
| 8 | **Field service** (`field_service`) | Enterprise | Tasks on a map and a route, worksheets on a phone, parts used, the customer's signature, invoiced |
| 9 | **Restaurant** (`pos_restaurant`) | Community | Floors and tables, orders sent to the kitchen screen, courses, split bills |
| 10 | **Learning** (`elearning`) | Community | Courses with lessons, quizzes through Surveys, completion and certificates |

Smaller, inside existing apps (no RFC of their own): the timesheet grid and timer (Projects), barcode operations
on a phone (Stockroom — the barcodes are drawn already), sales teams with assignment (Pipeline), onboarding
checklists (Workforce), interviews booked in Agenda (Hiring), customer reviews (Shop).

## 3. Rules every app follows

The module standard (RFC 0023) applies unchanged: access levels, search specs, lists and forms, chatter on
documents, print and import templates, named events, Bangla labels, an overview, demo data, and — since
2026-11-25 — the activity log on every record without declaring it. Money is `Decimal`. What blocks another app
(a transfer, a production order) does so through a hook of that app and a bridge module, never by importing it.

## 4. Step 1 — Quality

### 4.1 Models (`quality`)

- `quality.point` — a control point: a title, what is checked (`kind`: `pass_fail`, `measure`, `checklist`,
  `photo`), for which products (a product, a category, or all), on which operation (`receipt`, `delivery`,
  `internal`, `production`, or `any`), from which vendor (optional), how often (`every` operation, or 1 in *n*),
  the instructions, and for a measure its unit and its low / high tolerances; active.
- `quality.check` — one check to do: its point, the product, the lot, the document it is for (`resModel`,
  `resId`, a name), `state` (`todo` → `passed` | `failed`), the measured value, the notes, who checked and when.
  A measure passes by itself when it is within the tolerances and fails otherwise; nobody types the verdict.
- `quality.alert` — a problem found: a number, the product, the lot, the vendor, the check it came from,
  `state` (`new` → `investigating` → `resolved` | `cancelled`), the root cause, the corrective and the preventive
  action, the priority, who is responsible. A failed check proposes one.

### 4.2 Rules

- Checks are **made by the server** for an operation from the points that apply (`checksFor`), once per point and
  document line.
- A check is decided once; a passed or failed check is changed only by a Quality manager, with a reason.
- An alert cannot be resolved without a root cause and a corrective action.
- Access: `quality.user` does checks and raises alerts; `quality.manager` sets control points, redoes checks
  and closes alerts.

### 4.3 Bridges

- `quality_stock`: a transfer's checks are made when it is confirmed; validating it is **refused** while a check
  is to do or failed (a manager may release a failed one with a reason, kept on the check). A Checks tile on the
  transfer. Failure rates by vendor and product on the overview.
- `quality_production` (next): the same for production orders, at start and at finish.

### 4.4 Out of scope for step 1

Statistical process control charts, sampling plans by AQL, measuring devices over IoT, 8D reports.

## Implementation notes — step 1, Quality (2026-11-26)

- **`@kosh/quality`**: `quality.point`, `quality.check` (`QC/{year}/…`), `quality.alert` (`QA/{year}/…`) as §4.1,
  with `checksFor` and `blockingChecks` for the apps whose documents are checked. Roles `quality.user` and
  `quality.manager`; the permission `quality.decide` for release, redo and closing alerts.
- **A measure decides itself** through the guards of *Pass* and *Fail*: the one that disagrees with the value is
  refused, and so is either without a value. There is no third button: the checker writes the value and presses
  the one the value allows.
- **A failed check's alert is made at once** (the RFC said *proposes*): it is a record in state *New*, with the
  product, the lot, the vendor, the document and what was measured; nobody has to copy them.
- **One in n** counts the operations a point applied to (`seen`): the first, then every n-th.
- **`@kosh/quality_stock`**: `routing` (before a draft transfer is confirmed) makes the checks; `validated`
  refuses the validation while one holds it — the stock moved by the validation is rolled back with it — and
  makes the checks a backorder or an older transfer lacks. Receipts, deliveries, internal moves and production
  transfers are checked; adjustments and dropships are not. `stock.picking.form` gained its tiles group.
- **`@kosh/quality_production`** (same day): Production gained two hooks an order calls — `planned` once it is
  confirmed, `producing` before anything is consumed — and the bridge makes the order's checks at the first and
  refuses at the second. Writing it showed a defect in `quality_stock` as first committed: it checked transfers
  of the kind *production* too, and an order makes its output transfer and validates it in one step, so a control
  point *On: Production* would have made a check and refused the transfer in the same transaction — the order
  could never have been produced. `quality_stock` now leaves production transfers alone; the test installs both
  bridges and produces an order under a production control point.
- Tests: the points that apply (operation, product, category, vendor), once; the measure's verdict both ways;
  the photo; release and redo by a manager with a reason and by nobody else; one in two; alerts closed with their
  cause; the bridge with a warehouse user who has no Quality rights — refused, passed, failed, released; two
  browser tests (a point and an alert on screen, the overview).
- **Left out of step 1**: the checklist is its instructions' lines and a verdict — the lines are not ticked one by
  one; lots are a text on the check (the bridge passes none: a check is per product of a transfer, not per lot);
  checks at each work order of a production order (they are the order's, before it is produced); a photo taken from the phone's camera in the form (the picture field uploads a file);
  failure *rates* (the overview counts failed checks by vendor and product, it does not divide by the checks
  made); notifications to the Quality team when a check is made.

## Step 2 — Fleet (design, 2026-11-27)

### Models (`fleet`)

- `fleet.vehicle` — a master: the plate (unique per company), make, model, year, kind (car, pickup, truck, bus,
  motorcycle, other), fuel, the driver (a contact), status (*available*, *in the workshop*, *retired*), when it
  was bought and for how much. Kept by the server from its logs: the **odometer** (the highest reading), the
  fuel and service costs, the distance covered, **kilometres per litre** and **cost per kilometre**, the next
  service due.
- `fleet.document` — a paper that expires: registration, fitness, tax token, insurance, route permit, other;
  its number, the dates, who issued it, what it cost, how many days before the end to remind. Its status —
  *valid*, *expiring*, *expired* — is set by the server every day; the day it starts to expire the event
  `fleet.document.expiring` is emitted, once per paper.
- `fleet.fuel` — a fill: the date, the odometer, the litres, the amount, whether the tank was filled, the station.
- `fleet.service` — a service or a repair: the date, the odometer, the kind, the vendor, the amount, and when the
  next one is due (a date, an odometer reading, or both).
- `fleet.trip` — a trip: the vehicle, the driver, from, to, why; planned → started (the odometer at the start)
  → done (the odometer at the end; the distance is theirs).

### Rules

- **A reading never goes back**: a fill, a service or a trip's end below the vehicle's reading on an earlier date
  is refused.
- **Kilometres per litre by full tanks**: the distance between two fills that filled the tank, over the litres
  put in after the first up to and including the second — partial fills in between count. A pure function.
- **Cost per kilometre**: fuel and service amounts over the distance between the first and the highest reading.
- One trip at a time per vehicle; a retired vehicle takes no trip.
- Access: `fleet.user` logs fuel, services and trips; `fleet.manager` keeps vehicles and papers.

### Implementation notes (2026-11-27)

- Built as designed: `fleet.vehicle`, `fleet.document`, `fleet.fuel`, `fleet.service`, `fleet.trip`
  (`TRIP/{year}/…`); `consumption.ts` is the full-tank arithmetic in whole metres and millilitres.
- The vehicle's figures are **stored computes over its logs** — as Asset Care's meters are —: a new fill reads
  the vehicle's fills again. Right for a vehicle's few thousand logs; not the set-based way of Payroll, which a
  fleet does not need.
- A paper's status is a stored compute on its dates and on `checkedOn`, the day the server last looked: the
  round (every six hours, or `POST /api/v1/fleet/papers/refresh`) writes today on the papers it has not looked at
  today, which brings the status up to date, and announces each paper once per expiry (`remindedFor`).
- The vehicle's model is the field `series` — `model` is a name Shutro keeps for itself.
- Tests: the arithmetic (no full tank, two, a partial fill between, after and before); the figures after three
  fills, a partial one and a service; readings that go back refused both ways; papers by the calendar, announced
  once and again once brought near, not after a renewal; a trip from the vehicle's reading, one at a time, the
  end not below the start, none when retired; managers and users each refused what is not theirs; two browser
  tests.
- **Left out**: the reminder reaches nobody by itself — it is an event for an Automation rule, not a
  notification; a trip's end is not checked against later fills (only fills and services are held in order);
  drivers are contacts, not Workforce's employees, and have no licence with an expiry; fuel by a card or a
  station's statement; tyres; GPS.

### `fleet_account` (2026-11-27)

- **A cost centre per vehicle** (`fleet.vehicle.analytic`), made with the plate the first time something is
  booked. **Book** on a fill, a service and a paper (`booking`: *not booked* → *booked*, the permission
  `fleet_account.book` of the role *Fleet costs in the books*):
  - *Paid from* a cash or bank journal → one posted entry dated the log, the expense (6410 fuel, 6420
    maintenance, 6430 licences and insurance — found by code, made when the chart lacks them) on the cost centre
    against the journal's account;
  - otherwise → a line on the vendor's **draft bill** of fleet costs (`invoiceOrigin` *Fleet*): one bill per
    station or workshop collects its logs until an accountant posts it — a month's statement is one bill, not
    thirty.
- A booked log does not change (vehicle, date, amount, vendor, journal) and is not deleted: its journal line
  points at it with a restricting foreign key. *Take out of the books* reverses the entry, or removes the line
  from the draft bill and cancels a bill left empty; a posted bill refuses it until it is credited.
- **A defect found in Accounting on the way**: `reverseMove` copied a line's account and partner but **not its
  cost centre**, so a reversed entry — and a credit note made from a bill — left its cost on the cost centre for
  ever. Reversals now carry the cost centre; the bridge's test proves the centre returns to what it was.
- Tests: the cash entry with its lines and date; nobody but the role books; locked and not deleted; nothing to
  book; a journal that holds no money; two fills on one bill and the workshop's own; a paper; out of the books
  both ways, booked again at the new amount; refused once the bill is posted.
- **Left out**: taxes on the bill's lines (the accountant adds them); a vehicle's own expense accounts; booking
  many logs in one request (each is one call); the purchase of the vehicle itself as a fixed asset
  (`account_asset` from the bill, as for any asset); no screen test of its own — the buttons are view
  extensions like every bridge's.

### Later steps

The trip of a Stockroom transfer from its gate details, drivers' licences from Workforce, tyres, GPS.

## Step 3 — Campaigns (design and notes, 2026-11-27)

### Models (`marketing`)

- `marketing.list` and `marketing.subscriber` (address once per list by its key — trimmed, lower case —, name,
  phone, contact, language, *subscribed* / *unsubscribed* / *bounced*).
- `marketing.suppression` — the company's never-email list: an address, why (unsubscribed, bounced, complained,
  by hand).
- `marketing.campaign` — subject, subject B, preview text, the message (rich text), the lists and the contact
  tags it goes to, *Send at*; draft → scheduled → sending → sent (or cancelled); its figures.
- `marketing.delivery` — one per recipient and campaign: waiting, sent, not sent or left out; which subject;
  opened, clicked, unsubscribed, when. `marketing.link` — the message's links, numbered, with their clicks.

### Rules

- **Addressing is the server's**, when the campaign starts: subscribed addresses of the lists (one set-based
  read), then the tagged contacts **as the sender** (record rules decide), each address once; the never-email
  list is left out, each on record as *left out*. Recipients alternate A and B.
- **Sending** is a job per batch of 200: in one transaction each message gets a secret (its SHA-256 is kept, the
  secret is only in the message), is composed and marked sent; the batch is handed to the mailer after the
  commit, and what it refuses is marked *not sent*. At most once: a crash between the commit and the mailer
  loses that batch's messages rather than sending them twice.
- **A scheduled campaign** is a job with `runAt`, enqueued by the person who scheduled it: it runs as them.
- **Tracking** is three public routes keyed by the secret: the pixel (always a picture), the click (a redirect to
  link *n* of the campaign, 404 otherwise — no open redirect), the unsubscribe page (GET shows, POST does; the
  one-click post of RFC 8058 is the same route). Counters are incremented in SQL, a person once.
- Access: `marketing.user` writes campaigns and keeps subscribers; `marketing.manager` keeps lists and the
  never-email list and holds `marketing.send` (send, schedule, cancel).

### Implementation notes

- `render.ts` is the message without a database: the key of an address, placeholders (values escaped in HTML),
  the links, the variant, and `compose` — body in a plain frame, links rewritten, pixel, footer, headers.
- `OutboundMail` gained `headers` (`@kosh/mail`), passed to SMTP.
- Deliveries and links are not on the campaign as one-to-many fields: *Duplicate* copies a record's lines, and a
  copy of a campaign must not carry 100 000 messages. They are tiles on the form.
- Unsubscribing runs in the message's own company (`bootstrap({ company })`): a search without a company finds
  nothing of a company-scoped model, which the first version of the route did — the page said nothing happened.
- `marketing.delivery` and `marketing.link` are left out of the activity log (`audit-scope.ts`): they are a log.
- Tests: the rendering (7 cases); on PostgreSQL — who is written to and who is left out, the alternating
  subjects, the batch and the refused address, opens and clicks once per person, the redirect only to its own
  links, the page that asks and the button that does, a one-click post twice, the next campaign honouring it,
  schedule, cancel while sending, the test send, who may send; two browser tests.
- **Left out of part 1**: SMS and WhatsApp campaigns (the `Messenger` adapter is there); bounces read from
  inbound mail (a manager marks them); the orders that followed a click (a bridge with Sales); segments by a
  saved filter of any model (lists and contact tags for now); sending the winning subject to the rest; a
  double opt-in sign-up form on Sites; throttling per hour; opens by clients that fetch pictures themselves
  (Apple Mail's privacy proxy counts as an open); not measured beyond a few thousand recipients yet.

### Part 2 — bounces and the orders that followed (2026-11-27)

- **Bounces.** Inbound email (`@kosh/mail`) now announces every delivery report as the event `mail.bounced`
  — the ids of the messages it answers, and whether it is permanent (`permanentBounce`: an enhanced status of
  class 5 or a 55x reply) — before its own handling of notification emails. Campaigns keeps the mail server's id
  of each message (`providerId`, written after the batch is handed over) and subscribes: the message becomes
  *bounced*, in its company; a permanent one makes its subscriber *bounced* and puts the address on the
  never-email list. *Sent* counts bounced messages too — they went out.
- **`@kosh/marketing_sale`.** `sale.order.campaign`, written by the server only. On `sale.order.confirmed`:
  the latest click, within 30 days, of a message sent to the order's customer or to its address; once per order.
  The campaign's *Orders* and *Ordered* are tiles computed for whoever looks (Sales' rules apply), not counters.
- **One Campaigns module.** `marketingModule(options)` made a second module named `marketing` beside the one the
  bridge depends on, and the server refused to load both. There is one module now, and
  `configureCampaigns({ mailer, baseUrl, workers })` says how it sends before the server starts (tests, the E2E
  server).
- Tests: a soft and a permanent bounce, a report for somebody else's message, the same report twice; an order
  credited by contact and by address whatever its capitals, not without a click, not for someone who did not
  click, the last campaign winning, a click 31 days old, the field refused to a salesperson's PATCH.
- **Still left**: SMS and WhatsApp campaigns; segments by a saved filter of any model; the winning subject sent
  to the rest; credit for Shop and Counter orders (Sales orders only), and a setting for the 30 days; a credit is
  not taken back when the order is cancelled (the tiles count confirmed orders only).

### Part 3 — SMS and WhatsApp campaigns (2026-11-27)

- A campaign has a **channel** (email, SMS, WhatsApp), a **text**, a country code for local numbers and whether
  the way out is added. A text campaign is addressed by **phone number** (`phoneKey`: E.164, `00` as a plus, a
  local number by the country code) — subscribers' phones and tagged contacts' mobile or phone, each number
  once; unreadable numbers are counted as left out, people without a number are simply not its recipients.
- The never-email list takes **a phone number or an email address**, one of the two; a text campaign leaves out
  a number on it, and a person whose email address is on it.
- Sent through the `Messenger` of `@kosh/notify` (Twilio from the environment, a memory one in tests); a channel
  the provider is not set up for is refused at *Send now* with what to set. What the provider refuses is *not
  sent* with its reason.
- The unsubscribe link of a text is the same page: it shows the number masked and puts the number on the list.
- Tests: `phoneKey` and `composeText`; a list with local, international, duplicate, unreadable, refused and
  suppressed numbers and a subscriber without one; the text with its link; unsubscribing by it; WhatsApp without
  a provider refused.
- **Left out**: counting clicks in texts (links are not rewritten — a long address costs SMS segments); *STOP*
  replies (inbound texts); delivery receipts from the provider; WhatsApp templates and their variables; the
  price of a send before it starts.

## Step 4 — Repairs (design and notes, 2026-11-27)

- **`repair.order`** (`RO/{year}/…`): the customer, the item (a name, an optional product, the serial number,
  what came with it), the fault as said and as found, the technician, the promised day, *under warranty*, and
  **`repair.line`** — parts (a product) and labour — with the parts, labour, total and *to charge* kept by the
  server. States: received → diagnosed → quoted → accepted | declined → in repair → repaired → handed back;
  cancelled.
- **Rules**: no diagnosis, no step; a quotation lists something; a charged repair starts only once accepted, one
  under warranty from the diagnosis and is never quoted; declining asks for the reason; one open order per
  serial number and company; the warranty flag is not changed after the repair ended.
- **Hooks for bridges**: `started`, `finishing` (before *Repaired*: refusing refuses it), `cancelled`,
  `returned`.
- **`repair_stock`**: as Asset Care's parts — one adjustment transfer per order from the main stock to the
  *Repairs* location, confirmed at the start, validated at the finish, cancelled with the order.
- **`repair_account`**: the draft invoice at *Hand back*, once.
- **A defect found on the way, in `event_account`**: a bridge that makes another app's record inside
  `asSuperuser` left its pending writes to be flushed under the user's own rights — so an event organiser
  without a role in Accounting **could not confirm a paid place** (403 on `account.move`). It was never seen
  because the bridge's test ran as an accountant. Both bridges now flush as the system, and each has a test with
  a user who holds only the first app's role.
- Tests: the whole flow with each step refused out of turn; a part without a product; declined with its reason;
  warranty; the serial number twice, and again once the first is out; who may delete; parts short, received,
  consumed, released, labour only; the invoice with its lines, none under warranty or after a decline; two
  browser tests.
- **Left out**: the warranty worked out from the sale (a serial sold with a warranty period); lots and serial
  numbers of Stockroom on the item and on the parts used; the quotation accepted by the customer in the portal;
  a diagnosis fee for a declined repair; labour by the hour from timesheets; an invoice per part taken under an
  extended warranty; loan units.

## Step 5 — Appraisals and skills (design and notes, 2026-11-27)

- **Skills**: `hr.skill.type` with its `hr.skill.level`s (progress 0–100) and `hr.skill`s; `hr.employee.skill`
  (a person, a skill, a level of the same kind, once). Rules: one's own read; the line manager's team in full;
  HR all.
- **Appraisals**: `hr.appraisal.cycle` (draft → open → closed; `launch` makes the appraisals, set-based, only for
  people without one in the cycle); `hr.appraisal` (the person, the reviewer, goals, the self review, the
  reviewer's review, the rating, the weighted score; goals → self review → review → completed);
  `hr.appraisal.goal` (weight, own score, score).
- **Privacy is record rules**: the person (`employee.user`), the reviewer (`reviewer.user`), HR. The person writes
  only while the appraisal waits for the self review.
- **Who writes what is the server's**: record rules are per row, so the person's write access during the self
  review would let them set their own rating. Constraints on the reviewer's fields (review, rating, goals,
  weights, scores) and on the person's (self review, own score) look at who is acting (`env.uid`) against the
  appraisal's person and reviewer; HR is whoever holds `hr_appraisal.reopen`. The same test guards `begin`,
  `submit` and `complete`.
- Two things that cost a fix: selection values cannot be digits (`'1'…'5'` → `below`…`outstanding`); and a
  record read in a constraint after an `await` into `asSuperuser` is no longer loaded — the values are copied
  first.
- Tests: skills of the wrong kind, by the manager, not by the person, unseen by a colleague; the cycle's
  appraisals and who gets none; privacy four ways; every field written by the wrong side refused; the score
  (80 × 2 + 50 × 1) / 3 = 70; no rating, no completion; sealed, reopened by HR only; nobody reviews themselves;
  HR as the reviewer of someone who reviews others; two browser tests.
- **Left out**: 360° feedback through Surveys; the manager's draft hidden from the person until completion (the
  person reads the review as it is written); goals carried from one cycle to the next; calibration across
  teams; a skills matrix and gaps against a position's required skills; appraisal reminders.

## Step 6 — Rental (design and notes, 2026-11-27)

- **Products** gain *for rent*, the unit (hour, day), the rent, the deposit, the late fee and the number for
  rent. **`rental.order`** (`RN/{year}/…`): customer, period, **`rental.line`**s; quotation → reserved → picked
  up → returned; cancelled.
- **`period.ts`**, without a database: `unitsOf` (every unit begun, at least one), `lateUnits`, and `peakBooked`
  — the most that is out at once over a period, by a sweep of starts and ends, an end before a start at the
  same instant.
- **Reserving** freezes each line's unit, price, deposit and late fee from its product, then asks `freeOf` for
  every product: the number for rent less the peak of what other reserved and picked-up orders hold. One
  set-based read per product.
- **A late order has no end** until it is returned: the first version held it "until now", and a test showed
  the item was then offered for any later period. It counts for every later period now.
- **Hooks**: `reserved`, `pickedUp`, `returned`, `cancelled`. **`rental_account`** drafts the invoice at
  `returned`, flushed as the system, tested as a clerk with Rental only.
- Tests: the arithmetic (units, lateness, the peak, an endless booking); not for rent, a period backwards, an
  empty order; the rent and the terms frozen at reservation; the period and the lines locked; two asked where one
  is free, one beside it, a touching period, a cancellation giving back; on time without a fee; late with its
  fee and holding the product; the availability route and who may ask it; the invoice on time and late; two
  browser tests.
- **`rental_stock`** (2026-11-29): Rental gains a `pickingUp` hook in the pickup's `before`, so a refusal
  refuses the pickup. At pickup the goods (not services) go from *Handed over from* (an internal location;
  refused otherwise) or the main stock to a *Rented out* location in a transfer validated at once — refused while
  short, naming what is missing —; at the return the same moves come back to where they left from. Reserving is
  still by the number for rent over the period: holding stock for a date to come would keep it from being sold
  today. Tests: refused while short then handed over and back, on hand following; a branch and back to it; a
  place without stock refused; services only, nothing moved; as a clerk with no stock right.
- **Left out**: the number for rent read from stock (it stays typed on the product); serial numbers of the units rented; partial pick-ups and returns; extending a
  reserved order; the deposit taken and given back as payments; pricing by duration (a week cheaper than seven
  days); rental from the Shop.

## Step 7 — Knowledge (design and notes, 2026-11-27)

- **`knowledge.article`**: title, icon, `parent` with Shutro's `hierarchy` (a path for the tree), order, content
  (`html`), visibility (everyone, its members, only me), owner, members, editors. **`knowledge.link`**: an
  article and a record (`resModel`, `resId`, its name then).
- **Record rules**: read — everyone's, one's own, a member's, an editor's; write and delete — the owner's and the
  editors'; create — only as the owner; a manager everything. A link is read with its article and written by
  whoever writes the article. The owner is handed over only with `knowledge.manage`.
- **Never wider than the parent**, checked both ways: a child wider than its parent, and a parent narrowed below
  a child.
- **A link to a record one may read**: the constraint searches the record as the person (`env.model(resModel)`):
  an unknown model or a record they may not see is refused — otherwise the link would tell them it exists.
- **Search** runs in PostgreSQL over the title and the content with its tags removed, then keeps what the
  person's rules allow (`ILIKE` with `%` and `_` escaped); a snippet around the first match.
- Tests: three visibilities read by four people; members read, editors write, nobody else; a private article's
  editor reads it; wider than the parent both ways; handing an article over; links to a contact by someone with
  and without Contacts, to nothing, to an unknown model, from an article only read; a record's articles per
  person; search in the text, not in the markup, not across rules, a pattern taken as text; two browser tests.
- **Ask Knowledge** (2026-11-29): not a bridge module — the assistant is not an app — but a route of Knowledge's
  own that finds `assistantService(context)` when it is asked, as Live chat's answerer does: `off` when the
  assistant is missing, switched off or over budget. The articles are found by PostgreSQL by the question's
  words (letters of any script, without words that say nothing in English and Bangla; a title counts three
  times), then kept only where the asker's record rules allow — so a private article of someone else is never
  sent to the model. At most twelve and 40 000 characters, each cut at 12 000. The answer names articles by the
  numbers they were given under; any other number is dropped, and *found* without a source is not found. No
  call when no article has the words. The page says the answer is the AI's and to check the articles. Tests:
  the words; the text and its limits; the answer read; off; the asker's articles only, another's private one
  neither read nor named; nothing asked; logged; a browser test with the fake client.
- **Left out**: versions of an article's content (the activity log leaves rich text out); a panel of a record's articles on every form;
  favourites; templates; articles published on the website.

## Step 8 — Field service (design and notes, 2026-11-27)

- **`field.visit`** (`FS/{year}/…`): the customer, the address and coordinates (from the contact by an onchange,
  or typed), the technician, the planned start and hours, the problem, the report, **`field.visit.check`**s,
  **`field.visit.line`**s (parts, labour), charged or not, the signature (asked or not; the drawing, the name,
  when). States: planned → on site → done; cancelled, planned again.
- **Rules**: a technician reads and writes the visits that are theirs, and their checklist and lines; a
  dispatcher everything. The planning fields (technician, start, customer, charged, signature asked) change only
  with `field_service.dispatch` — a record rule cannot say which fields, a constraint can.
- **The signature** is taken by a route as the person asking (so only the visit's technician or a dispatcher),
  only on site, once; it must be a PNG or JPEG data address under 300 000 characters. It is written by the system
  and left out of the activity log (a secret-shaped field). Signed lines are frozen.
- **`route.ts`** without a database: the great-circle distance and a nearest-neighbour order from the day's first
  planned visit. Not the shortest tour — a good one for a day's handful of stops, and explainable.
- **`field_service_account`**: the invoice at done when charged, flushed as the system, tested as a technician
  with Field service only.
- Tests: distances (Dhaka to Chattogram), the order from either start, unplaced visits last; the signature's
  shape; planning by the dispatcher only; a technician's own visits only; no technician, no start; done refused
  three ways; signing off site, without a name, as another technician, twice; the lines frozen; no signature
  asked; the route of a day, another technician's, a dispatcher's view; the invoice and none when not charged;
  two browser tests.
- **`field_service_stock`** (2026-11-27): Field service now has the hooks Repairs has — `started`,
  `finishing` (in the finish's `before`, so a refusal refuses the finish), `cancelled`. The transfer goes from
  *Parts from* (an internal location: a van, a branch; refused otherwise) or the main stock to a *Field service*
  location. Unlike Repairs, parts are added on site: at finishing the transfer is compared with the lines and,
  when they differ and it is not done, cancelled and made again from them, then validated — or refused with what
  is short. Tests: reserved at the start, a part added on site refused while short then taken out, the van, a
  place without stock, cancelled and released, labour alone, the signature still asked first; as a technician
  with no stock right.
- **Left out**: the signing pad on the form (the
  route takes the drawing; the phone screen is to come); travel time and opening hours in the route; recurring
  visits from a maintenance contract; the customer told when the technician is on the way.

## 4b. Step 9 — Restaurant (`pos_restaurant`)

Taken 2026-12-01 ("continue with remaining", after the open question was put): the Counter at tables.

### What makes it better than Odoo's

- **One till, two ways**: a restaurant shop is a Counter shop with floors; a tab is paid through the same register
  (cash notes, PINs, receipts on the roll, loyalty, QR payments) — nothing is built twice.
- **The server keeps the kitchen honest**: lines go to the kitchen by course and only once; a line sent cannot be
  changed or taken off without a manager's PIN (the same approvals as the till); the kitchen screen is live through
  the realtime gateway, oldest first, with the time each line has waited.
- **Split bills priced by the server**: a tab split by lines or by guests becomes several Counter sales, each paid
  on its own; the tab is closed only when every line is paid.

### Models

- `pos.floor` (a shop's room: name, sequence) and `pos.table` (floor, name, seats, its place on the plan, active).
- `pos.tab` — what a table is eating: the table, the session it opened in, guests, the waiter, `state` (`open` →
  `paid` | `cancelled`), the lines, the total so far; one open tab per table.
- `pos.tab.line` — a product, a quantity, a note for the kitchen ("no onion"), a `course` (1, 2, 3…), a `state`
  (`new` → `sent` → `ready` → `served`), when it was sent, the sale that paid it.

### Parts

1. Floors and tables on the shop; tabs opened at a table with lines and courses; *Send* sends a course's new lines
   to the kitchen once; the kitchen screen (lines sent, by table and course, oldest first, *Ready*, then *Served*
   from the tab); a sent line changed or removed only with a manager's approval.
2. Paying a tab through the register — whole, or split by lines into several sales —; the tab closed when every
   line is paid.
3. The floor plan: tables placed by dragging, a table's tab moved to another table or merged with another.

### Implementation notes — part 1 (2026-12-01)

- **As built**: `@kosh/pos_restaurant` — `pos.floor`, `pos.table` (its place on the plan kept for part 3),
  `pos.tab` (one open a table: a check before creating and a partial unique index), `pos.tab.line`; the shop's
  *Restaurant* box. The staff read tabs and lines through the API and change them only through the routes, which
  write as the system after their checks: the waiter's own open session at the table's shop, the shop's price,
  a line sent once, a sent line changed or removed — and a tab with one cancelled — only with a manager's approval
  for a void (the till's, used once, within 15 minutes) or by a manager.
- **Screens**: *Tables* (floors, tables with their tab's figures, the tab by course with Send, Served, take off and
  Cancel, the PIN asked when needed) and *Kitchen* (tickets oldest first, minutes waited, a ticket bordered after 20
  minutes, Ready); both live through the realtime gateway. Access: the Counter's cashiers as waiters, the new
  *Kitchen* role for cooks.
- **Module standard**: the tab is a document — tracked state, chatter, the *Bill* on the 80 mm roll, events
  `pos.tab.sent` and `pos.tab.cancelled`; Bangla for every label.
- **Tests**: a tab opened in one's own session, one a table, lines priced by the shop, a course sent once, the
  kitchen's ticket, ready once, served; a sent line changed only with a manager's PIN (and not twice with it), the
  models closed to the staff through the API, a tab with a sent line cancelled only with a PIN; the kitchen and
  the floors closed to people outside the Counter. E2E: a table seated, the order sent, made in the kitchen,
  served, the tab cancelled. Demo: two floors, six tables, a tab at T1 with a course ready and one cooking.
- **Next**: part 2 — paying a tab at the register, whole or split.

### Implementation notes — part 2 (2026-12-01)

- **The Counter's hook**: a sale may carry an `origin`; `pos.order.fromOrigin(origin)` runs as the system in the
  sale's transaction once it is paid, and a reason it returns refuses the whole sale (409). The Counter knows
  nothing of tabs; the Restaurant overrides the hook (`SaleFromTab`).
- **A tab paid**: the lines named must be the tab's and unpaid, and the sale must carry at least their quantity of
  each product; they take the sale as theirs; the tab is paid when every line is. Any open session of the tab's
  shop takes the payment. A tab with a paid line is not cancelled.
- **Screens**: on *Tables*, a box on each unpaid line, *Pay the tab* and *Pay … apart*; the register opens with
  the lines in its cart (`?tab=…&lines=…`, the tab's price kept when the till's differs), says which table it is
  paying, and clears it once paid.
- **Tests**: two sales paying a tab, a line paid twice and a sale not carrying its line refused with nothing sold,
  a tab paid in part not cancelled, the table free at the end; E2E: one dish paid apart, then the rest.
- **Next**: part 3 — the floor plan, tables moved and merged.

### Implementation notes — part 3 (2026-12-01)

- **The plan**: a floor's tables are laid out on an eight-column grid by `planX` / `planY` when their places are
  distinct (otherwise they flow as before). *Edit the plan*, for managers: a table picked then an empty cell, the
  browser's own drag and drop, or the arrow keys — written through the API (`pos.table` is the managers').
  No drag-and-drop library: a pick-then-place works on a touch screen and with a keyboard.
- **Move and merge**: `move` to a free table of the same shop (a taken one refused: merge instead); `merge` moves
  every line and the guests into the other open tab of the shop, the tab merged closed with *Merged into …*.
- **Tests**: a tab moved, refused onto a taken table, merged with its total and guests, the merged tab closed,
  refused to people outside the Counter; E2E: a table picked and placed on the plan.
- Step 9 (Restaurant) is complete. Left out: a tab split by guests (split by lines covers it), reservations.

## 4c. Step 10 — Learning (`elearning`) (design, 2026-12-02 — wanted and approved that day)

### What makes it better than Odoo's

Odoo's eLearning is a course site: content, a quiz, a badge. A company needs **training it can prove**: who must
take what, by when, who has, and what lapses.

- **Mandatory training, with a date**: a course is assigned to people, a department or an employment type with a
  due date; the assignment follows new joiners by itself; overdue is said to the person and their manager once.
- **Certificates that expire and renew**: a course may be valid for so many months (fire safety, food hygiene,
  a forklift licence); the certificate says until when, the person is enrolled again before it lapses, and a lapsed
  one shows as such — never silently valid.
- **A certificate one can check**: numbered, sealed and signed with the installation's `KOSH_SIGNING_KEY` like the
  opening certificate (RFC 0036), verified at a public address without a sign-in.
- **The training matrix**: people × mandatory courses — done, due, overdue, lapsed — per department, exported;
  the figure an auditor asks for.
- **Progress nobody types**: a lesson is done by reading it to its end on the page, a quiz is passed by its
  **scored Survey response**; the server writes both, and completion follows from them.
- **Skills follow**: a completed course gives the employee the skill level it teaches (`hr_appraisal`), through a
  bridge.

### Models

- `elearning.course` — a title, a summary and a description (rich text), a category, a cover, the level, who is
  responsible, `state` (`draft` → `published` → `archived`), who may enrol (`open`: anyone inside; `assigned`:
  only those it is assigned to), lessons in order or free (`sequential`), the pass mark of its quizzes, how many
  months its certificate is valid (none: for good), the estimated time (the sum of its lessons').
- `elearning.lesson` — in a course, with a section title and a sequence: an **article** (rich text), a **video**
  (an address, played on the page), a **document** (an attachment) or a **quiz** (a Survey with points); its
  minutes; required or optional.
- `elearning.enrolment` — a person on a course: `state` (`enrolled` → `in_progress` → `completed`, or `lapsed` once
  its certificate has run out), the progress in percent, who assigned it and the due date when it is mandatory,
  when it was completed, the certificate's number and until when it is valid. One live enrolment a person and
  course.
- `elearning.progress` — a lesson done by an enrolment: when, and for a quiz the Survey response, its score and
  whether it passed, and the attempt's number.
- `elearning.assignment` — a course made mandatory: for named people, a department or an employment type (through
  the bridge), due so many days after it applies to somebody.

### Rules

- Progress, scores, completion, the certificate and its validity are **written by the server only** (fields no
  role may write); a person marks a lesson done through the route, which checks it is theirs, published, and — in
  a sequential course — that the lessons before it are done.
- A quiz lesson is passed when the person's **Survey response** to it reaches the course's pass mark: recorded
  from Surveys' `survey.response.received` event, once per response; a failed attempt may be taken again, each
  attempt kept.
- A course is completed when every required lesson is done; then, once: the certificate's number, its seal, the
  validity, the event `elearning.course.completed`.
- A learner reads the published courses and **their own** enrolments and progress (record rules); a course's
  responsible person and Learning managers read everybody's on their courses; nobody edits a lesson of a published
  course in a way that removes what people have done (lessons are archived, not deleted).
- Money: none. Personal data: a person's results are theirs, their manager's (the matrix) and Learning managers'.

### Parts

1. **Courses and lessons** (articles, videos, documents), enrolment, the player page (the lessons at the side, the
   lesson, *Next* marking it done), progress and completion by the server, the catalogue and *My learning*, the
   overview, demo data, English and Bangla.
2. **Quizzes through Surveys**: a quiz lesson, the pass mark, attempts, the score written from the response.
3. **Certificates and mandatory training**: the certificate as a PDF with its number, seal and public
   verification; validity, renewal and lapsing; assignments with due dates and their reminders; the training
   matrix on screen and as XLSX.
4. **Bridges**: `elearning_hr` (assignments by department and employment type, new joiners, the manager told,
   skills given by a completed course), `elearning_portal` if customers or vendors are to be trained (later, on
   request).

### Out of scope

A public course site with payments (the Shop sells products; a course as a product can come later), forums,
gamification points and badges, SCORM packages.

### Implementation notes — part 1 (2026-12-02)

- **Module** `@kosh/elearning` (Shutro module `elearning`, models `elearning.*`): `elearning.course` (draft →
  published → retired, `publish` refused without a lesson and emitting `elearning.course.published`),
  `elearning.lesson` (article or video, archivable), `elearning.enrolment` (enrolled → in progress → completed, one
  a person and course) and `elearning.progress` (a lesson done, once). Roles `elearning.user` and
  `elearning.manager`.
- **Record rules**: a learner reads a course that is published and open, or one they are enrolled on (published
  or retired); lessons follow their course; enrolments and progress are one's own. A first version let a retired
  course vanish for those enrolled — their own catalogue then failed on the enrolment's course —, found by the test
  and changed: retired means nobody new.
- **Progress by the server**: `progress`, `startedAt` and `completedAt` are written by the system only (the
  interim of Shutro request #38), the enrolment's `start` and `complete` are guarded to the system, and learners
  have no create or write right on enrolments or progress. `recordLessonDone` locks the enrolment's row, records the
  lesson once, sets the progress — the share of the required lessons, of all when none is required — and takes the
  step; `complete` emits `elearning.course.completed`. The routes check first, as the person, that the lesson is
  theirs and open (`lessonsFor`: in a sequential course, locked after the first required lesson not done).
- **The page** (`elearning.Learn`): my courses and the catalogue as cards with a progress bar; the player with the
  lessons by section (done, open, locked — named so for screen readers), the lesson's video and text
  (`RichTextView`), *Done, next*; the course and lesson in the address; English and Bangla.
- **The standard**: lists, forms, search specs, the overview, print templates (course outline, learning record),
  import templates for courses and lessons (enrolments and progress waived: the server makes them), two named
  events, Bangla for its 103 labels, demo data (a safety course half done, a sales course given and completed, a
  draft).
- **Tests**: what is open, locked and the share done (pure); a course written and published, refused empty, a
  video's address held to https; the catalogue and the plan before enrolling; enrolment once, a locked lesson
  refused to read and to mark, progress 33 → 66 → 100 with the optional lesson not counted, completed once with its
  event; nobody types progress or takes the steps, learner or manager; another learner sees neither the enrolment
  nor what was done; a course given by the manager seen only by those it is given to; a retired course. E2E: a
  course published by a manager taken by a learner to its end, in Bangla too.
- **Left for the next parts**: documents as lessons (an attachment a learner may download needs the storage
  rules looked at), a cover picture, a course's own responsible person editing it without the manager role.
- **Next**: part 2, quizzes through Surveys.

### Implementation notes — part 2, quizzes (2026-12-02)

- **A quiz lesson** (`kind: 'quiz'`) names a survey (`quiz`, required by a check); the course has `passMark`
  (0–100, 70 by default). Learning now depends on Surveys: a quiz is the course's own content, not a hook of
  another app, so no bridge. `publish` is refused while a quiz's survey is missing or not open.
- **A try** (`elearning.attempt`: enrolment, lesson, number, the invitation and its link, the response, the
  score, `open` / `passed` / `failed`) is made by `POST …/lessons/:id/attempt` — as the system, after the route
  checked the lesson is the person's and open: `startAttempt` makes the try and a Surveys invitation that says it
  is about this try (`inviteAbout`, no email), good once. A try not answered yet gives the same link again; a
  passed quiz takes no more tries. The link is kept on the try: a learner has no right to read Surveys'
  invitations — the first version read it there and refused the learner, found by the test.
- **Scored from the response**: the subscriber `elearning.quiz_responses` on `survey.response.received` calls
  `recordQuizResponse` — the try's row locked, recorded once: its score, passed at the pass mark or more (a quiz
  whose questions give no points is passed by answering), and a passed try does the lesson through
  `recordLessonDone`, so progress and completion follow as for any lesson. `…/done` refuses a quiz (409).
- **The page**: the quiz panel with the rule, one's tries with their result and score, *Start the quiz* / *Try
  again* opening the survey's page in a new tab; while a try is open the page asks again every three seconds and
  follows the result by itself.
- **Tests**: a quiz without a survey refused, the course not published over a draft survey; a try started once
  with its link, not by someone not enrolled, a quiz not ticked by hand; a failed try (0 %), its link used up, a
  second try passed (100 %) completing the course, the response handled once; a try unseen by another learner and
  typed by nobody. E2E: the quiz answered in its own tab, failed then passed. Demo: the sales course's quiz, passed
  by Rahim at his second try.
- **Next**: part 3, certificates and mandatory training.

### Implementation notes — part 3a, certificates (2026-12-02)

Part 3 is built in two halves: certificates first, then mandatory training with the matrix.

- **Issued at completion** (`issueCertificate`, called by `recordLessonDone` after `complete`): a number from the
  manual sequence `elearning.certificate` (`CERT/{year}/`, yearly), a random key of 48 hex digits, `validUntil`
  from the course's `validMonths` (`addMonths`: the same day, or the month's last), and the seal: what it says
  (number, person, course, company, completed on, valid until) as text, its SHA-256, and its HMAC with
  `KOSH_SIGNING_KEY` — the pattern of the opening certificate (RFC 0036). All of it written by the system only.
- **Checked by anyone** (`checkCertificate`, two public routes: data and a page with no script, English and
  Bangla): by the key alone — the number is guessable, the key is not —, read as the system. What is shown comes
  from the sealed text, so a renamed course or person does not rewrite it; `intact` says the text still has its
  seal, `signed` that the signature is this installation's (null without a key). Lapsed by the date, whether or
  not the job has run.
- **Lapsing** (`lapseCertificates`, every six hours per company; `lapse` guarded to the system, emitting
  `elearning.certificate.lapsed`): completed enrolments past their date become `lapsed` and stop being the
  person's `current` one. The uniqueness of an enrolment is now *one current enrolment a person and course*
  (a partial unique index), so the course is taken again while the lapsed one stays as history; the catalogue,
  the course page and enrolling look at the current one.
- **Shown and printed**: the player's header says the certificate's number, its validity and *Check it*; a
  *Certificate* print template on the enrolment with a QR code of the address.
- **Tests**: months added; a certificate issued at completion with its number, validity, address, seal and
  signature, written by nobody; checked without a sign-in as data and as a page, in Bangla, an unknown or
  malformed key told nothing; a renamed course not rewriting it, a changed seal said to be changed; lapsing once,
  not by hand, said by its date before the job, the course taken again with the next number. E2E: the certificate
  on the player after completion and its address answering that it is genuine.
- **Not done**: the certificate's PDF is not rendered in a test (the template's bindings are checked by the
  module standard); a reminder before a certificate lapses comes with mandatory training.
- **Next**: part 3b, mandatory training (assignments with due dates, overdue told once, renewal before a
  certificate lapses) and the training matrix.

### Implementation notes — part 3b, mandatory training and the matrix (2026-12-02)

- **An assignment** (`elearning.assignment`: a course, people, `dueDays`; draft → active → closed, for Learning
  managers only) is a small document, so that *Activate* is a step with its guard — a published course and at
  least one person — and its `after`, which applies it at once as the system. There is no hook after a save, so a
  person added to an active assignment is enrolled by the six-hourly job or by `POST …/assignments/:id/apply`.
- **Applying** (`applyAssignment`): each named, active person without a current enrolment on the course gets one —
  mandatory, due today plus `dueDays`; one enrolled by themselves and not finished becomes mandatory with that
  date; one who completed it by themselves counts, and is mandatory to keep. Since a lapsed enrolment is no longer
  current, **a lapsed certificate is enrolled again by the same rule** — the renewal. Different from §4c: the
  person is reminded 30 days before the certificate lapses and enrolled again when it does, not before — one
  current enrolment a person and course stays true.
- **Told once** (`tellPeople`, flags on the enrolment): overdue mandatory training emits
  `elearning.training.overdue` and notifies the person (`automation.notify`); a certificate within
  `EXPIRY_NOTICE_DAYS` of its end notifies its holder; texts in English and Bangla by the person's language.
- **The job**: every six hours per company — certificates lapse, assignments are applied, people are told.
- **The matrix** (`trainingMatrix`, `GET /api/v1/learning/matrix`, `?format=xlsx`; the page `elearning.Matrix`):
  the people and courses of the active assignments; a cell from the person's current enrolment (valid with its
  date, due or overdue with its date and progress), from a lapsed one when there is no other, *missing* when none
  exists yet; lapsed by the date whether or not the job has run; the totals.
- **Tests**: the notices in both languages; an assignment refused to learners, to a draft course and with nobody
  named; activation enrolling at once with the due date and not twice, the date written by nobody; a person added
  later enrolled when applied, by managers only; the matrix refused to learners, its cells and totals, its
  workbook; overdue told once with its event and notification, an expiring certificate told once; a lapsed
  certificate shown as lapsed, then enrolled again with a new date; a closed assignment asking for nothing. E2E:
  an assignment activated, the matrix showing the person due then valid, the person's card saying *Mandatory*
  with its date.
- **Left**: the manager told of overdue training, and assignments by department and employment type — both need
  Workforce, so they come with the bridge (part 4).
- **Next**: part 4, the bridge `elearning_hr`.

### Implementation notes — part 4, the bridge to Workforce (2026-12-02)

- **`@kosh/elearning_hr`** bridges Learning, Workforce and Appraisals (skills live in `hr_appraisal`), and is
  proposed when the three are installed.
- **A hook in Learning**: `elearning.assignment` got the method `extraPeople` (none by default), read by
  `peopleOf` — which `applyAssignment`, the matrix and the activation guard use. The bridge extends the assignment
  with `departments` and `employmentTypes` and overrides the method: the users of active employees in those
  departments, or with a running contract of those types. So a new joiner is enrolled by the same six-hourly round
  that keeps every assignment true, and an assignment may name nobody at all.
- **Skills**: the bridge extends the course with `skill` and `skillLevel`; the subscriber `elearning_hr.skills` on
  `elearning.course.completed` gives the person's employee record that level (`giveSkill`), unless they hold it or
  a higher one (by the level's progress).
- **The manager told**: the subscriber `elearning_hr.managers` on `elearning.training.overdue` — emitted once per
  enrolment — notifies the user of the employee's manager (`tellManager`), in their language.
- **Tests**: a department's people enrolled with nobody named, others not; an employment type; a new joiner
  enrolled by the server's round, once; the skill given, a higher level kept, handled once; the person and then
  their manager told, once each. Demo: the fire safety assignment for a department and a type, the course
  teaching a skill.
- **Step 10 (Learning) is complete, and with it RFC 0038.** Left out, as said in the notes above: documents as
  lessons, a cover picture, authors without the manager role, retaking a course before its certificate lapses,
  `elearning_portal` for customers and vendors (on request).

## 5. Open questions

1. The order of §2 — is Quality first right, or does Fleet or Campaigns matter more now?
2. ~~Restaurant (9) and Learning (10): wanted at all?~~ Answered: Restaurant built (2026-12-01); Learning wanted
   (2026-12-02), designed in §4c.
