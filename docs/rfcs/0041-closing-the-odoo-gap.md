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
| 2 | Projects | The **timesheet grid** (a week of hours by task, typed like a spreadsheet) and a **timer** started on a task | The timer survives a closed tab and a second device (it is the server's); a week is submitted for approval in one step (RFC 0034's approval of hours) | `project` |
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

## 5. Open questions

1. The order of §2: is it right, or is something lower wanted sooner?
2. Lunch orders (6): wanted at all? It is the smallest need on the list.
3. Calls (12): self-hosted LiveKit, or its cloud?
