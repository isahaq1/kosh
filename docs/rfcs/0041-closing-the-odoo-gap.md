# RFC 0041 — Closing the gap: what Odoo has inside its apps and Shutro ERP does not

Status: **accepted 2026-12-02** (the owner read the gap list of that day and answered "build")

## 1. Why

RFC 0038 lists the whole apps Odoo has and Shutro ERP did not; Learning, its last, is being built. On 2026-12-02
the code was searched for what is still missing **inside** the apps both have, and the owner asked for all of it.
This RFC is that list, with what each item must do to be *better* than Odoo's rather than a copy, the order, and
what cannot be finished without something from outside.

Not in this RFC, because code does not close them: use in production (the pilot of docs/pilot.md), an ecosystem,
more countries and languages, native mobile apps. Lists on phones are RFC 0033's addendum.

## 2. The list, in order

The order puts first what a trading and manufacturing group uses every day, and what needs no outside account.

| # | Area | What is built | Better than Odoo's because | Module |
| --- | --- | --- | --- | --- |
| 1 | Learning | Parts 3–4: certificates, mandatory training, the matrix, the bridges — **done 2026-12-02** | RFC 0038 §4c | `elearning`, `elearning_hr` |
| 2 | Projects | The **timesheet grid** (a week of hours by task, typed like a spreadsheet) and a **timer** started on a task — **done 2026-12-02** | The timer survives a closed tab and a second device (it is the server's); a week is submitted for approval in one step (RFC 0034's approval of hours) | `project` |
| 3 | Sales and CRM | **Sales teams** with members, targets and assignment of deals in turn or by load; **commission plans** | Commissions are computed by the server from invoiced and *paid* amounts by rules in the formula language of Payroll, shown to each salesperson with the lines behind every figure, and paid through a payroll input — not a spreadsheet | `crm`, `sales`, new `sale_commission` |
| 4 | Inventory | **Barcode operations on a phone**: receive, pick, pack, move and count by scanning, offline-tolerant; **batch and wave picking** | One scan screen for every operation, working without the network and replayed once (as the Counter does); a wave says the walk through the locations in order | `stock`, new `stock_barcode` |
| 5 | Manufacturing | **Subcontracting**: a bill made by a vendor from components we send; **engineering change orders** on bills | The components at the subcontractor are stock we still own, valued and counted; an ECO is approved through the Approvals engine and applies a bill's new revision on a date, with what changes shown as a difference | `production`, new `production_subcontract` |
| 6 | HR | **Onboarding checklists** per employment type; **employee referrals**; **lunch orders** | A checklist's steps are assigned to people (IT, HR, the manager) with due days and become activities, and a course (Learning) can be a step; a referral is paid as a payroll input once the hire passes probation | `hr`, `recruitment`, new `hr_lunch` |
| 7 | Sales and CRM | **Lead scoring**; **online appointment booking** | A score is explained (which facts gave how many points), never a black box; appointments use Working time and Agenda — real availability, rooms, round robin — and a public page like Surveys' | `crm`, new `appointment` |
| 8 | Accounting | **Deferred revenue and expenses** in general; **cheque printing** with a register of cheques; **multi-company consolidation** | Deferrals are a schedule on the invoice line posted by the server each period, reversed with a credit note; a cheque has a life (issued, handed over, cleared, bounced, cancelled) reconciled with the bank; consolidation eliminates inter-company balances with the entries shown | `accounting`, new `account_cheque`, `account_consolidation` |
| 9 | Marketing | **Automation journeys** (when this happens, wait, then send, branch on opened / clicked / bought); **social posts** | A journey is previewed on past data before it runs (as promotions are), and a person is never in it twice; social posting through adapters, with the test adapter | `marketing` |
| 10 | Counter | **Self-ordering** from a QR code at the table or a kiosk; hardware through a **device bridge** | A table's guests order on their own phones into the same tab the waiter sees, paid at the table or the register; the bridge is a small local program for scales, drawers and printers that the register talks to, instead of a box to buy | `pos_restaurant`, new `pos_self_order`, `device_bridge` |
| 11 | Inventory | **Carrier labels** from real carriers | The courier adapters of the Shop (RFC 0024) certified against real accounts with the certification kit (RFC 0034) | `website_sale`, `stock` |
| 12 | Communication | **Voice and video calls** in the chat; **phone (VoIP) integration** | Calls on WebRTC through LiveKit as CLAUDE.md foresees, started from a channel or a record; a phone provider behind an adapter, calls logged on the contact | `messaging`, new `voip` |

## 3. What needs something from outside

Built behind an adapter with a test provider, as payments and couriers were, and **not called done** until
certified on a real account:

- **11 carrier labels**: an account with each carrier (Pathao, Steadfast, RedX in Bangladesh; DHL or FedEx abroad).
- **12 calls**: a LiveKit server (self-hosted or cloud) — an RFC of its own before any code, since it adds a
  service to run; **phone**: an account with a VoIP provider.
- **10 the device bridge**: a real scale, drawer and printer to test with.
- **9 social posts**: developer accounts at each network; their review processes are slow.

Everything else needs nothing but this repository.

## 4. Rules

- The module standard (RFC 0023) and RFC 0038 §3 apply unchanged.
- **One item at a time**: its design as a section of this RFC first (models, rules, parts), then its parts, each
  with tests, docs, English and Bangla, and the full gate before the next.
- Money through Accounting by a bridge, people through Workforce, time through Working time: no item keeps a
  second copy of what another app owns.
- An item that turns out to need a decision of the owner stops there and asks.

## Item 2 — the timesheet grid and the timer (design, 2026-12-02)

### What a person sees

- **Projects › My week**: a week as a grid — a row per task, a column per day, the hours in each cell, typed like
  a spreadsheet (arrows, Tab, Enter; `1.5` or `1:30`). Under each day its total beside **what the person's working
  calendar expects** that day (Working time, RFC 0034 §2.4): a short day shows, a holiday shows. *Previous* /
  *Next* / *This week*; *Add a task* brings a row for any task one may log on; last week's rows are proposed.
- **The timer**: ▶ on a row starts it on that task; the page's header shows the running task and the time, with
  **Stop**. Stopping writes the hours on today's cell of that task.
- With **Projects billing** installed: cells of hours already submitted or approved are locked, and **Submit the
  week** sends every hour of the week still to submit for approval in one step.

### Better than Odoo's because

- **The timer is the server's**: started on one device and stopped on another, it survives a closed tab, a reboot
  and a lost phone — the server keeps when it started, the page only shows it. One timer a person: starting
  another stops and logs the first.
- **A forgotten timer does not log a night**: it is stopped at the end of the person's working day by their
  calendar (or after 12 hours without one), and says so on the line.
- **Expected against logged** on every day, from the same calendar leave and attendance use.
- **A cell is the truth of its lines**: a cell edits the one line behind it; a day with several lines on a task
  (each with its own description) shows their sum and opens them, never overwrites them.

### Models and rules

- `project.timer` — a person's running timer: the task, when it started, a note. One a person (a unique index);
  private to them (record rules), written only by the routes.
- No new model for the grid: it reads and writes `project.timesheet`, as the person, so every rule of timesheets
  (own lines, the project's members, Projects billing's lock on submitted hours) applies unchanged.
- A hook on `project.timesheet`, `lockedLines` (none by default): Projects billing answers with the lines that are
  submitted or approved, so the grid shows them locked without knowing why.
- Hours are a `Decimal`, a quarter of a minute is not logged: a stopped timer rounds **up** to the company's step
  (a Projects setting: 1, 5, 6 or 15 minutes; 1 by default).

### Routes

- `GET /api/v1/timesheets/week?date=` — the week of that day: its days with what is expected, the rows with their
  cells (hours, how many lines, locked), the totals, the running timer.
- `PUT /api/v1/timesheets/cell` `{ task, date, hours }` — sets a cell: creates, changes or removes its one line;
  refused when the cell has several lines or a locked one.
- `GET | POST /api/v1/timesheets/timer`, `POST …/timer/stop`, `POST …/timer/discard`.
- `POST /api/v1/timesheets/week/submit` `{ date }` (Projects billing) — submits the week's hours still to submit.

### Parts

1. The timer (model, routes, the forgotten-timer rule, the rounding setting) and the week's routes.
2. The page *My week*: the grid with the keyboard, expected hours, the timer in its header; English and Bangla.
3. Projects billing: locked cells and *Submit the week*.

### Implementation notes — item 2 (2026-12-02)

- **The rules, as pure functions** (`modules/project/src/timesheets.ts`): `parseHours` (`1.5`, `1,5`, `1:30`),
  `roundUpHours` (seconds up to the company's timesheet step — the existing *Timesheets in steps of* setting, a
  hundredth of an hour without one — so no new setting was needed), `timerEnd` (stopped the same day within 12
  hours: when stopped; otherwise forgotten: the end of that day's working hours, or midnight or the 12-hour cap
  for one started after hours).
- **`project.timer`**: the task, when it started, a note; one a person (a unique index), read by its person only,
  private to the routes (`privateModels`). Starting one stops and logs the running one. Stopping logs **as the
  person** — so what they may not log is refused — on the day the timer started in the working calendar's time
  zone: added to that day's one line of the task, else a new line (with the note, and *timer stopped by itself*
  when it was forgotten).
- **The week** (`GET /api/v1/timesheets/week`): the person's lines grouped by task into cells (hours, how many
  lines, locked), last week's tasks proposed empty, each day's logged against expected from `scheduleOf` (Projects
  now depends on Working time), the running timer. It opens a system scope for the calendar and the step, so the
  route is declared writing — a first version did not, and failed on its first call, found by the test.
- **A cell** (`PUT …/cell`): creates, changes or removes its one line as the person; a cell with several lines is
  refused (409 `several-lines`), a locked one too (409 `locked`); hours off the company's step are refused by the
  timesheet's own check.
- **Locks and submitting** (Projects billing): `project.timesheet` got the hook `lockedLines` (none by default);
  Projects billing overrides it with the hours that are submitted or approved. `GET | POST
  /api/v1/timesheets/week/submit` says what of a week is still to submit and submits it in one step, each line
  taking its own `submit` step.
- **The page** *Projects › My week*: the grid with arrows / Enter between cells, the footer of logged against
  expected, the timer with its clock counted on from the server's seconds, ▶ on each row, *Add a task*, *Submit
  the week* when Projects billing answers; English and Bangla.
- **Tests**: the three rules; the week empty then filled, a cell created, changed and removed, refused when not
  hours; several lines summed and not overwritten; a week private to its person, last week's tasks proposed; the
  timer one a person, private, logged at 0.84 h for fifty minutes, replaced, discarded; a forgotten timer logged
  on its day and capped; the step kept by the timer and by a cell; with Projects billing a week submitted in one
  step and its cells locked. E2E: two tasks added, hours typed with Enter and the arrow, kept after a reload, the
  timer started, still running after a reload, stopped into the grid; Bangla.
- **Left out**: a timer started from a task's own form or the palette (it is started from the grid); splitting a
  timer across midnight (it is logged on the day it started).

## Item 3 — sales teams and commission plans (design, 2026-12-02)

### Sales teams (in Pipeline, `crm`)

- `crm.team` — a name, its **leader**, its **members**, how new deals are given out (`manual`, **in turn**, or
  **to whoever has the fewest open deals**), and a monthly target.
- A deal has a team. A new deal without a salesperson — typed in, or made by a website form — is **assigned by
  the server** by the team's rule, among the members who are active; who got it and why is on the deal's history.
- A team's **leader reads and reassigns** its deals (a record rule); members keep seeing their own and the
  unassigned, as today. The team is carried from the deal to the quotation made from it.
- Better than Odoo's because the rule is the server's and explained — *in turn: after Rahim* — and a member who
  is away (Approvals' *Away*, Workforce's leave) is skipped when those apps are installed, through a hook.

### Commission plans (a new app, `sale_commission`, on Sales and Accounting)

- `commission.plan` — what is paid for: the **untaxed amount** or the **margin** of invoices, counted when they
  are **invoiced** or — the default — when they are **paid**, per month or quarter; and its **tiers**: from this
  much of the period's total (an amount, or a share of the person's target), this rate.
- `commission.assignment` — a plan given to a salesperson from a date, with their target.
- `commission.statement` — a salesperson's period: **made by the server** from the posted invoices of their
  orders, one line per invoice with the amount that counts, the tier it fell in and the commission; credit notes
  count against it (a clawback, also in a later period). Draft → approved by a Sales manager (never their own) →
  paid. A salesperson reads **their own** statements, with every line; nobody types a figure.
- Different from the list in §2: rates are **tiers kept as data**, not formulas in Payroll's language — a tier
  table is what a salesperson can check by hand, and it keeps the app free of Payroll.
- Better than Odoo's because commission follows **money received**, not orders hoped for; every figure has its
  lines; a credit note takes commission back by itself.

### Bridge to Payroll (`sale_commission_payroll`)

An approved statement becomes a **payroll input** of the person, once; the statement is paid when the payroll
run that carries it is approved.

### Parts

1. Sales teams: the model, assignment in turn and by load with its reason, the leader's rule, the team on
   quotations; English and Bangla.
2. `sale_commission`: plans with tiers, assignments, statements computed from paid invoices with their lines,
   approval; the salesperson's own view.
3. Credit notes clawed back, the statement printed, the Payroll bridge.

### Implementation notes — item 3, part 1: sales teams (2026-12-02)

- **`crm.team`** (Pipeline › Configuration › Sales teams, set up by Pipeline managers): a leader, members, how
  new deals are given (*By hand*, *In turn*, *To whoever has the fewest open deals*), *Takes new enquiries*, a
  monthly target. A deal has `team` and `assignedWhy`.
- **Given by the server** (`assignDeal`, the subscriber `crm.assign` on the deal's change events): a deal that is
  open, has a team and no salesperson gets one — the team's row locked, so two deals arriving together go to two
  people. *In turn*: the member after the last one given to, by the members' order; *by load*: the fewest open
  deals, the earlier on a tie (`nextMember`, a pure function). The deal says *In turn in Field sales: after Rahim*
  or *Fewest open deals in Key accounts (1)*; that text is the server's. A deal handed back — its salesperson
  cleared — is given again. There is no hook after a save, so it happens within seconds, not in the save itself.
- **The leader** reads and reassigns the deals of the teams they lead (a record rule on `team.leader`); other
  salespeople keep their own and the unassigned.
- **Enquiries nobody typed in**: deals from website forms (`website_crm`) and from chats (`livechat_crm`) go to the
  first team that takes new enquiries (`intakeTeam`), and so to a member by its rule.
- **Quotations** (`sale_crm`): a quotation carries the team of its deal (a stored computed field).
- **Away members**: `crm.team` has the hook `awayUsers` (none by default) that `assignDeal` skips; no app answers it
  yet — Workforce's leave and Approvals' *Away* are to be bridged.
- **Tests**: who is next, as a pure rule; teams set up by managers only; in turn with its reasons, a deal taken by
  hand left alone, one handed back given again; by load; by hand and an empty team giving to nobody; the leader
  reading and reassigning their team's deals and no other, the reason written by nobody; the team that takes
  enquiries. E2E: a deal of a team given within seconds, its form saying who and why.
- **Next**: part 2, commission plans.

### Implementation notes — item 3, part 2: commission plans (2026-12-02)

- **`@kosh/sale_commission`** (the app *Commissions*): `commission.plan` with `commission.plan.tier`,
  `commission.assignment`, `commission.statement` with `commission.line`. Roles `sale_commission.user` (own
  statements, by record rules) and `sale_commission.manager`.
- **`computeStatements(su, date)`**: for each assignment running in the period of `date` (the plan's month or
  quarter), a draft statement is made, or made again; an approved or paid one is left. Candidates are the posted
  customer invoices and credit notes whose order's salesperson is the person, since the assignment began and up to
  the period's end, on no statement yet (`commission.line` is unique by document). An invoice counts on the day
  of its last payment once paid in full, or on its own date, by the plan; its base is what its product lines
  booked, in the company's currency — at the order's margin percent for a margin plan.
- **The rate** is the tier reached by the period's total (`tierFor`, pure): the highest tier whose start is met,
  by the amount or by its share of the target; it applies to the whole period.
- **Clawback, changed while testing.** The first rule counted every credit note against the period it fell in —
  so a credit note in a weak month, where no tier was reached, took nothing back. Now: a credit note of an invoice
  counted in the same statement counts against it; of an invoice on an earlier statement it is a line at that
  statement's rate (`rateThen`), summed in `takenBack` and kept out of the new period's tier; of an invoice not
  counted yet it waits.
- **Steps**: `approve` (emitting `commission.statement.approved`), `pay`, `reopen` — each refused to the
  statement's own salesperson, so a manager who sells does not approve their own. Managers have the write right the
  steps need; every figure is a field only the system writes.
- **Tests**: periods and tiers as pure rules; a paid invoice counting and an unpaid one not, the higher tier
  applying to all once the second is paid; the statement read by its salesperson only, typed and made by nobody,
  not approved by its own salesperson, approved by another manager with its event; an approved statement
  unchanged and a later payment caught up by the next period, once; a credit note of an invoice an earlier
  statement paid taking back at 5 % in a 2 % month; a credit note within the same statement.
- **Different from the design**: tiers are data, not formulas (as said in the design); the statement's print
  template is there, its PDF not rendered in a test.
- **Next**: part 3, the Payroll bridge.

### Implementation notes — item 3, part 3: the Payroll bridge (2026-12-02)

- **`@kosh/sale_commission_payroll`** bridges Commissions and Payroll (it also depends on Workforce, for the
  employee of a user). It adds two fields and no model: the plan's `payrollCode` (capitals, digits and `_`,
  `COMMISSION` by default) and the statement's `payrollInput`, written by the system only.
- **Three subscribers on the outbox**, each as the system: `commission.statement.approved` makes the input —
  the statement's row locked, so twice the event is once the input —; `commission.statement.reopened` (a named
  event added to Commissions for this) unlinks it; `payroll.run.approved` pays the approved statements whose
  input's date is inside the run's period and whose employee has a payslip in it, found in one query.
- **The input is dated the day of the approval**: commission of November approved on 5 December is paid by
  December's run. Payroll's engine already sums a month's inputs per code as `INPUT_<CODE>`; nothing was
  changed in Payroll.
- **Not an employee, or nothing to pay**: no input; *Mark as paid* stays the manager's.
- **Tests**: the input made once under the plan's code for the employee, not writable by a manager; no input
  for a salesperson who is not an employee; reopened and approved again; a run of another period and a run
  without the person paying nothing, the run that carries it paying once.
- **Left out**: a salary rule is not installed by the bridge — the company's structure decides where
  commission sits (taxable, before or after provident fund); the docs give the rule to add.
- **Item 3 complete.** Next: item 4, barcode operations on a phone with batch and wave picking.

## Item 4 — barcode operations on a phone, batch and wave picking (design, 2026-12-02)

A new module, `stock_barcode` (the **Scanner**), on Stockroom. Stockroom keeps every rule — reservations, lots,
backorders, never below zero —; the Scanner is another way to fill in *Done* and to validate.

### What a person sees

- **One screen for every operation**, made for a phone held in one hand: the warehouse's work by kind (receipts,
  picks, packs, deliveries, internal moves, counts, batches), then the transfer as large lines — product, the
  location it is reserved in, *done / expected* — with the scan box keeping the focus. A hardware scanner types
  into it; the phone's camera reads a code where the browser can (`BarcodeDetector`, no dependency).
- **A scan** is a product's barcode (one more, or `3*` then the code as at the Counter), a lot or serial number
  (that lot, on its line), or a location. A line turns green when it is complete; a scan that fits no line says
  so in words and with a sound, and changes nothing.
- **Validate** shows what is missing first: lines not scanned at all go to a **backorder**, never validated in
  full by mistake.
- **Move** without a transfer: scan the location it is in, the product, the location it goes to — an internal
  transfer is made and validated in one step.
- **Without the network** the scans are kept on the device and sent when it is back, each **once** (a device
  reference per scan, as the Counter's sales); what the server refuses then is listed with its reason.

### Batches and waves

- A **batch** is several confirmed transfers of one warehouse and kind picked in one walk by one person. Its
  **walk** is the reserved quantities of all of them, by location in walking order (a location's *Walk order*,
  then its name), each stop saying how many of which product and lot, and **for which transfer** (a tote number
  per transfer) — picked once from the shelf, sorted as it is picked.
- A **wave** is a batch made by a **rule**: the warehouse, the kind, the carrier, scheduled up to a day, at most
  so many transfers and lines. Run by hand (*Make a wave*, previewed first) or on a schedule; only transfers
  whose stock is fully reserved are taken, the others are named with what they wait for.
- A batch is **done** when each of its transfers is validated — each with its own backorder for what was short.
  A transfer is in one open batch at a time, and leaves it when cancelled.

### Better than Odoo's because

- The scan screen works **offline and replays once**; Odoo's barcode app needs the connection.
- The walk is **ordered and says the tote**; a wave **says what it left out and why**.
- An unscanned line is **never validated silently**.
- It is part of the product, not a paid extra app.

### Models and rules

- `stock.location` gains `barcode` (unique) and `walkOrder`; `stock.picking` gains `batch` and `tote`.
- `stock.batch`: number, warehouse, kind, responsible, the rule that made it, transfers; draft → in progress →
  done, or cancelled. `stock.wave.rule`: the criteria above.
- `stock.scan` (private, the server's): the device reference (unique), the transfer, the line, the barcode, the
  quantity, who and when, and whether it was applied or why not — the trail of a transfer's scanning.
- A scan **adds to `quantityDone`** of the first open line of that product, never beyond the line's quantity (a
  receipt may be told to accept more by a Stockroom manager's setting, off by default); a lot adds to the
  transfer's lot lines. Everything as the scanning user: Stockroom's access and record rules apply.
- A transfer the Scanner has touched has `quantityDone` **0, not empty,** on its unscanned lines at validation —
  empty means *all of it* in Stockroom.

### Routes (`/api/v1/scanner`)

- `GET work?warehouse=` — the open transfers and batches with their lines, the barcodes and the reserved
  locations, small enough to keep on the device.
- `POST scans` — a list of scans, each applied once by its device reference; the answer per scan.
- `POST pickings/:id/validate` — what is missing (`?preview`), then validated with its backorder.
- `POST moves` — the three-scan internal move.
- `GET batches/:id/walk`, `POST batches/:id/start | done`, `POST waves/:rule/preview | make`.
- Counts keep Stockroom's `counts/:id/scan`, reached from the same screen.

### Parts

1. `stock_barcode`: location barcodes, `work`, `scans` applied once, validation with the rest as a backorder; the
   Scanner page with the device's queue; English and Bangla.
2. Batches: the model, the walk with totes, done; wave rules with their preview and schedule.
3. The three-scan move, counts from the Scanner, the camera, lots and serial numbers scanned on receipts.

### Implementation notes — item 4, part 1: the Scanner (2026-12-02)

- **`@kosh/stock_barcode`** declares itself a bridge of Stockroom alone, so it is installed whenever Stockroom
  is. It adds `barcode` (unique) and `walkOrder` to locations, `scanned` to transfers (the system's), and the
  private model `stock.scan` — left out of the activity log, as it is a log.
- **`applyScan`** runs as the user. The device reference is looked up first (unique index): a replay gets the
  first answer. A lot's name is tried among the transfer's products, then the products' barcodes. The line is
  the first of that product where *done + scanned ≤ quantity*; none: refused as beyond the transfer. Out of
  stock, a scanned lot must be among the line's reservations; into stock, it is listed on the transfer's lot
  lines. Every scan is kept, counted or not, with its reason.
- **Validation** sets *Done* to 0 on the lines still empty, then runs Stockroom's own `validate` — its guards,
  backorder and stock moves unchanged. A refusal rolls the zeros back with the request.
- **The page** keeps its queue in `localStorage` (a queue of its own, not the general offline queue: scans go in
  one batch route, in order), sends on every scan, on `online` and every 15 s, shows a guess on the line while
  a scan waits and the server's figure once answered, and keeps the last work for a screen without network.
- **Tests**: `3*` parsing; the work with lines and barcodes; a scan once however often sent, several in one
  request in order, the overflow refused; unknown, not on the transfer and invalid refused with nothing
  changed and every scan kept; preview writing nothing, validation leaving the unscanned line to a backorder
  with the stock in; a delivery's reserved place; the role, the private model and the system's mark. In the
  browser: scanned with Enter, refused in words, a scan made offline counted once back, the review dialog and
  the backorder; Bangla at phone width without sideways scroll.
- **Different from the design**: a transfer needs its warehouse to be on the Scanner (as on *My operations*);
  over-receipt by a manager's setting is left out — a receipt takes what was ordered; new lots and serial
  numbers on receipts come with part 3.
- **Next**: part 2, batches and waves with the walk.

### Implementation notes — item 4, part 2: batches and waves (2026-12-03)

- **Models**: `stock.batch` (numbered `PICK/{year}/` — Production's schedule batches are `BATCH/`, draft → in progress → done, or cancelled; chatter, a
  picking-list print template, the event `stock.batch.done`) and `stock.wave.rule` (a master, archivable, with
  an import template). Transfers gain `batch` and `tote` — the tote is the system's.
- **Start** refuses an empty batch and one with a transfer that is not confirmed or is of another warehouse or
  kind, then numbers the totes by scheduled date. **Cancel** frees the open transfers.
- **The walk** (`walkOf`) reads the reservations of the batch's confirmed transfers and groups them by place,
  product and lot, ordered by the location's walk order and name; each stop lists the quantity per tote. What
  comes from outside (a receipt) has no stop.
- **A scan in a batch** (`scanInBatch`) picks the first transfer by tote with room for that product (a lot's
  name stands for its product), then goes through the same `applyScan` — once by its device reference, every
  rule of part 1 unchanged — and adds the tote to the answer.
- **Finish** (`finishBatch`) validates the transfers with something picked through part 1's validation (an
  untouched line to the backorder), takes the transfers with nothing picked out of the batch, and runs the
  batch's own `finish`. With nothing picked at all there is nothing to finish: the batch is cancelled from
  its form.
- **Waves**: `planWave` is what a rule takes now and what it leaves with the reason; `makeWave` makes the draft
  batch; the hourly run makes one per automatic rule that has none open. A transfer in an open batch is not
  taken again.
- **The page**: the warehouse's open batches above its transfers; the batch screen with the walk, the totes
  and the scan box; the device's queue now sends the scans of one target together, in their order.
- **Tests**: start refused when empty or mixed, totes numbered, a cancelled batch freeing its transfer; the
  walk in walking order with the quantity per tote; scans filling tote 1 then tote 2, once, the overflow and an
  unknown code refused; finishing with two validated and one freed, a preview writing nothing; a wave taking
  the oldest two, leaving one for stock and one for the next wave, not taking what is in an open wave, the
  hourly run making none while one is open; the roles. In the browser: a batch started, walked, scanned into
  its totes and finished with a backorder.
- **Different from the design**: a wave takes whole transfers, never single lines of them — a transfer is
  never split silently —; a rule's schedule is hourly, not a time of day.
- **Next**: part 3 — the three-scan move, counts from the Scanner, the camera, new lots on receipts.

### Implementation notes — item 4, part 3: moves, counts, lots, the camera (2026-12-03)

- **The move** (`moveByScan`, `POST /api/v1/scanner/moves`) makes an internal transfer as the user, confirms
  it, and refuses with a 409 when its stock is not fully reserved — thrown, so the transfer just made is rolled
  back with the request —, then validates it and keeps a `stock.scan` with the device reference: the same
  reference again answers the same transfer.
- **Lots on receipts**: a scan may carry `lot`. Into stock, a tracked product without one is refused
  (`needs-lot`); with one, the transfer's lot line is made or added to — by the lot when it exists, by its name
  when it is new, Stockroom making it at validation. A serial number takes one unit and is refused when listed
  on the transfer or known for the product, also when scanned by its own label.
- **Counts**: `work` lists the counts in *Counting* whose location is in the warehouse; the count screen posts
  to Stockroom's existing count route.
- **The camera** is one component used by every scan box, shown only where `BarcodeDetector` exists.
- **Tests**: a move changing the stock's place once, replayed without moving twice; every refusal in words
  with no transfer left and the stock unchanged; a lot receipt refused without its lot, scanned in two goes
  onto one lot line, the lot made at validation and scanned by its label on the next receipt; serial numbers
  one at a time, each once; counts listed only once started. In the browser: a move with an unknown place said
  and then done, the count on the shelf it went to.
- **Different from the design**: a move and a count need the network (the server decides whether the stock is
  there; the count route keeps no device reference) — only transfer and batch scans wait on the device —;
  tracked products are not moved by scanning, since a scan cannot say which lot leaves; over-receipt by a
  manager's setting is left out. The camera is not exercised by a test: the test browser has no camera.
- **Item 4 complete.** Next: item 5, subcontracting and engineering change orders.

## Item 5 — engineering change orders and subcontracting (design, 2026-12-03)

Production already has what both stand on: bills of materials with **versions**, review and approval, effective
dates, and *Revise* — a copy of a bill as its next version, in draft (RFC 0031). What is missing is the document
around a change, and a bill made by somebody else.

### Engineering change orders (in `production`)

- An **ECO** (`production.eco`, numbered `ECO/{year}/`) says **why** a bill changes: a title, the reason (cost,
  quality, supply, regulation, a customer's request), the bill it changes, who asks, and the date the change
  takes effect.
- **Draft the change** makes the bill's next version through *Revise* and ties it to the ECO; the engineer edits
  that draft bill as any bill.
- **The difference** is computed by the server between the bill in use and the draft, and kept on the ECO:
  components **added**, **removed** and **changed** (quantity, unit, loss), operations likewise, and what the
  change does to the **unit cost** (rolled up from today's costs, old against new). It is refreshed whenever the
  ECO is opened in draft, and frozen when it is submitted.
- **Approval** goes through the Approvals engine (a policy on `production.eco`, the Production manager by default;
  companies add levels). Nobody approves their own ECO.
- **Applied on its date**: on the effective date — at once when it is today or past — the server activates the new
  version from that date and ends the old one the day before. Production orders already confirmed keep the bill
  they were confirmed with; the ECO lists the open orders still on the old version, so that somebody decides.
  Applied once; an applied ECO does not change.
- Better than Odoo's because the difference is the server's (not a screen comparison), the cost effect is on the
  approval, and the change starts on a date instead of the moment somebody clicks.

### Subcontracting (a new bridge, `production_subcontract`, on Production, Purchase and Stockroom)

- A bill may be **subcontracted** to one or more vendors (`subcontractors` on the bill). Each such vendor gets a
  **location of its own** under *Subcontracting* (internal: the stock there is still ours, counted and valued).
- A **purchase order** line for a subcontracted product, to one of its subcontractors, confirmed: the server
  makes a **subcontract order** (`production.subcontract`, once per line) — what the vendor makes, how much, the
  components the bill asks for — and a **transfer of the components** from our stock to the vendor's location.
- **Receiving** the finished product (the purchase receipt) consumes the components at the vendor's location in
  the bill's proportion for what was received, and brings the product into stock. A partial receipt consumes
  its share; what the vendor still holds stays visible as stock at their location.
- **What it costs**: the components consumed at their cost plus the vendor's price on the order (with Stockroom's
  accounting installed, through its valuation).
- The subcontract order says where it stands: components to send, sent, received in part, received; and what the
  vendor **still holds** of each component — returned by an ordinary transfer back.
- Better than Odoo's because the components at the vendor are ordinary stock in an ordinary location (counted,
  valued, moved like any other), the order shows the vendor's balance, and nothing is consumed that was not sent.

### Parts

1. ECOs: the model, *Draft the change*, the difference with the cost effect, approval, applied on its date; the
   screens in English and Bangla.
2. `production_subcontract`: subcontractors on bills with their locations, the subcontract order from a confirmed
   purchase line with the components' transfer, consumption at receipt, the vendor's balance.
3. The cost of what was made by a subcontractor, with Stockroom's accounting.

### Implementation notes — item 5, part 1: engineering change orders (2026-12-03)

- **In `production`** (`eco.ts`): `production.eco` (numbered `ECO/{year}/`, draft → under review → approved, or
  cancelled from draft) and `production.eco.change`, the difference, read-only to everybody.
- **Draft the change** runs Production's `reviseBom` as the system — whoever may write a change order drafts its
  version, also without the right to make bills — and ties the version to the order.
- **The difference** (`compareBills`) compares the two versions' figures, components by product and operations
  by name and work centre; `refreshEco` writes it with both unit costs (the bills' own roll-up) and the count of
  open orders, as the system, while the order is a draft or being submitted.
- **Approval is the bill's**: submitting the order dates the new version and submits it to the bill's review;
  the bill's `approve` and `reject` call `billDecided`, which approves the order — ending the version in use
  the day before (or setting it inactive when it started later than that) — or returns it to draft. There is
  no second approval of the order itself, and no job: the dates decide which version a day takes.
- **`validBom` changed**: a draft that is the new version of a waiting order is never the bill of a day. It
  mattered in companies that use draft bills without approval, where the copy would have been taken at once.
- **Tests**: drafted once, nothing to submit without a difference; the difference of a changed and an added
  component and a changed operation, the costs 330 and 278, not typed by a manager; the version not used while
  the order waits; submitted into the bill's review with its date, not approved by a click on the order;
  approved, v1 ends the day before and each day takes its version; sent back, a draft again; the roles. In the
  browser: an order written, the change drafted, the version edited, submitted with its difference.
- **Different from the design**: the order has no approval policy of its own — it is approved by the bill's,
  so that one decision is taken once —; the change is "applied" by dates, not by a job on the day.
- **Next**: part 2, subcontracting.

### Implementation notes — item 5, part 2: subcontracting (2026-12-03)

- **`@kosh/production_subcontract`** bridges Production and Purchase (with Purchase ↔ Stockroom). It adds
  `subcontractors` to bills, `subcontractor` to locations and `subcontract` to transfers, and the models
  `production.subcontract` (`SUB/{year}/`, unique per purchase line, a stored status) and
  `production.subcontract.component` (required and consumed by the server; *the vendor holds* computed on read
  from the quants at the vendor's location).
- **Locations**: Stockroom keeps every internal location in a warehouse, so a vendor's location is made per
  vendor and warehouse, under a *Subcontracting* parent of that warehouse, outside its stock root.
- **The order** is made by a subscriber on `purchase.order.confirmed`, as the system, for lines whose product has
  a bill — active, or a draft where bills need no approval — valid today with the vendor among its
  subcontractors; the components come from Production's `componentNeeds`; the send transfer is confirmed.
- **Consumption** overrides Stockroom's `validated`, which runs inside the receipt's validation: received
  quantities per purchase line (done, in the product's unit, returns left out) consume the components' share
  through a confirmed and validated transfer into Production. When it is not fully reserved the server throws,
  and the whole receipt is not validated. The event `production.subcontract.received` follows.
- **Cancellation** follows `record.changed` on purchase orders (`changeEvents`): a cancelled order's unsent
  transfers are cancelled, releasing their reservations; the stored status says *cancelled*.
- **Tests**: the order made once with its components and its reserved transfer to the vendor's own location; a
  receipt refused before sending with stock unchanged; sent, a receipt of one in four consuming a quarter with
  the status in part, the backorder consuming the rest, two events; a cancelled order's transfer cancelled and
  its reservation released; no subcontract for another vendor; nothing written by hand; Stockroom reads. In the
  browser: the order on Production › Subcontracting, its components sent from their transfer, then held.
- **Different from the design**: the vendor's location belongs to a warehouse (Stockroom's rule); returns of the
  finished product to the vendor do not give components back; the cost — components consumed plus the vendor's
  price — is part 3, with Stockroom's accounting.
- **Next**: part 3, the cost of what a subcontractor made.

### Implementation notes — item 5, part 3: the cost of what a subcontractor made (2026-12-03)

- **`@kosh/production_subcontract_account`** bridges subcontracting and Stockroom's accounting (depending on
  Purchase ↔ Stockroom's accounting, which values receipts at the order's price). It adds the subcontract
  order's `componentValue` and the consumption's `subcontractEntry`, both the system's.
- **Order-independent**: subcontracting now links each consumption to the receipt that caused it
  (`subcontractReceipt`). The bridge overrides `validated` after both modules — the receipt valued, the
  consumption validated and valued — and carries every consumption of the validated receipts that has no entry
  yet: its layers' value, debit the product's stock account, credit Work in progress, posted; the receipt line's
  layer (made if the receipt was valued at nothing) and the average cost updated as `stock_account`'s landed
  costs do. FIFO products keep it in their layer.
- **Tests**: sending moves no value; one board of four valued 80 + 30 = 110 with its average cost, Work in
  progress back to zero, Inventory 380; the other three 330, the average 110, Inventory 620 equal to Stockroom's
  valuation; asked again, nothing posted; the order's components' value 120.
- **Item 5 complete.** Next: item 6, onboarding checklists, referrals and lunch.

## Item 6 — onboarding checklists and referrals (design, 2026-12-03)

Lunch orders stay an open question (§5, question 2): they are left out until someone asks for them.

### Onboarding and offboarding (a new module, `hr_onboarding`, on Workforce)

- A **plan** (`hr.onboarding.plan`) is a checklist for joining — or leaving — : its steps, for which employment
  types and departments (all when none), its kind (onboarding or offboarding) and an **owner** in HR.
- A **step** says what is to be done, **who does it** — the employee, their manager, their coach, the plan's owner,
  or a named person (IT, the front desk) — and **when**: so many days from the start date, before it when negative
  (the laptop ordered five days before the first day).
- **Started by itself**: when an employee's contract starts running, the plan that fits its employment type and
  department starts, once; when it ends, the offboarding plan. HR can also start a plan by hand.
- **Each step is an activity** of the person who does it, on the employee's record, with its deadline: it appears
  in their activities and on Today, they are told as for any activity, and they mark it done where they work. The
  checklist reads its steps' done state from the activities: nothing is ticked twice.
- A step whose person cannot be found (a manager without a user) goes to the plan's owner and says why.
- **Progress** on the checklist and the employee's record; overdue steps toned; the checklist is done when every
  step is.
- Better than Odoo's because the steps are real activities of the right people with dates before the first
  day, started by the contract itself, and offboarding is the same thing.

### Referrals (a new bridge, `hr_referral`, on Hiring, Workforce and Payroll)

- An opening may carry a **referral bonus**; an applicant may be **referred by** an employee.
- Hired, a referred applicant makes a **referral** (`hr.referral`): who referred, who was hired, the bonus, and
  the day it is due — the end of the probation the company sets (three months by default).
- **Paid once through payroll**: on its due day, if the person hired is still employed, the referral becomes a
  payroll input of the referrer (code `REFERRAL`, read by a salary rule as `INPUT_REFERRAL`), once; if they left
  before, the referral lapses and says why.
- Better than Odoo's because the bonus is paid by payroll on the day the hire proves out, never twice, and a
  referral of someone who left early lapses by itself.

### Parts

1. `hr_onboarding`: plans and steps, checklists started by contracts or by hand, steps as activities, progress;
   English and Bangla.
2. `hr_referral`: referral bonuses on openings, referred applicants, referrals made at hire, due at the end of
   probation, paid once as a payroll input or lapsed.

### Implementation notes — item 6, part 1: onboarding and offboarding (2026-12-03)

- **`@kosh/hr_onboarding`** declares itself a bridge of Workforce alone, so it comes with it. Models: plans and
  their steps (masters with import templates), checklists (`ONB/{year}/`, draft → started, a stored status not
  started / in progress / done and a progress) and their steps.
- **Started** by a subscriber on `record.changed` of contracts (`changeEvents: ['hr.contract']`): running starts
  the fitting onboarding plans, ended the offboarding plans, each once per contract (a partial unique index on
  contract and plan). By hand, an HR manager writes a draft and runs **Start** (`begin`), or calls
  `POST /api/v1/onboarding/start`; the guard refuses a plan without steps or already under way for the person.
- **Steps are activities** (`mail.activity`, the To-do type) on the employee's record, made as the system with
  `mail.activity.assigned` so the person is told; a step's `done` is a stored compute of its activity's.
- **Who reads**: checklists and steps carry record rules — the employee, their manager, the steps' people; HR
  managers all. Completing an activity needs reading the employee, which every Employee (`hr.user`) may.
- **Tests**: the named person required; a running contract starting the plan of its type once with four
  activities of four people and their deadlines (one five days before); done on the activity, done on the
  checklist, nobody else completing it; another type starting nothing; a person without a user given to the
  owner with the reason; an ended contract starting the leaving plan from its end date; who reads which
  checklist; a draft started from the form, once, not edited once started. In the browser: written, started, the
  step done in the employee's chatter, the checklist done.
- **Different from the design**: a course as a step (Learning) is left for the `elearning_hr` bridge.
- **Next**: part 2, referrals.

### Implementation notes — item 6, part 2: referrals (2026-12-03)

- **`@kosh/hr_referral`** bridges Hiring and Payroll. It adds `referralBonus` to openings, `referredBy` to
  applicants, the company setting `referralMonths` (3) in App settings, and `hr.referral` (`REF/{year}/`, unique per
  applicant; waiting, paid or lapsed — all the system's).
- **Made** by a subscriber on `record.changed` of applicants (`changeEvents`), as the system, once the applicant
  has an employee, a referrer who is not themselves, and an opening with a bonus.
- **Settled** by `settleReferrals(day)` every six hours and on demand: the person hired read by id (a search
  hides archived employees, which is what is asked), paid as a `REFERRAL` payroll input of the referrer and the
  event `hr.referral.paid`, or lapsed with the reason.
- **Tests**: months added to the month's last day; a referral made once, none without a referrer or a bonus;
  nothing paid before its day, paid once on it; a hire archived before lapsing it with the reason; the referrer
  reading their own, nobody writing one, HR managers settling. In the browser: a bonus on an opening, a referred
  applicant hired, the referral waiting.
- **Item 6 complete** but for lunch orders, left until someone asks for them (§5, question 2). Next: item 7,
  lead scoring and appointments.

## Item 7 — lead scoring and appointment booking (design, 2026-12-03)

### Lead scoring (in Pipeline, `crm`)

- A **scoring rule** (`crm.score.rule`) gives points for a fact about a deal: a field (the source, the country of
  its customer, the expected revenue, whether it has an email or a phone, its team), a comparison and a value —
  written with the condition builder's domains, as record rules and automation conditions are —, and the points,
  positive or negative.
- The server keeps each deal's **score** (the sum of the rules it matches, never below 0) and **why**: one line
  per rule that gave points (`+20 Came from the website`, `−10 No phone number`). Recomputed when the deal or a
  rule changes; open deals only.
- The board and list show the score, sort and filter by it; a team may give its new deals **by score** — the
  highest first to whoever is next.
- A rule is **previewed on past deals** before it is switched on: how many it would have matched, and the share
  of those that were won against the share of all — so a rule that does not tell winners apart is seen as such.
- Better than Odoo's because the score is explained line by line, not a predicted number nobody can question, and
  a rule shows its worth on the company's own history first.

### Appointments (a new app, `appointment`, on Agenda and Working time)

- An **appointment type** says what is booked: its length, who takes it (named people, one or in turn), a room
  when it needs one, how far ahead it may be booked and with how much notice, a buffer between two, and the
  questions asked (name, email, phone, a note).
- **Real availability**: the slots offered are the hosts' working hours from Working time — holidays and personal
  days off out — less their Agenda events (private ones too, as busy), less the buffer, in the visitor's time
  zone. A room that is taken hides the slot.
- A **public page** without a sign-in, like Surveys': the days with free slots, the slots of a day, the form. The
  server books — the slot checked again in the booking's own transaction, so two people never get the same —,
  makes the Agenda event with its attendee and sends the confirmation with an `.ics` (Agenda's own) and a
  **secret link to cancel or move** it, until so many hours before.
- In turn: the host with the fewest bookings that week among those free takes it.
- With Pipeline installed (`appointment_crm`), a booking by somebody unknown makes a deal for the team that takes
  enquiries, once per email and type.
- Better than Odoo's because availability is the calendars people really keep — Working time and Agenda, rooms
  included —, a slot cannot be sold twice, and the visitor moves their own booking without an account.

### Parts

1. Lead scoring: rules, the score with its reasons, the preview on past deals, the board and list, teams giving by
   score.
2. `appointment`: types, slots from Working time and Agenda, the public page, booking once, confirmation with the
   `.ics` and the cancel-or-move link.
3. `appointment_crm`, and reminders before the appointment.

### Implementation notes — item 7, part 1: lead scoring (2026-12-03)

- **In `crm`** (`scoring.ts`): `crm.score.rule` — a reason, a field, a comparison, a value, points — and on deals
  `score` and `scoreWhy`, the system's.
- **Rules are structured, not free conditions**: a field from a fixed list, a comparison and a value, turned into
  a search condition by `ruleDomain`, which also says why a comparison does not fit (a constraint refuses such a
  rule). A form anyone fills in, and nothing to inject.
- **The database matches**: `scoreDeals` runs one search per rule over a batch of up to 1 000 deals and writes
  only the deals whose score or reasons changed. Pipeline's subscriber on `record.changed` scores a changed deal
  before giving it to its team, and every open deal when a rule changes (`changeEvents` gains the rule). A scored
  deal scored again writes nothing, so the subscriber's own write does not loop.
- **The preview** counts, as the user, closed and won deals overall and among those the rule matches.
- **Tests**: what each field can be asked; a rule that cannot compare, or of zero points, refused; a deal scored
  +20 +30 −10 with its lines, a cold one at zero; scored again on a change of the deal and of a rule, an archived
  rule giving nothing, nothing written when nothing changed; a closed deal keeping its score; no typed score; the
  preview's four figures; salespeople neither previewing nor writing rules. In the browser: a rule written, a
  deal scored with its reason, a misfit refused in words.
- **Different from the design**: rules are structured fields instead of the condition builder's domains; the
  country of the customer is not among the facts yet; teams giving deals *by score* is left out — deals arrive
  one at a time, so there is nothing to rank when one is given —; the preview is an API, with no button on the
  rule's form yet.
- **Next**: part 2, appointments.

### Implementation notes — item 7, part 2: appointments (2026-12-03)

- **`@kosh/appointment`**, an app on Agenda and Working time: `appointment.type` (a master with a public key)
  and `appointment.booking` (`APT/{year}/`, booked → cancelled; host, times, event and contact the system's;
  the visitor's secret kept as a SHA-256 hash that no role reads).
- **`slots.ts` is pure**: `freeStarts` walks a Working time schedule's windows and keeps the starts whose whole
  appointment fits one window and is clear of what is busy by the buffer; `chooseHost` takes the fewest
  bookings of the week, then the lowest id.
- **`slotsOf`** reads, as the system, each host's schedule (`scheduleOf` with the user, for their exceptions) and
  the confirmed Agenda events they organise or attend, and the room's events, in two searches for the window.
- **`book`** locks the hosts' user rows (`FOR UPDATE`, in id order), computes the slot's free hosts again, makes
  the event and the booking, and runs Agenda's own `invite`. Agenda's room constraint is a second guard.
- **Public routes** find the company by SQL from the key or the secret's hash, then work in a system scope of
  that company. The pages are self-contained documents with a nonce'd script, as Surveys' are; what is embedded
  in them cannot end the script element (tested).
- **Tests**: the arithmetic (a window's starts, a meeting and its buffer, the weekend, the earliest moment, the
  fewest bookings); unpublished and unknown pages; the starts in order, once each, inside the bookable days; a
  booking with its private event, two attendees and its contact, the secret not stored; the same time taken by
  the other host, then refused and offered no more; a host's own event leaving the other host; the fewest
  bookings first; the link moving the event and cancelling it with its event, a past time and a second cancel
  refused; too close refused while a manager still cancels; who reads what, nothing rewritten, the hash not
  served. In the browser: a visitor with no sign-in books and cancels; the overview.
- **Different from the design**: hosts use the company's working calendar with their own exceptions (a personal
  calendar is Workforce's, which Appointments does not depend on); the questions asked are the name, the email,
  a phone number and a note, not a configurable list; bookings are not rate-limited beyond the server's own
  limit.
- **Next**: part 3, `appointment_crm` and reminders before the appointment.

### Implementation notes — item 7, part 3: deals and emails (2026-12-03)

- **Bookings remember** whether they made their contact (`newContact`), the page's language, the browser's time
  zone and when they were reminded — all the system's.
- **The confirmation** is sent by the booking route once the booking has committed, with the visitor's link —
  the secret is in that one email and nowhere in the database. A mail that fails is logged; the booking stands.
- **Reminders**: `remindersDue` marks the bookings due (booked, not reminded, starting within their type's
  hours) in its own transaction and returns the mails, which `sendReminders` hands to the mailer afterwards —
  at most once each; every ten minutes on a running server. `configureAppointments({ mailer, baseUrl })` for
  tests and the E2E server, as Campaigns has.
- **`@kosh/appointment_crm`** adds `appointment` to deals and a subscriber on `appointment.booking.made`: a deal
  for the intake team when the booking's contact is new, once per email and type.
- **Tests**: the English confirmation with the link the page showed, the Bangla one in Asia/Dhaka with
  `?lang=bn`; new and known contacts told apart; no reminder two days before, one an hour before, none twice,
  none for cancelled bookings nor for a type that reminds nobody; a new person's deal with its team and member,
  once; a second booking and a known customer making none; the link on a deal not written by hand.
- **Different from the design**: a reminder goes to the visitor only (the host has Agenda's own); SMS reminders
  are left out.
- **Item 7 complete.** Next: item 8, deferred revenue and expenses, cheques, consolidation.

## Item 8 — deferrals, cheques, consolidation (design, 2026-12-03)

Three bridges on Accounting, each on its own.

### Deferred revenue and expenses (`account_deferral`)

- An invoice or bill **line** may say the period it is for: *from* and *to* (a year of support billed today; rent
  paid a quarter ahead).
- **Posted**, the document books the line where it always did, and the server makes the line's **schedule**: its
  amount per month of the period, by days (a part month takes its share) — the rounding on the last month, so the
  months add up to the line exactly. One entry moves what is not yet earned (or used) from the line's account to
  the company's **deferred revenue** (a liability) or **deferred expense** (an asset) account; the part of the
  period already past at posting stays where it is.
- **Each month** the server posts that month's share back — one entry per schedule line, **once**, dated the
  month's last day, never in a locked period (it waits, and says so) —, on the cost centre of the line.
- A **credit note** of the document, or its cancellation, stops the schedule: what is left is reversed in one
  entry, what was recognised stays with the months it belonged to.
- The document shows its schedules; *Accounting › Deferrals* lists them with what is recognised and what is left,
  and a report of the deferred balance by month.
- Better than Odoo's because the schedule is exact to the day and to the cent, posted by the server once per
  month, stopped by the credit note itself, and readable line by line.

### Cheques (`account_cheque`)

- A **cheque book** belongs to a bank journal: its numbers from and to; the next free one is proposed, a number
  is used once.
- A vendor **payment by cheque** takes a cheque: *issued* (printed — the amount in words, the payee, the date, on
  a layout placed for the bank's paper) → *handed over* → *cleared* when the bank statement shows it, or
  *bounced* / *cancelled* with the reason. Bounced or cancelled reverses the payment and reopens the bill.
- **Cheques received** from customers: *received* → *deposited* (a deposit slip of several, printed) → *cleared*
  or *bounced* — bounced reverses the payment, reopens the invoice and tells the salesperson.
- **Post-dated** cheques are held: the payment counts on the cheque's date, and the register says what falls due
  each day.
- The **register**: every cheque, where it stands, on screen and as XLSX; a bank statement line that names a
  cheque number proposes its clearing.
- Better than Odoo's because a cheque has a life the books follow at each step, received cheques and post-dated
  ones are first-class, and a bounce undoes exactly what the cheque did.

### Consolidation (`account_consolidation`)

- A **consolidation** names its companies, each with the share held, a reporting currency and the period.
- **Accounts are matched by code** across the companies' charts, with a mapping for the ones that differ.
- The server computes — it posts nothing — the **consolidated trial balance**: each company's balances translated
  (the closing rate for the balance sheet, the period's average for profit and loss, the difference shown as a
  translation reserve), **inter-company balances and transactions eliminated** (entries whose partner is another
  company of the group, both sides shown and what does not agree listed), and the **minority's share**.
- On screen with each figure opened into its companies and entries, as XLSX and PDF; a consolidation is kept with
  its figures once closed.
- Better than Odoo's because eliminations are found from the partners themselves and what does not agree is
  listed, instead of journals to keep by hand.

### Parts

1. `account_deferral`: periods on lines, schedules at posting, the monthly entries, the credit note, the screens.
2. `account_cheque`: cheque books, issued cheques with their print and their life, received and post-dated
   cheques, the register, clearing from the bank statement.
3. `account_consolidation`: the consolidated trial balance with translation, eliminations and minority.

### Implementation notes — item 8, part 1: deferrals (2026-12-03)

Built as designed, in `modules/account_deferral` (a bridge installed with Accounting):

- `deferFrom` / `deferTo` on `account.move.line` with the constraint that both are given and in order; shown on
  the invoice form's lines after the cost centre.
- `schedule.ts`: `monthlyShares` — by days, to the cent, the last month taking the remainder (a pure function).
- `books.ts`, as the system: `schedulesFor` (once per line, by the unique link to the line; the part to come
  moved by one entry), `recogniseDue` (one posted entry per month due; a locked period waits and says so),
  `stopFor` (a posted credit note of the document).
- The subscriber on `account.move.posted`, the daily run, and `POST /api/v1/accounting/deferrals/run` for
  Accounting managers.
- Not as designed: the deferred accounts and the journal are **not** an App settings section — settings hold
  values, not relations. They are made at first use (`2400`, `1400`, `DEF`) and kept on the company.
- Found on the way: a new customer invoice opened in the browser failed on the server — the payment details
  were computed before the invoice had a currency. Fixed in Accounting, with a test.

### Implementation notes — item 8, part 2: cheques (2026-12-04)

Built as designed, in `modules/account_cheque` (a bridge installed with Accounting):

- `account.cheque.book` (of a bank journal, numbers and digits), `account.cheque` (issued or received, a state per
  step: draft, issued, handed over, in hand, deposited, cleared, bounced, cancelled), `account.cheque.deposit`.
- `books.ts`, as the system: `takeNumbers` (the lowest free leaf, or a typed free one; numbers typed on drafts are
  not taken), `settle` (a payment per cheque whose date has come, in its bank journal, matched with what it pays,
  once), `undo` (the payment unmatched, reversed and matched with its reversal), `noteBounce`,
  `chequeProposals` / `clearByLine` / `clearStatement` (the statement line matched with the cheque's own payment).
- The register is the cheque list with its calendar and filters, exported like any list, rather than a report of
  its own.
- Found on the way: the record rail listed every empty to-many relation as "to fill in" (and its label had the
  required star) on every form — Shutro reports to-many relations as required because a set is never null. The
  form now counts only fields that can be empty, unless their view node says `requiredWhen`.

### Implementation notes — item 8, part 3: consolidation (2026-12-04)

Built as designed, in `modules/account_consolidation` (a bridge installed with Accounting):

- `account.consolidation` with its members (share, closing and average rates, the contacts each company is known
  as), mappings, rows and pairs; *Compute* is a transition from Draft to Draft (form buttons run transitions),
  *Close* keeps the figures.
- `books.ts`, as the system after the caller is checked for every company: the balances summed by PostgreSQL per
  company and account (balance sheet to the period's end, income and expenses over the period, earlier results as
  equity), mapped, translated, inter-company parts found by the partners and eliminated, the reserve, the
  minority, each pair's two sides with what does not agree.
- Not as designed: equity is translated at the closing rate, not at historical rates; the reserve so comes from
  profit and loss alone. Historical rates for equity can follow when a group asks for them.
- Proved with two companies in BDT and USD: Padma's sale to Meghna eliminated on both sides, the balances agreeing
  and the transactions differing by the exchange difference, Meghna's reserve, 20 % minority.

Item 8 complete.

## Item 9 — marketing journeys and social posts (design, 2026-12-04)

### Journeys (`marketing_journey`, on Campaigns)

- A **journey** says who enters and when: everyone on a mailing list (and whoever joins it later), or each contact
  named by a **named event** of any app (an order confirmed, a ticket solved, an event attended) — the catalogue of
  events modules declare —, or the list as it is today, once.
- Its **steps** run in order, each after the one before: **send** an email or a text (written like a campaign:
  subject, body, links, {{name}}), **wait** so many hours or days, **branch** on whether the person opened or
  clicked the message of an earlier step — or **bought** (a confirmed order since that message, through
  `marketing_sale`) — within so many days, each branch its own steps, **tag** the contact, **end**.
- A **participant** per person and journey: **never twice** (a unique key; re-entering is refused, said in the
  log), with the step they are at, when they move on, and every step they passed with its time. Those on the
  never-email list, without an address for the channel, or who unsubscribed leave at the next send, said why.
- The server moves participants in batches every minute, as the system, each move once (a participant's next step
  is taken under a lock and written in the same transaction as what it does).
- A send step owns a **campaign of its own** marked as a journey's: it never finishes, each person reaching the step
  is queued on it, and Campaigns sends, tracks opens and clicks, honours unsubscribes and bounces, and credits
  orders exactly as for a campaign — nothing of that is written twice.
- **Preview before it runs** (as promotions are): over a past window, who would have entered — by the list's
  joins or the event's past occurrences —, who would have been left out and why, and for each branch the share
  that went each way on the journey's own earlier sends when there are some.
- Running, a journey can be **paused** (participants wait where they are) and **stopped** (they leave); a step
  with participants on it is not deleted.
- Better than Odoo's because a person is never in a journey twice, every move is on record with its time, and a
  journey is tried on the past before it reaches anyone.

### Social posts (`marketing_social`)

- **Accounts** of networks — Facebook pages, LinkedIn pages, X — through **adapters** like payment providers', with
  a **test adapter**; credentials only from environment variables named on the account.
- A **post**: its text, images (attachments), the accounts it goes to, now or at a time; posted **once per
  account** (a unique key per post and account, the network's id and link kept), failures said per account and
  retried by hand.
- The network's figures (likes, comments, shares) pulled by the adapter when it can, shown on the post.
- Real networks are certified with the kit (RFC 0034 step 2) on their developer accounts before they are called
  done.

### Parts

1. `marketing_journey`: journeys with entry by list, event or once; send, wait, tag and end steps; participants
   never twice; the runner; the journey campaigns in Campaigns.
2. Branches on opened, clicked and bought; pause and stop; the preview on past data; the journey's screen.
3. `marketing_social`: accounts, adapters with the test adapter, posts scheduled and posted once per account.

### Implementation notes — item 9, part 1: journeys (2026-12-04)

Built as designed, in `modules/marketing_journey` (installed with Campaigns):

- `marketing.journey` (entry by list, list once, or event; draft, running, paused, stopped), its steps (send,
  wait, tag, end), participants unique per journey and key, and their moves.
- `engine.ts`, as the system: list entrants found by SQL past those already in; event entrants read from Shutro's
  outbox past the journey's own position (set when it starts, so earlier events never count), under a lock per
  journey; participants due moved on in batches `FOR UPDATE SKIP LOCKED`, each send queued as a delivery on the
  step's campaign and the campaign's send job enqueued.
- In Campaigns: `journey` on campaigns and the `run` transition (Draft to Sending, a journey's step only, with the
  same check of the channel's transport); a journey's campaign does not finish when its queue is empty.
- Not as designed: a tag step gives tags as a many-to-many (several at once), so that contact tags need not be
  master data with an import template of their own.
- Branches on opened, clicked and bought, the preview on past data and the journey's own screen are part 2.

### Implementation notes — item 9, part 2: branches and the preview (2026-12-04)

- Branch steps (opened, clicked, bought, within days, if so / if not) and *Then go to* on any step, forward only —
  a constraint on save; a branch's message and condition are checked when the journey starts, since a branch and
  the step it looks at are written together.
- A send move keeps the message it queued; a branch reads its opening and clicks, or orders credited to its
  campaign since the day it was sent (`sale_order.campaign_id`, looked for when the journey starts).
- A person waiting at a branch is looked at again every hour until the days are over; the move says so once.
- Per-step figures (there now, reached, opened, clicked) as fields computed when read.
- The preview as `previewJourney` and its route, and a page of its own, *Preview a journey*, with English and
  Bangla. Not a screen drawn as a flow: the form's lines with their figures carry the same information.

### Implementation notes — item 9, part 3: social posts (2026-12-04)

Built as designed, in `modules/marketing_social` (installed with Campaigns), with the test network only:

- Accounts naming the variable of their token, posts sent now or scheduled, a publication per post and account
  (unique), published by a job in two halves — marked *being sent* in its transaction, the network asked after the
  commit, the answer written in another — so a post is never on an account twice; publications left *being sent*
  turned *unknown* every five minutes, retried only by a manager.
- Adapters registered by network; the test adapter refuses a text with `#refuse` and takes the figures a test sets.
- Not as designed: one picture per post, not several. Facebook, LinkedIn and X adapters wait for developer
  accounts to certify them on (§3).

Item 9 complete.

## Item 10 — self-ordering and the device bridge (design, 2026-12-04)

### Self-ordering (`pos_self_order`, on Restaurant)

- Each **table** has a **QR code** (printed from the floor plan, one sheet per floor) holding a secret of the
  table; a **kiosk** is a table of its own marked as one. The code opens a public page without a sign-in, in
  English or Bangla, served like the booking and survey pages.
- The page shows the shop's **menu** — its products for sale with their pictures, priced by the shop as the
  register prices them, grouped by category — and the lines of the table's **open tab**, so the guests at a table
  see what was ordered from it, by whom on their phones or by the waiter.
- Guests add lines with a note for the kitchen; **Order** sends them into the table's tab — opening one in the
  shop's open session when the table has none (with nobody's name as the waiter until one takes it). What the
  shop says decides the next step: the lines go **to the kitchen at once**, or wait for the **waiter to confirm**
  them on the tab, which is how most places start.
- The server reprices every line and refuses what is not on the menu, an empty order, a table whose shop has no
  open session, and more than a set number of orders a minute from one table; each order is idempotent by a key
  the page sends, so a double tap orders once.
- **Paid** at the register as any tab — whole or split —, or **at the table** through the shop's payment provider
  (RFC 0017, the Counter's `pos_payment`): the page asks for the tab's amount still owed, the provider confirms,
  the tab is paid once by the provider's callback.
- A table's secret can be **changed** by a manager (a code that walked away stops working); a kiosk's page starts
  a fresh order after each one.

### The device bridge (`device_bridge`)

- A small **local program** (`npx shutro-erp bridge`) on the till's computer, serving `http://127.0.0.1:<port>` to
  the register's page only (the server's address as the allowed origin, a pairing code typed once, then a token).
- **Devices** behind drivers: a **receipt printer** (ESC/POS over USB or the network: the receipt as text with
  the cut and the drawer kick), a **cash drawer** (through the printer, or its own port), a **scale** (serial,
  the common protocols read for a stable weight), a **customer display** (a second window, already there).
- The register asks the bridge when the shop says it has one: print the receipt, open the drawer, read the
  weight into the line being weighed; without it, the browser's print dialog and typed weights as today.
- Each driver has a **simulated** device for tests and development; real devices are certified with the kit
  (RFC 0034 step 2) — §3's real scale, drawer and printer — before they are called done.

### Parts

1. `pos_self_order`: table secrets and QR sheets, the public menu and order page, orders into the tab (to the
   kitchen or for the waiter to confirm), the guards, idempotent orders.
2. Paying at the table through the provider; kiosks.
3. `device_bridge`: the local program, pairing, the register's calls, the printer, drawer and scale drivers with
   their simulated devices.

### Implementation notes — item 10, part 1: self-ordering (2026-12-04)

Built as designed, in `modules/pos_self_order` (installed with Restaurant):

- The shop's setting (off, the waiter confirms, straight to the kitchen) and orders a minute per table; a key per
  table (unique, written by the system), given and renewed by Counter managers, printed as QR codes per floor
  (`qrSvg` of `@kosh/reporting`).
- The public page, the menu at the register's prices (`pricesFor` with the shop's price list), and orders put on
  the open tab under a lock per table, idempotent by the page's key (`pos.self.order`, unique per table and key),
  repriced, rate-limited; straight to the kitchen they are sent and announced like the waiter's.
- Not as designed: a tab the guests open has the open session's cashier as its waiter (a tab always has one)
  rather than nobody's name.
- Pictures on the menu, paying at the table and kiosks are part 2.

### Implementation notes — item 10, part 2: paying at the table (2026-12-04)

- A bridge, `pos_self_order_payment` (self-ordering with the Counter's providers), not part of `pos_self_order`:
  a restaurant without online payments installs nothing of it.
- Not as designed: the table's payment does not pay the tab by itself. It is **held** for the tab and the waiter's
  register counts it when the tab is paid — the Counter's sale (its taxes, extras and the proof of provider
  payments) is made in one place, the register's route, and a payment there is proven again for its session,
  amount and single use. The register gains one call: a tab's held payments, added as confirmed ones.
- Pending payments of a tab are asked of the provider whenever the tab is read (the guests' page every twenty
  seconds, the register once), as the Counter does at the till.
- Found on the way: the table page's fixed footer covered its last button; the page leaves room under it.
- **Kiosks left out**: a kiosk's orders are one tab each, which a table — one open tab at a time — cannot hold; they
  need a kind of tab of their own, a step to design when a restaurant asks for one.

### Implementation notes — item 10, part 3a: the device bridge's program (2026-12-04)

- `packages/device-bridge`: the ESC/POS encoder (initialise, align, bold, feed and cut, the drawer kick; text as
  ASCII with `?` for the rest — Bangla on paper needs the printer's code page or a picture, a step of its own), a
  network receipt printer over raw TCP, the drawer through the printer, simulated printer, drawer and scale, and the
  local server — 127.0.0.1, the origins it is told with Private Network Access answered, pairing by a six-digit
  code then a token, five wrong codes locking pairing.
- `shutro-erp bridge` starts it (`--origin`, `--port`, `--printer tcp://…`, `--drawer printer`, `--simulate`) and
  shows the pairing code.
- Next (part 3b): the register pairs with it, prints receipts and opens the drawer through it, and reads weighed
  goods from its scale; without it, the browser's print dialog and typed weights as today.

### Implementation notes — item 10, part 3b: the register through the device bridge (2026-12-05)

- The register pairs this browser with the bridge (*Device bridge*: its address and the code it shows), the token
  in the browser; the bridge keeps its tokens' hashes in a file so a till stays paired across restarts, and
  forgets one on *Unpair*.
- `GET /api/v1/counter/orders/:id/receipt-lines?width=` lays the receipt out on the server for a roll 32 to 64
  characters wide — the shop, the reference and date, lines, total, taxes, payments, change and footer — and says
  whether cash was paid; a shop with a receipt template of its own (Mushak 6.3) gets 409 and prints its template
  through the browser.
- Receipts go to the roll by the button or by themselves, the drawer kicked with the receipt for cash; the drawer
  opens alone for cash sales, refunds and cash moves when no receipt prints; F1 weighs the selected line.
- A browser test pairs the register with a simulated bridge (a wrong code refused), weighs, sells for cash, prints,
  and stays paired after a reload. Real printers, drawers and scales still to certify; the bridge's text is ASCII.
- Left over: the Mushak 6.3 receipt on the roll — `l10n_bd_pos` shops (Mushak by default) print through the
  browser while the drawer and the scale already work through the bridge; it needs the BIN, each line's VAT and the
  amount in words laid out for the roll by the localization.
- Item 10 complete but for kiosks and the real devices' certification; next item 11 (carrier labels).

## Item 11 — carrier labels from real couriers (design, 2026-12-05)

Today the Shop drafts a shipment for each confirmed order with a courier, books it, follows it and records the cash
collected, but only with the test courier (RFC 0024 §2.7). Item 11 adds the real couriers of Bangladesh, a parcel
label to stick on the box, and shipments for any delivery, not only the Shop's.

**What the couriers publish.** None of Steadfast, Pathao and RedX has public API documentation; the facts below come
from their SDKs (Steadfast's own Laravel package, Codeboxr's Pathao and RedX packages, community SDKs) and are
**to verify in a sandbox or a merchant account** before any adapter is called certified:

| | Steadfast | Pathao | RedX |
| --- | --- | --- | --- |
| Sign-in | `Api-Key` and `Secret-Key` headers | password grant for a token (`issue-token`) | `API-ACCESS-TOKEN: Bearer …` |
| Sandbox | none | `courier-api-sandbox.pathao.com` | `sandbox.redx.com.bd` |
| Areas | none needed | store, city, zone (and area) ids | area id and name |
| Our reference | `invoice`, unique, looked up by invoice | `merchant_order_id`, no lookup known | `merchant_invoice_id`, no lookup known |
| Cancel | no API (a return request) | `orders/:id/cancel` | a status change to `cancelled` |
| Label | none | none | none |
| Webhooks | a bearer token we choose | a signature header, method unknown | none documented |

### Decisions

- **A webhook is only a nudge.** Whatever a courier's callback says, the server asks the courier about that one
  shipment again (`track`) and believes only the answer: an unsigned or forged callback can at worst cause one extra
  question. Callbacks come through inbound webhooks (RFC 0017), one endpoint per courier, switched on per company,
  each with a secret in its address or its token; the five-minute refresh stays for couriers that send nothing.
- **Booked once.** Our shipment's reference is the courier's invoice or merchant order id. A booking that failed on
  the way (a timeout, the server stopped) is looked up by that reference before booking again where the courier
  allows it (Steadfast); where it does not, the shipment is marked *unknown*, like a social post (item 9), and booked
  again only by a person who has checked the merchant panel.
- **Areas as data.** Pathao and RedX ask for their own area ids. Each company loads a courier's cities, zones and
  areas into `delivery.courier.area` from the courier's API (*Load areas*) and maps a contact's address to an area
  once; the shipment proposes the area from the contact's city and refuses booking without one, in words.
- **Credentials from the environment only**, as every adapter: `KOSH_STEADFAST_API_KEY` / `…_SECRET_KEY`,
  `KOSH_PATHAO_CLIENT_ID` / `…_CLIENT_SECRET` / `…_USERNAME` / `…_PASSWORD` / `…_STORE_ID`, `KOSH_REDX_TOKEN`;
  `…_SANDBOX=1` for their sandboxes. Pathao's token is kept in memory and asked for again when it lapses.
- **Our own label.** No courier returns a label, so every shipment prints Shutro ERP's: an A6 (100 × 150 mm) parcel
  label with the sender, the recipient and phone, the cash to collect in large figures, the courier's consignment id
  as a Code 128 barcode and a QR code (through `isahaq-barcode`), our reference, the weight and the note; printed
  from a shipment or for many at once from the list, through the browser on a label printer.

### Parts

1. **Steadfast** (no areas): the adapter — booking with the reference as the invoice and looked up by it after a
   failure, status by invoice mapped to the Shop's statuses (the partial deliveries and returns included), cancel
   refused in words with the return request named —, the callback through inbound webhooks with its bearer token,
   *unknown* bookings, the parcel label; tested with stubbed HTTP shaped like its SDK, ready for the certification
   kit (RFC 0034 §2.5).
2. **Pathao and RedX**: the areas loaded and mapped, the adapters, their callbacks as nudges, Pathao's store from the
   environment.
3. **Shipments for any delivery** (`stock_delivery`): the delivery method chosen on any sales order, a shipment drafted
   when its delivery transfer is validated with the weight of what was moved and the cash to collect from a
   cash-on-delivery order, the Shop's own path unchanged.
4. **Certification**: each courier's contract recorded on a real account with `pnpm certify` and replayed in CI —
   needs the company's merchant accounts; until then the adapters say *to verify* in the delivery method's form.

### Implementation notes — item 11, part 1: Steadfast and the parcel label (2026-12-05)

- `steadfastCourier` in `website_sale`: the keys from the environment, our reference as the invoice, the characters
  Steadfast strips taken out before sending, a duplicate or a lost answer looked up by the invoice (a parcel found
  that way is tracked by its invoice), statuses in the Shop's words, cancellation refused in words; tested against a
  stand-in shaped like Steadfast's package.
- Couriers that keep no history (`latestOnly`) add an event only when their word changes; `couriersFromEnv` gives
  every server the test courier and each real one whose credentials are set.
- `website_sale.steadfast` inbound webhook: Steadfast's bearer token checked against the endpoint's secret in
  constant time, the event id from the consignment, status and time; handled as a nudge (`nudgeShipment`) — the
  shipment asked about again, nothing taken from the call's body.
- Documents get a `Label100x150` paper (one 100 × 150 mm page each, no running footer); the Shop's *Shipping label*
  uses it with the consignment's barcode and QR code.
- Next (part 2): Pathao and RedX — their areas loaded and mapped, the adapters, their callbacks as nudges, an
  *unknown* booking where a courier cannot be asked by our reference.

### Implementation notes — item 11, part 2: Pathao and RedX with their areas (2026-12-06)

- `delivery.courier.area` in `website_sale`: a courier's areas per company — its id (`city/zone` for Pathao), the
  name, the city —, unique per courier and archived rather than deleted; Sales users read them, Sales managers keep
  them; an import template; three Pathao examples in the demo.
- Adapters may say `needsArea` and give `areas()`; a shipment has an `area`, proposed by `proposeArea` from the
  city and the zone named in the address, and booking a courier that needs one is refused without it (or with
  another courier's). `loadAreas` adds, renames, brings back and archives by the courier's id, in batches of 500.
- `pathaoCourier`: the password grant, the token kept until a minute before it lapses and asked for once more on a
  401; cities then zones as areas; orders by city and zone with our reference as `merchant_order_id`; tracked by
  consignment id, cancelled while pending. `redxCourier`: the bearer token, areas, parcels by area id with the weight
  in grams, tracked by tracking id, cancelled by a status change. Both tested against stand-ins shaped like their
  packages, and end to end in the Shop's integration test with RedX: loaded by a manager (refused to a Sales user),
  proposed, refused without an area, booked, delivered by a nudge, an area dropped by RedX archived.
- **Deviation:** the design's *unknown* booking is not kept as a state — the booking runs in the transition's
  transaction, which rolls back when the courier does not answer — so the refusal itself says the parcel may be
  booked and to look in the courier's panel before booking again. Steadfast, which can be asked by our reference,
  still finds it by itself.
- Callbacks: `website_sale.pathao` (the `X-PATHAO-Signature` header) and `website_sale.redx` (`?token=` in the
  address, as RedX signs nothing), each a nudge. **Gap:** Pathao's registration asks for a value echoed in a
  response header; inbound webhooks answer 202 with no header of a module's choosing.
- The test run's PostgreSQL is reached by `127.0.0.1`: Docker's forwarding on `::1` accepted connections and never
  answered on this machine, failing every integration test with `CONNECT_TIMEOUT`.
- Next (part 3): `stock_delivery` — shipments for any delivery transfer, not only shop orders.

### Implementation notes — item 11, part 3: shipments for any delivery (2026-12-06)

- `stock_delivery`, a bridge of the Shop and `sale_stock`: `collectOnDelivery` on sales orders (beside the delivery
  method on the form), `picking` on shipments, and a subscriber to `stock.picking.done` that drafts the shipment of
  a validated delivery (not a return) of a back-office order whose method has a courier — once per transfer, under
  the system after the event, so a salesperson without Stockroom rights gets it too.
- What is moved decides: the weight is the done quantities times the products' weights; the cash is each moved
  line's share of its order line with tax, capped by what the order still owes after its earlier shipments, and the
  last delivery (no other delivery of the order still open) collects all of what is left, delivery fee included.
  The recipient is the order's delivery address, and the area is proposed as on Shop orders.
- Tested on real PostgreSQL: four of ten then six (4 000 and 6 000 of 10 000), the event replayed without a second
  shipment, booked with the test courier; without cash on delivery nothing to collect; by hand or with no method
  nothing drafted; a Stockroom user without Sales refused the shipments.
- Next (part 4): certification on real merchant accounts — waiting for the company's accounts with Steadfast,
  Pathao and RedX.

## 5. Open questions

1. The order of §2: is it right, or is something lower wanted sooner?
2. Lunch orders (6): wanted at all? It is the smallest need on the list.
3. Calls (12): self-hosted LiveKit, or its cloud?
