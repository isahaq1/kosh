# Modules

A Shutro ERP module is one typed manifest wrapping a Shutro module (RFC 0001). Shutro owns the data layer; the manifest
adds the app, access levels, menus, actions, views, hooks and translations.

```ts
import { defineModule } from '@kosh/modules-sdk';
import { contactsShutro } from './models/module.ts'; // Shutro defineModule: models, groups, permissions, data

export const contacts = defineModule({
  shutro: contactsShutro,                       // name and version come from here
  kosh: '^0.1.0',                               // framework versions this module runs on
  depends: [base],                              // must cover the Shutro module's depends
  app: { code: 'contacts', label: 'Contacts', icon: 'users' },
  accessLevels: {                               // required: installing a module grants nothing
    user: { label: 'User', groups: ['contacts.user'] },
    manager: { label: 'Manager', groups: ['contacts.manager'], implies: ['user'] },
  },
  actions: { 'contacts.action_partners': { /* RFC 0004 */ } },
  menus: [
    { id: 'contacts.root', label: 'Contacts', app: 'contacts' },
    { id: 'contacts.partners', parent: 'contacts.root', label: 'Contacts', action: 'contacts.action_partners' },
  ],
});
```

## What is checked

- `defineModule`: the Shutro module has a name; `shutro-erp` is a version range; access levels exist, each grants at least
  one group, and implies only levels of the same module; menu and action ids are `<module>.<name>` and unique.
- `loadModules(roots, { koshVersion })`: collects dependencies, orders them (dependencies first, ties by name),
  refuses cycles and two different modules with one name, checks every module's `shutro-erp` range, checks that Shutro ERP
  dependencies cover the Shutro module's dependencies, that access levels grant only groups of the module or its
  dependencies, that menu parents and actions exist, and that menu and action ids are unique across modules.

Version ranges: `1.2.3`, `^1.2.0`, `~1.2.0`, `>=1.2.0 <2.0.0`, `*`.

**The module standard** (RFC 0023, `pnpm check:modules`, run by `pnpm lint`) measures every module in `modules/`
against one list and fails on a rule a module breaks without a waiver: every model with a list has a search spec
(M2), master data is archivable rather than deleted (M3), documents have a chatter and track their state (M4), every
public model has a list and a form (V1); a print template (P1), an import template (I1), named events (E1), help on
states, selections and computed amounts (M5) and Bangla labels (T1) are reported until their passes make them
required. Bangla is also checked on its own by `pnpm i18n:extract --check`, part of `pnpm lint`: every label a
module serves — the platform's own modules in `packages/` (base, settings, permissions, reports, …) included — and
every key of a screen's `messages` has its Bangla. An exception is declared in the manifest with its reason, so it
stays traceable:

```ts
standard: {
  waive: [{ rule: 'V1', model: 'stock.valuation.layer', reason: 'A ledger read in lists and pivots.' }],
},
```

## App settings (RFC 0020)

An app declares its own settings in its manifest; they appear in **Settings › App settings**, found by the Settings
search, saved through one checked and audited API. A `company` section names `res.company` fields the module adds
with `extendModel` — their type, label and default come from the field; an `installation` section keeps its own
key / values (`type` and `label` required). `editors` are the groups that may change a section (Administrators
always; none declared: administrators only); everyone who opens the app may see it.

```ts
// module.ts (Shutro)
export const CompanySales = extendModel('res.company', {
  fields: {
    saleValidityDays: f.integer({ default: 30, label: 'Quotations valid for (days, 0: no limit)' }),
    saleTerms: f.text({ label: 'Default terms and conditions' }),
  },
});
// … defineModule({ …, extensions: [CompanySales] })

// index.ts (Kosh manifest)
settings: {
  sections: [
    {
      key: 'quotations',
      label: 'Quotations',
      description: 'How long new quotations stay valid, and the terms they start with.',
      keywords: 'quote validity expiry terms',
      scope: 'company',
      editors: ['sales.manager'],
      fields: [
        { key: 'saleValidityDays', min: 0, max: 365, help: 'A new quotation is valid until its date plus these days.' },
        { key: 'saleTerms', help: 'Filled in on new quotations.' },
      ],
    },
  ],
},
```

Code reads company settings as the company's fields; installation settings with
`installationSetting(env, 'app.key', fallback)` from `@kosh/server`. A setting may show only when another of its
section has a value (`visibleWhen: { key, equals }`). A wrong declaration (an unknown company field, a type that is
not a setting type, an unknown editor group, a duplicate key) stops the server at start.

Every setting has its **history** (who, when, old → new, from the audit log). Administrators **copy** a company's
settings to another company, **export** them as a JSON file and **import** such a file — each previewed before
anything is written, each change audited like one made by hand (`POST /api/v1/settings/app-settings/copy`,
`GET …/export`, `POST …/import`). A setting that a model must obey (a required tax ID, timesheet steps) is enforced
by a constraint reading the company's field, so the API and imports obey it too (see Contacts and Projects).


**Numbering** (*Settings › App settings › an app › Numbering*, Administrators): every sequence the app declares,
named after the document it numbers, for the current company — what comes **before and after the number**
(`{year}`, `{yy}`, `{month}` and `{day}` are the document's date), the **digits**, when **the counter
restarts** (never, every year, month or day) and the **next number**, with the next document's number shown
as it is typed. A change counts from the next document on; *Back to the app's own* removes it. The next number
only moves forward — one already issued is refused in words —, a format that is none is said before it can be
saved, and each change is in the audit log (`settings.numbering`). An app with documents to number is listed
on the page even when it has no settings of its own. It is Shutro's `env.sequenceAdmin` (0.3.7).

```http
GET  /api/v1/settings/numbering                 the apps with their sequences
POST /api/v1/settings/numbering/<code>/preview  { "format": { "prefix", "suffix", "padding", "reset" }, "next"? }
PUT  /api/v1/settings/numbering/<code>          the same; "format": null goes back to the app's own
```

## Installing, disabling, upgrading and uninstalling apps (RFC 0008)

`src/modules.ts` lists the **catalogue**: the modules this installation can install. The database records which of
them are **installed**, **disabled** or still **available** (`kosh_module`). The app host serves the installed
ones, and switches to the new set without a restart whenever apps change, on this server or another:

```ts
const host = await createAppHost({ databaseUrl, catalogue: modules, migrationsDir: 'migrations' });
await startAppHost(host, { port: 3000 });
```

**Settings → Apps** in the back-office is the App manager. It shows each app as a card with its icon, state and
what it needs, with search and filters. Install, Enable and Disable show the server's plan first: what comes along,
what goes with it, and the database changes and their SQL. Only Administrators and holders of the
**Settings / App manager** access level can use it, and the server checks this on every request
(`/api/v1/settings/apps`, `/plan`, `/apply`). An apply re-plans and refuses a plan that is no longer current, so a
stale or repeated request changes nothing. `base` and Settings are always installed.

The same from the terminal:

```sh
npx shutro-erp apps                       # ● installed  ◌ disabled  ○ available
npx shutro-erp apps install sales         # the plan (sales and what it needs), then one transaction
npx shutro-erp apps disable projects      # menus, API and access go; tables and data stay (dependents go too)
npx shutro-erp apps enable projects       # back in seconds, with its data
npx shutro-erp apps upgrade               # every app whose code is newer than its installed version
npx shutro-erp apps upgrade acme --remove-data   # an upgrade that drops columns its code no longer has
npx shutro-erp apps uninstall projects --remove-data   # the app and its data, for good (dependents too)
npx shutro-erp apps install sales --plan  # only show the plan
```

Every change is planned against the live database first: the modules (dependencies, cascades) and the schema
statements. It is then applied in **one PostgreSQL transaction**, which covers:

- the migration file, written to `migrations/`;
- the new modules' seed data, and every app's defaults (`hooks.defaults`);
- the new modules' `hooks.postInstall`;
- the installed set;
- an `apps.change` audit event.

If anything fails, nothing changes, not even the migration file. Each applied change is logged in `kosh_app_log`
with who made it, its SQL and the migration file itself. When a server did not keep the file (a recreated
container, for example), `shutro-erp migrate` and the next app change write it back from the log, byte for byte. When the
change commits, `NOTIFY kosh_apps` tells every server to switch to the new set; requests already running finish on
the old one.

A module adds its defaults (data derived from the served modules, such as approval policies from their `approvals`)
with an idempotent hook. It runs after every seed and every app install:

```ts
hooks: { defaults: async (env, modules) => `${await installTemplates(env, modules)} document template(s) installed` },
```

The engine refuses a change in these cases:

- the database has pending migration files, or does not match its modules yet (run `shutro-erp migrate` first);
- the change would drop or alter data;
- `base` or Settings would be disabled;
- disabling would leave behind a `NOT NULL` column without a database default that a served model still has (a
  required field with a function default or a compute, added by the disabled module's `extendModel`);
- another app change happened after this one was planned.

A disabled module's tables stay part of the schema, so `shutro-erp migrate` plans with the installed and disabled modules
and never proposes dropping them.

**Uninstalling** removes an app with its data, for good; disabling stays the reversible choice. The plan lists the
apps that go with it (every installed or disabled app that depends on it) and every table and column deleted, with
its rows. Each module may refuse in `hooks.preUninstall` by throwing (Accounting refuses while posted journal
entries exist: the books are kept). On the Apps page, Uninstall asks for the app's name typed back and a code from
the authenticator app (two-factor sign-in is needed; recovery codes do not count); the CLI asks for the name unless
`--yes`, and needs `--remove-data`. One transaction then:

- keeps a **snapshot** of every table and column it deletes in `kosh_app_snapshot` (30 days; older ones are pruned
  by the next uninstall);
- drops the tables and columns;
- deletes the apps' records in the models that stay, by external id (one still used elsewhere is kept), and their
  external ids;
- removes their groups from people and from runtime roles, and the roles' rights on models that went;
- removes them from the installed set and from Shutro's module list, and writes the `apps.change` audit event.

Installing the app again starts afresh, with its seed data. `base` and Settings cannot be uninstalled.

Projects from before the App manager have no `kosh_module` yet. Until their first `shutro-erp apps` change, servers and
`shutro-erp migrate` keep treating `src/modules.ts` as the installed set. That first change records the modules that have
been migrated, and anything added to the list since then is shown as available.

**Upgrading** (RFC 0012 §5.4): when a module's code is newer than its installed version (`shutro-erp apps` shows
"installed 1.0.0: shutro-erp apps upgrade …", the Apps page an Upgrade button), `shutro-erp apps upgrade` plans the schema
difference, runs the module's data migrations (`migrations` in its Shutro module, each once, for the versions it
passes) and its seed data again, and records the new version, in one transaction with the log. Dropping columns
or tables the new code no longer has is refused with what it would drop, unless asked (`--remove-data`); going
back to an older version is refused.

## Business apps (`modules/`)

The business apps are Shutro ERP code in `modules/`, one package each: `@kosh/contacts`, `@kosh/product`,
`@kosh/sales`, `@kosh/purchase`, `@kosh/accounting` and `@kosh/project`, with the bridges `@kosh/sale_account`,
`@kosh/purchase_account` and `@kosh/sale_project`. They ship in `shutro-erp` as `shutro-erp/sales` and so on. Shutro is only the ORM: no app, module or generated app code lives in it. The framework
(`packages/`) never imports an app (`pnpm lint` checks this); only the CLI, which assembles installations, does.

An app has three parts:

- `src/module.ts` holds the data layer: Shutro models, groups, sequences and seed data, in one `defineModule`.
- `src/.kosh/` holds its **typed view**, generated and committed. `schema.d.ts` describes the models the app can
  see, and `bindings.ts` provides `defineModel`, `compute`, `check`, `onchange`, `records` and `record` typed against
  them, so computes and checks need no casts. Regenerate the view after changing models with `pnpm generate:models`.
  `pnpm lint` fails when a view is stale.
- `src/index.ts` is the Shutro ERP manifest: the app (icon, category, summary), access levels, actions, menus, views,
  search, and approval policies.

```ts
// src/module.ts
import { contactsShutro } from '@kosh/contacts';
import { compute, defineModel, defineModule, f } from './.kosh/bindings.js';

export const SaleOrder = defineModel('sale.order', {
  fields: {
    amountTotal: f.monetary({
      currency: 'currency',
      store: true,
      ...compute('sale.order', 'amountTotal', ['lines.subtotal'], (orders) => {
        for (const o of orders) o.amountTotal = o.lines.sum('subtotal', o.currency); // Money, typed
      }),
    }),
  },
});
```

The views come from Shutro's own type generator, run through Shutro ERP's single Shutro gateway (`loadCodegen` in
`@kosh/server/orm`). Their imports point at `@kosh/server/orm`, and other modules are referenced by package name.

### Price lists (`modules/product`, RFC 0028)

**Products › Price lists**: a list holds rules for a product, a category (and the categories under it) or every
product, from a quantity and between dates. Each gives a fixed price, a percent off a base, or a formula (a percent
off, plus an amount, rounded to a step, kept within a margin over the cost). The base is the list price, the cost or
another list (a list based on itself, even through others, is refused). The most specific rule wins: a product's
over a category's (the nearest first) over every product's, then the highest quantity reached.

- **Sales:** a customer's price list (on the contact) starts their orders; the order's list prices each line that
  has no price typed in, and the line says why ("Wholesale: 10 % off the list price"). A typed price is kept when
  the quantity or the list changes. Typing prices needs `sales.price_override` (Salespeople have it; take it away
  in Settings › Roles to make prices fixed). Lines of orders from before price lists keep their price.
- **Shop:** a signed-in customer's cart is priced by their list.
- **Counter:** a shop's list prices the catalogue and every line sold without a price; a customer with a list of
  their own (when Sales is installed) gets theirs.
- `priceFor(env, pricelist, product, quantity, date)` in `@kosh/product` prices one product, as the caller, and
  explains it.

### Credit control, payment terms and addresses (`modules/sale_account`, RFC 0028)

With Sales and Accounting installed, a customer has a **credit limit** (else the company's default, Settings › App
settings › Credit control). What they owe is their unpaid posted invoices (less credit notes) plus confirmed orders
not invoiced yet; confirming an order that takes them over the limit does what the company's **Credit control**
says:

- **Warn on the order:** confirmed, with the amounts on the order (**Credit**).
- **Refuse the confirmation:** refused, with what they owe and the limit.
- **Ask for an approval:** refused with a pointer to **Ask for credit approval**; the order then waits in **Credit
  approval** for an Accounting manager (the shipped *Credit approvals* policy, through the Approvals app), is
  confirmed when approved and goes back to a quotation when refused or sent back.

Orders also carry **Invoice to** and **Deliver to** (contacts) and **Payment terms**; the invoice goes to the invoice
address with the order's payment terms, else the customer's (**Customer payment terms** on the contact).

### Invoicing by what was delivered, down payments (`modules/sale_account`, RFC 0028)

A product is invoiced on **Ordered quantities** (the default) or **Delivered quantities** (Products › a product ›
Invoice). Each order line knows what is **Invoiced** (its invoice lines, less credit notes); **Create invoice**
invoices what is due now — ordered, or delivered by Stockroom when it is installed (services count as delivered) — so
an order can have several invoices, and is refused when nothing is due ("Nothing to invoice now"). The order is
*Invoiced* when every ordered quantity is. **Invoice a down payment** invoices the **Down payment %** or **amount**
typed on a confirmed order (on the company's *Down payment* service, made on first use), never beyond the order's
total; the next invoice deducts every down payment not deducted yet. Several orders are invoiced at once with the
list's bulk actions. Orders invoiced before this keep their invoice links (a migration matches the lines).

### Bills by what was received, the three-way check (`modules/purchase_account`, RFC 0028)

Purchases follow the product's **Invoice** policy too: **Create bill** bills what is due — ordered, or received by
Stockroom for products on *Delivered quantities* — so an order can have several bills, and is refused when nothing is
due. Each order line knows what is **Billed** (its bill lines, less refunds); the order is *Billed* when every
ordered quantity is. On the bill, each line shows **Ordered / received / billed** for its order line, flagged
*more than received* or *more than ordered* before anyone posts it. Orders billed before this keep their bill links.

### Deals to quotations (`modules/sale_crm`, RFC 0028)

With Pipeline and Sales installed, an open deal has **New quotation**: a new quotation for the deal's customer, by its
salesperson, linked to the deal (**Deal** on the order). The deal shows its **Quotations** and what was **Ordered**.
Confirming a quotation wins its deal (the first winning stage); when every quotation of a deal is cancelled, the
deal is lost, with the reason *Every quotation was cancelled*. Both follow the orders through the outbox, once each
(`sale.order.confirmed`, `sale.order.cancelled`).

A form button may **open** a new record of another model filled from the record instead of running a transition
(`{ kind: 'button', id, label, open: { model, action?, values: { deal: { $record: 'id' } } } }`), and a view
extension may append buttons to a form's header (`{ append: 'header', nodes }`).

### Quotation templates and optional products (`modules/sales`, RFC 0028)

**Sales › Configuration › Quotation templates** (Sales managers): lines, optional lines, how many days quotations
stay valid, terms. A draft quotation with a **Quotation template** gets **Fill from template**: its lines, its
optional products (**Optional products** on the order, offered to the customer), its validity and its terms. An
optional product's **Add** (`POST /api/v1/models/sale.order.option/:id/transitions/add`) makes it a line of the open
quotation, once — priced by the order's list unless the option has a price of its own.

In the portal, a sent quotation shows its **Optional products**; the customer adds what they want before accepting.
The portal checks the quotation is theirs and still waiting, adds the option as the system, posts it on the
quotation's thread and audits it. Any portal document may offer options the same way (`options` in its declaration:
the one2many, its fields, `offered`, `when` and the item's `add` transition;
`POST /api/portal/v1/documents/:key/:id/options/:option/add`).

### Bank statements (`modules/accounting`, RFC 0029)

**Accounting › Reconcile bank** (accountants with the reconcile permission): import a statement of a bank or cash
journal — CSV (name the date, label and amount columns; `debit` / `credit` columns work too), OFX or CAMT.053 —;
a line imported twice (the same journal, date, amount and reference) is skipped. Then each open line in turn
(J / K to move): the open invoices, bills and credit notes it may pay, proposed with why ("the same amount,
INV/2026/00042 in the label, the same partner"); **Match** registers the payment from the statement's journal, posted
and reconciled. A line that pays nothing is **written off** to an account (bank charges, interest). **Bank
statements** lists them; a statement closes when every line is matched and its opening balance plus its lines is its
closing balance. A journal with a **bank feed** (`registerBankFeed(feed)`, then the journal's *Bank feed*) pulls new
lines into a statement (`POST /api/v1/accounting/journals/:id/pull`); real banks are adapters like the test feed.

**Reconciliation rules** (Accounting › Configuration, set up by Accounting managers) match the routine lines for
you. Each says which lines — journals, money in or out, *label contains*, an amount range, a partner — and what to
do: **match the document** (the open document of the same amount the proposals rank first; nothing happens when
none has it), **write off** to an account with a label, or **only suggest** (the rule is shown on the line). They run
in sequence on every import (as the importing accountant) and with **Run rules** on the Reconcile bank page; the
first that applies and can act wins. Each automatic match counts on the rule (*Applied*) and is in the audit log. A
rule's **dry run** (`GET /api/v1/accounting/reconcile-rules/:id/dry-run?days=90`) says how many lines of those days
it applies to, its hit rate and what it would do to the open ones, without changing anything. **Recently matched**
lines have **Undo** (`POST /api/v1/accounting/statement-lines/:id/undo`): a payment comes off its documents and is
reversed, a write-off is reversed, and the line is open again.

### Landed costs (`modules/stock_account`, RFC 0030)

Freight, customs duty, insurance or LC charges belong to the goods they brought in. A product marked **Landed cost**
(with its default **Split**: by quantity, weight, volume, value or equally) is such a cost. **Stockroom › Landed
costs** (stock valuation users prepare, Accounting posts) names the done **receipts** and the **costs** — each with
its amount and split — and shows, before posting, how they are shared: each receipt line's part, what goes to the
stock still on hand and what to the cost of goods sold for what has already left. **Post** adds the on-hand part to
the receipt lines' value and to the average cost of average-costed products, the rest to the cost of goods sold, in
one entry against each cost's expense account (where its bill put it), once. A vendor bill with landed-cost lines
makes a draft in one call (`POST /api/v1/stockroom/landed-costs/from-bill/:id`); the split comes from
`GET /api/v1/stockroom/landed-costs/:id/preview`. Products have a **Weight (kg)** and a **Volume (m³)** for the
splits (and the Shop's delivery fees).

### Returns (`modules/stock`, with the order and valuation bridges, RFC 0030)

A done delivery or receipt has **Return**: each line with what was done and what can still come back (returns in
progress count, so nothing is returned twice), a quantity for each, a **reason** (Stockroom › Configuration › Return
reasons: damaged, wrong item, not as ordered, surplus, quality to start with) and a note. The return is a transfer
the other way — a customer's goods back in, goods back to the vendor — linked to the original (*Return of*) and line
by line, carrying the order it belongs to, with the lots taken back from the original's. It is confirmed, and
validated like any transfer. **Stockroom › Returns** lists them; group them by reason, product or partner.

With valuation (`stock_account`) a return moves at the original's cost: goods going back to the vendor leave at
what they came in at (off their own layer with FIFO), a customer's goods come back at what they went out at — not
at today's average. On orders, what came back is subtracted: a sales line's *Delivered* and a purchase line's
*Received* count the returns, and *Returned* shows them (`sale_stock`, `purchase_stock`). **Credit note for returns** on a sales order (`sale_account`) and **Vendor refund for returns** on a purchase order (`purchase_account`) draft the credit note for what came back once it is validated — the returned quantity, as far as it is invoiced beyond what is still delivered (or received), at the line's price — so a return is credited once, whatever the invoicing policy. The routes:
`GET /api/v1/stockroom/pickings/:id/returnable` and `POST /api/v1/stockroom/pickings/:id/return`
(`{ lines: [{ move, quantity }], reason, note?, location? }`), for Stockroom users.

#### Purchase requests and the line tracker (RFC 0032 §3.4)

Anyone with the *Requester* level asks Purchase for products by a **purchase request** (Purchase › Purchase requests):
the products, how many, by when, a priority and, if known, a preferred vendor; the **estimated amount** (the lines at
the products' cost) is what the approval levels go by. Submitted, the request goes to the requester's **department
head** (Workforce), then to a Purchase manager above an amount; approvers may lower quantities. Buyers see approved
requests, assign themselves to lines and press **Make requests for quotation**: one RFQ per vendor — the vendor the
vendor prices choose for each line (RFC 0030), else the preferred vendor; a line with neither refuses the whole and
says which product —, its lines linked back and priced by the vendor prices. The **line tracker** (Purchase › Request
lines) follows every line through the chain — approved, RFQ made, ordered, done, cancelled — with what was approved,
is on RFQs, ordered and still to buy, filtered by status and by buyer. With Requests (`indent_purchase`), **Ask Purchase
for the shortfall** on an approved indent drafts a purchase request for what the store lacks, its lines linked to the
indent's, for the requester to submit.

**RFQs to vendors** (Purchase › RFQs to vendors): the same lines asked of several vendors by a response deadline —
local or import, with the delivery date, payment terms and whether a technical comparison comes first. **Ask several
vendors** on an approved purchase request makes one from what is left to buy. Sending it makes a **vendor response**
per vendor and emails each a **quote link** (single use until submitted, valid a day past the deadline, only its
digest kept): a page where the vendor prices the lines, gives a delivery date and terms, saves and comes back, then
submits once — audited with their address; a buyer may make a new link (`POST /api/v1/purchase/responses/:id/link`)
to paste or email, or type the quotation in. A submitted response moves the RFQ to *Responses received*; the request
line tracker counts the lines on an RFQ. The Purchase overview counts RFQs waiting and with responses.

**Comparative statements** (Purchase › Comparative statements): **Fill from the RFQ** fills the workspace —
every line against every vendor who quoted, with the CS quantity, the quote, two negotiation rounds (each sets the
final price), the final price and the total; the **lowest** final price of each line is marked. The buyer selects
the lines to award (to one vendor, or several when the statement allows it), submits it through the approval engine
(a Purchase manager, the director above an amount) and **confirms** it: one purchase order per selected vendor at the
final prices, linked to the request lines, and the RFQ is *ordered*. When the RFQ asks for a **technical comparison
first**, an engineer scores every vendor who quoted (out of 100, whether they meet the specifications), a Purchase
manager approves it and its confirmation ranks the responses — only then may the financial statement be submitted.

**Orders, agreements, work acceptance, vendor requests.** A purchase order carries its **PO type** (general, service,
capital), **sourcing** (local or import), the **advance** agreed and the **agreement** it draws on; with Stockroom,
the vendor's on-time delivery rate stands beside the expected arrival; with budgets, **Check budget** says where the
order stands before it is submitted; with stock valuation, an **estimated landed cost** and the estimated total cost.
An **agreement** (Purchase › Agreements: a blanket order or framework contract) fixes a vendor's prices and
quantities for a period: orders that name it take its prices (the line says so), and submitting one beyond its dates,
products or quantities is refused. A **work acceptance** (Purchase › Work acceptance) is drawn from an order's service
lines; once accepted, the service is billed up to what was accepted. A **vendor request** (Purchase › Vendor requests)
asks for a new vendor — name, address, NID, trade licence, proprietor — and, approved by a Purchase manager, makes the
contact marked as a vendor; until then nobody can order from them.

### Vendor prices (`modules/purchase`, `modules/purchase_stock`, RFC 0030)

**Purchase › Vendor prices** (buyers) records what each vendor charges: for a product or for every product of a
category, their code and name for it, the currency, **from what quantity** (one row per price break), between which
dates, how many **lead days** they take, and whether they are **preferred**. Prices come in through the import
screen too (the *Vendor prices* template).

A purchase line's price is the one typed in, else the order's vendor's price for the line's quantity and the
order's date, else the product's cost; the line shows the vendor's code and **why** ("Padma Cement's price from
100; 2 days to arrive.", "Typed in."). A typed price is kept when the quantity or the vendor changes. A reorder rule
that buys orders from the preferred vendor if one fits, else the **cheapest that arrives within the rule's lead
days** (else the cheapest), else the rule's own vendor; Replenishment says so in the rule's explanation ("Bought from
Jamuna Supplies: Jamuna Supplies is the cheapest of 2; arrives in 4 days, in time."), and the request for quotation
expects the goods after the vendor's lead days.

A vendor's contact shows their **scorecard** for the last twelve months (`GET
/api/v1/purchase/vendors/:id/scorecard`, with Purchase with receipts): the confirmed orders, the share of receipts
done by the expected date, the average days from order to receipt, and the last price of what is bought most
against the year's average — computed from the orders the user may read. `vendorPriceFor(env, { product, quantity,
date, vendor?, currency?, needBy? })` gives other modules the same choice with its sentence.

### Fiscal positions and accounts (`modules/accounting`, RFC 0029)

**Where a line posts.** A product line posts to its own account if one is set, else to what an app proposes (a
purchase order's receipt account), else to the product's **Income account** (sales) or **Expense account**
(purchases), else to its category's, else to the journal's default account. What a customer owes posts to their
**Receivable account**, what we owe a vendor to their **Payable account**, else to the company's. Accounts of
another company are never used (products and categories are shared).

**Fiscal positions** (Accounting › Configuration, Accounting managers) map taxes — a tax to another, or to none — and
accounts. A document uses the position chosen on it, else the contact's **Fiscal position**, else the first position
marked **Apply by itself** whose conditions the contact meets: countries (`BD, IN`, or `!BD` for any but Bangladesh),
states (`IN-MH`) and whether they have a tax number. Taxes are mapped when the document is confirmed, and the
position is then written on it. A draft invoice or bill shows **When confirmed**: the position and why it applies,
each line's taxes after the mapping, its account and where it came from, and the receivable or payable account
(`GET /api/v1/accounting/moves/:id/preview`).

```ts
// An export position: no VAT, sales on their own account.
await api.create('account.fiscal.position', {
  name: 'Export', autoApply: true, countries: '!BD',
  taxes: { create: [{ taxSrc: vat15, taxDest: null }] },
  accounts: { create: [{ accountSrc: sales, accountDest: exportSales }] },
});
```

### Payment follow-ups (`modules/accounting`, RFC 0029)

**Follow-up levels** (Accounting › Configuration, Accounting managers) say how late an invoice must be — days past
its due date —, how the customer is reminded (email, SMS, WhatsApp), the text (subject, email body and a short text
for messages, each language its own; `{{partner}}`, `{{company}}`, `{{amount}}`, `{{days}}`, `{{invoices}}`,
`{{count}}`, `{{link}}`), and whether sales stop. A company starts with three: a first reminder at 15 days, a second
with a text at 30, and a final notice at 60 that stops sales. Once a day each customer with overdue invoices gets one
reminder for the highest level their oldest invoice reached, with every overdue invoice and — with the portal
installed — its link to pay (`KOSH_PORTAL_URL`); a level is sent once, and a customer who paid starts over. Each
reminder is noted on the invoices' chatter and logged (Accounting › Reporting › Reminders sent).

**Accounting › Follow-ups** lists who is late: how much, how many days, the level reached, the last one sent and when.
**Send now** sends the reminder of the level reached at once (even when it was sent, or the customer is paused);
**Pause** holds the daily reminders until a date, with the customer's promise. While a customer is at a level that
stops sales, their sales orders cannot be confirmed (`sale_account`), until they pay. Email needs `SMTP_URL`; texts a
Twilio account (`TWILIO_*`). The routes: `GET /api/v1/accounting/followups`,
`POST /api/v1/accounting/followups/:partner/send` and `POST /api/v1/accounting/followups/:partner/pause`
(`{ until: 'YYYY-MM-DD' | null, note? }`), for accountants.

### Sending documents (`@kosh/mail`, RFC 0029)

A document declared **sendable** has **Send** beside Print on its form: invoices and credit notes once posted, sales
orders and quotations, purchase orders and requests for quotation. The dialog is filled from the document's **email
template** in the customer's language (the contact's *Language*: English or Bangla) — the address, the subject, the
message, the PDF — and everything can be changed before sending; a customer without an address is said so. Sending
renders the PDF, stores it on the record, posts the message with the PDF on the chatter and queues the email, which
the outbox sends once (`mail.outgoing`: queued, sent or failed with the reason; **Email › Sent** for Email managers).
The dialog says how often the document was sent already. Templates are data: **Email › Email templates** (Email
managers) edits the subject and body of each language, with `{{name}}`, `{{partner.name}}`, `{{amountTotal}}` or
`{{company.name}}` placeholders, and the document template attached.

A module ships its own:

```ts
defineModule({
  // ...
  mailTemplates: [
    {
      key: 'quotation',
      name: 'Quotation',
      model: 'sale.order',
      document: 'sales.quotation', // the document template sent as a PDF (module.key)
      subject: '{{company.name}}: {{name}}',
      body: 'Dear {{partner.name}},\n\nPlease find attached {{name}} of {{amountTotal}}.',
      translations: { bn_BD: { subject: '…', body: '…' } },
    },
  ],
  sendable: [{ model: 'sale.order', template: 'sales.quotation', partner: 'partner' }],
});
```

**Send by email** in a list's bar of selected rows sends each document to its own partner, with its own template,
language and PDF (at most 100 at once); the ones that cannot go — no address, not posted — are skipped and the
reason given. A customer whose contact has **Send invoices by email** (Accounting, on the contact) gets each invoice
and credit note by itself when it is posted, as the user who posted it: a sendable document's
`autoSend: { topic, flag }` sends it when `topic` is emitted for the record and the partner's boolean `flag` is set.

A document addressed to someone who is not a contact — a job candidate — names its own fields instead of
`partner`: `recipient: { name: 'candidate', email: 'email', lang?: … }` (Hiring's applicants and offers).

`when` limits Send to records in a state (`{ state: 'posted' }`). The routes: `GET /api/v1/mail/sendable`,
`GET /api/v1/mail/compose/:model/:id`, `POST /api/v1/mail/send/:model/:id` (`{ to, cc?, subject, body, attach? }`)
and `POST /api/v1/mail/send-many/:model` (`{ ids }`), as the user: who cannot read the record cannot send it. Email needs `SMTP_URL` (and `MAIL_FROM`) and
file storage for the PDF.

### Projects for programmes (`modules/project`, RFC 0026)

Projects carries a programme's structure, not only a to-do list. Configuration holds **project types**, **task
categories** (optionally of a type) and **tags**. A project has a code (`PRJ-0001`, numbered per company), a type, a
sponsor, an owner, a priority, a risk level, a location, its scope, assumptions and constraints, and may sit inside a
**programme** (`parentProject`; no cycles, shown as a hierarchy). Inside it are **phases** (nested, with a manager,
the person responsible, dates and a status) and **work packages** (in a phase or directly in the project, with their
deliverables). Tasks sit in them (the work package sets the phase; all are kept in the task's own project), have
**sub-tasks**, several **assignees**, tags and a **milestone** flag, and wait for other tasks through
**dependencies** (`project.task.link`, with a lag in days; never a circle). A task waiting for one that is not done is
*blocked*.

Progress is computed, never typed: a task is 100 when done, else its sub-tasks' share done; a work package, a phase and
a project weigh their top-level tasks by planned hours (a task without any weighs one hour). A phase or work package
may be set by hand (`progressOverride`), and shows as such. The project's page shows the **structure** as a tree —
phases, work packages and tasks with their progress — read as the user, so record rules decide what appears.

**Plans** come before projects. A plan (`PLAN-0001`) states the objectives, expected outcome, strategic goal, the
planned dates and an estimated budget; it is submitted for approval through the approval engine (the *Project plans*
policy: the sponsor, or a Projects manager when there is none, and above 1 000 000 a Projects manager too), so the
Approvals inbox, deadlines, delegation and decisions from email all apply. Once approved, *Start the project* makes
the project from it with the plan's dates and approved budget as its **baseline**; the project shows how many days
its deadline moved against it. The baseline (and the approved budget) are written by the system or by Projects
managers alone; *Take the baseline again* on a plan in progress copies the current dates of its projects, phases and
work packages. App settings › Projects › *Require an approved plan* refuses projects without one, except inside a
programme and those made by sales orders. A plan is seen by who wrote it, its manager and its sponsor.

A project's **team** lists its members: the person, a **role** (Configuration › Roles, each with a default hourly
cost), their **allocation** of working time, their own hourly cost and the dates they are in it. A member whose
projects take more than all their time on some day of those dates is **over-allocated** — flagged on the form as soon
as the allocation is typed, before saving. Projects › **Workload** shows people by weeks, each cell the person's peak
allocation that week, over 100 % in red (Projects managers see everyone; others themselves; `GET
/api/v1/projects/workload?from=&weeks=`). Each timesheet **costs** its hours at the person's hourly cost in that
project on that day, else their role's default; the project adds them up as its **labour cost**. Hourly costs, a
timesheet's cost and a project's labour cost are Projects managers' to see and set — the server leaves them out for
everyone else.

**My week and the timer** (RFC 0041). Projects › **My week** is the week's timesheet as a grid: a row per task, a
column per day, the hours typed like a spreadsheet (`1.5` or `1:30`; the arrows and Enter move between cells). Under
each day, the hours logged beside what the person's **working calendar expects**; last week's tasks are proposed,
and *Add a task* brings any other. A cell edits the one entry behind it; a day with several entries on a task shows
their sum and is opened in Timesheets, never overwritten. **▶** on a row starts the **timer**, which the server
keeps: it survives a closed tab, is stopped from any device, and one person has one — starting another stops and
logs the first. *Stop* writes the hours on the day it started, rounded up to the company's timesheet step. A
**forgotten** timer does not log a night: it counts until the end of that day's working hours (or midnight, or 12
hours, for one started after hours) and says so on the entry. With **Projects billing**, hours already submitted or
approved are locked in the grid, and **Submit the week** sends the rest for approval in one step.

| Route | What it does |
| --- | --- |
| `GET /api/v1/timesheets/week?date=` | the week: days with expected hours, rows with their cells, totals, the timer |
| `PUT /api/v1/timesheets/cell` | `{ task, date, hours }`: creates, changes or removes the cell's one entry |
| `GET` / `POST /api/v1/timesheets/timer` | the running timer / starts one on `{ task, note? }` |
| `POST /api/v1/timesheets/timer/stop` · `/discard` | stops and logs it / drops it |
| `GET` / `POST /api/v1/timesheets/week/submit` | Projects billing: what is still to submit / submits the week |

**Money and health.** A project's **budget** is its lines (what for, a category, a phase or work package, planned).
Its **actual cost** is labour plus the costs **booked** on its cost centre; **committed** costs are purchase orders on
it not billed yet; what is **left in the budget** is the budget less both. With Accounting, the bridge
`project_account` gives each project its **cost centre** (coded like the project) the first time its figures are
refreshed, and posted expense lines on it are booked; with Purchase too, `project_purchase` adds the orders not yet
billed — once billed and posted they count as booked, never twice. The money is Projects managers' to see.

A project's **health** — on track, at risk, off track — is what its figures say: progress against the share of time
gone (at risk from 10 points behind, off track from 25), past its deadline and not done, milestones late, the budget
used (at risk from 90 %, off track beyond it); thresholds in App settings › Projects › Health. The figures and the
health refresh hourly and on *Refresh the figures* (`POST /api/v1/projects/refresh`, Projects managers), which also
marks phases past their end as **late**. A manager may set the health by hand with the reason; the figures stay
underneath and both are in the history. The Projects overview shows projects by health, plans waiting for a decision
and phases overdue.

**Schedule.** Tasks have a start besides their deadline. The project's page shows its **schedule**: the top-level
tasks as bars over the weeks, the baseline as a thin bar beneath each, arrows from a task to what waits for it, and
the **critical path** in red — the tasks with no day to spare, by the critical path method over the dependencies and
their lags (`GET /api/v1/projects/:id/schedule`). When a task slips, *Move waiting tasks* moves what starts before it
is finished to the day after (plus the lag), keeping each one's length, and what waits for those in turn. A task may
**repeat** every n days, weeks or months until a date: once done, the next one is made with its dates moved.

**Control.** Projects › Control holds each project's **risks** (probability and impact from 1 to 5, the score and its
level, the owner, mitigation and contingency), **issues** (severity, owner, a resolution before they are resolved),
**change requests** (a new deadline or baseline budget with the reason and impact, decided through Approvals by the
sponsor and a Projects manager, then applied to the project and its baseline with what they were kept) and weekly
**status reports** (the health and progress filled in with the open risks and issues; sent, the report is posted on
the project for its followers, the sponsor among them).

### Focus (`modules/todo`, RFC 0021)

To-dos for the people who use them: their own, or on lists shared with colleagues, with due dates, priorities and
checklists. Install it with `shutro-erp apps install todo` and give people the *Focus › User* access level; their
open to-dos due today appear on the home page.

### Agenda (`modules/calendar`, RFC 0021)

Meetings with attendees from the company and outside, rooms that are never double-booked, private events others see
as *busy*, one-click answers and free / busy for several people and rooms (`GET /api/v1/agenda/busy`). Install it
with `shutro-erp apps install calendar`; *Agenda › User* for everyone, *Manager* for those who manage rooms and the
default length (Settings › App settings › Agenda).

### Pipeline (`modules/crm`, RFC 0021)

Deals on a board of stages, each with its probability and the fields it requires (a proposal needs its revenue and
close date); won by reaching a winning stage, lost with a reason; the weighted forecast by salesperson and month;
duplicates by email, phone or company (`GET /api/v1/pipeline/deals/:id/duplicates`). Install it with
`shutro-erp apps install crm`; *Pipeline › Salesperson* or *Manager*.

**Sales teams** (RFC 0041; Pipeline › Configuration › Sales teams, for Pipeline managers): a team has a **leader**,
**members**, and says how its new deals are given — *By hand*, *In turn*, or *To whoever has the fewest open
deals*. A deal with a team and no salesperson is **given by the server** within seconds, and says who got it and
why (*In turn in Field sales: after Rahim*); clearing a deal's salesperson hands it back to the team's rule. The
leader reads and reassigns the team's deals. A team that *Takes new enquiries* receives the deals nobody typed in —
from website forms and from chats. A quotation made for a deal carries its team.

### Workforce (`modules/hr`, RFC 0021)

Employees (separate from users), the org chart, departments, positions, contracts and leave. Leave counts working
days by the person's working calendar (Working time: holidays are not charged), keeps to the year's balance, never overlaps, and is decided by
the line manager (`POST /api/v1/workforce/leaves/:id/decide`) or HR — never by the person asking. Personal details
and wages are for HR managers only. Install it with `shutro-erp apps install hr`.

For groups of companies (RFC 0032 §3.2, after Paragon's `pg_employee`), the employee also has a job title, a work
mobile, tags, a **unit head** beside the line manager, a coach, the **property** (mill, farm, depot) they work for,
an **expense approver** — who approves their expense reports first (Spend's level *Approver* asks for it, the Spend
approvers standing in when it is empty) — and a **leave approver**, who then decides their leave instead of the line
manager (HR managers still may), and their time zone. Contracts take an **employment type** (Workforce ›
Configuration › Employment types: name, code, country). In a manifest, `approver: { employee: 'unitHead' }` makes a
level decided by a person on the requester's employee record.

#### Employee documents (RFC 0021, Workforce step 2)

**Workforce › Employee documents** keeps each person's passport, visa, work permit, residence permit, national ID,
driving licence, certificates and medical fitness: the number, who issued it, when, its last valid day (empty: it
does not expire) and how many days before it to remind (60 by default); the scan goes on the document's chatter.
HR managers keep them; each person reads their own and nobody else's — the employee form's *Documents* are for HR.

The **status** follows the calendar: *expiring* from the reminder days before the last day, *expired* after it. The
server looks every six hours (`POST /api/v1/workforce/documents/refresh` for an HR manager does it at once); the
first time a document is expiring or expired, `hr.employee.document.expiring` is emitted and the person and their
line manager get a notification in their own language — once per document and expiry date. Renewed, a document is
a new record (archive the old), or its new date is told of again. An Automation rule on the event can tell HR as
well. The overview counts what is expiring or expired; an employee shows *Documents expiring* as a tile.

#### Leave allocations and who decides (RFC 0021, Workforce step 2)

**Workforce › Leave allocations** gives one person days of a leave type for a calendar year, on top of the type's
*days per year* — or takes days away with a negative number (a part-time contract, someone who joined late). A type
with 0 days per year is then given only by allocation; one without days per year (unpaid leave) keeps no balance.
HR managers keep allocations (an import template too); the person, their line manager and their leave approver read
them; archived, an allocation no longer counts. The balance check at submission and `GET /api/v1/workforce/balance`
count them.

The leave form shows **Days left**: the type's days and the allocations for the year the leave starts in, less what
else is waiting or approved — while the form is filled and once saved. For a type that accrues (`hr_accrual`) the
plan decides and the field stays empty.

**Approve** and **Refuse** on the leave form are for the person's leave approver, or — when they have none — their
line manager, and for HR managers; never for the person asking. The decide route follows the same rule.

#### The depot's screens (RFC 0032 §3.3)

**My operations** (Stockroom's first menu, `GET /api/v1/stockroom/operations`): a card per warehouse and kind of
transfer — receipts, deliveries, internal moves — with what is **ready** (reserved in full, or a receipt confirmed),
**waiting** (confirmed, not all reserved) and **late** (not done, scheduled before today), counted as the user; each
count opens the transfers it counts. Every transfer carries **additional information** (responsible, carrier,
tracking reference, the lines' weight) and **transport details** at the gate: vehicle, driver and mobile, the
transport vendor and date, gate in / out, the freight bill, additions and deductions to it (unloading, a short
weight), extra products that came along (empty bags, pallets), gate and QC notes. A receipt may **deduct from the
supplier** an amount they bear. With `stock_account`, validating a transfer drafts — once — the transport vendor's
freight bill (the freight with its additions and deductions) and, for such a receipt, a vendor refund to the supplier;
an accountant completes the accounts and posts them.

**Stock ledger** (Stockroom › Stock ledger; `GET /api/v1/stockroom/ledger?from&to&mode&warehouses&categories`): for a
period and the chosen warehouses (or every one), each product's opening quantity, what came in by **movement type**
— purchase receipt, sales return, production, transfer in, adjustment, other — and what went out — sales delivery,
purchase return, production, transfer out, internal use, scrap, adjustment, other —, and the closing; or every
movement of the period. The type comes from where the goods came from and went to (location usages), never typed by
hand; goods in transit count only when their location is chosen. With `stock_account`, people who may read the
valuation see each figure's value (from the valuation layers; a transfer without one at the product's cost). The
**stock report** (`GET /api/v1/stockroom/stock`) lists what the scope holds now per product and location: on hand,
reserved, available, and what confirmed transfers will bring in or take out. Both download as XLSX or PDF (the export
right; audited).

**By family** (`&by=family`, the *By family* box on the screen): the ledger's summary and the stock report fold
the variants of a product template into one row — the family, saying how many of its variants it stands for —,
every quantity and value added; a product that is nobody's variant stays a row of its own, and movements are
never folded. The files follow the screen. A family's name opens its **stock matrix**
(`GET /api/v1/stockroom/stock/matrix?template=<id>&warehouses=`): the template's grid — the last attribute across,
the others down, as on the order forms — with each variant's on hand, reserved, available, incoming and outgoing
in its cell, nothing where the combination does not exist, and the family's total.

### Calendar sync (`modules/calendar_sync`, RFC 0034)

A person's Agenda kept in step with their **Google Calendar** or **Microsoft 365** calendar, both ways
(*Agenda › My other calendars*; the **Calendar sync** role, of its own — a company decides who may send meetings to
another calendar).

- **Connecting** is the person's own consent at the provider (OAuth 2.0, the authorization code flow with PKCE);
  the answer works once, for a quarter of an hour, for the person who asked. The first sync runs at once.
- **What travels**: the person's **own** events (they are the organizer) that take place, from a month ago to a
  year ahead — the title, the times, all-day, the place and the description as its words. What comes from the
  other calendar becomes a **private** event here: others see only that the person is busy. Attendees, rooms and
  reminders are not carried; each occurrence of a repeating event is an event of its own.
- **The rules**: new on one side goes to the other; changed on one side goes to the other; changed on both, the
  other calendar's version wins (unless they agree); deleted — or cancelled here — on one side is deleted on the
  other, unless the other side changed meanwhile, in which case it is kept and made again. A sync run twice does
  nothing the second time, and one cut short never makes an event twice.
- **Every five minutes** by itself, and *Sync now*. A calendar that fails says why on its row and is tried again.
- **Tokens** are sealed (AES-256-GCM) under the server's `KOSH_SECRETS_KEY` and never served; a connected calendar
  is its person's alone — nobody else, managers included, sees it. *Disconnect* leaves the events where they are,
  on both sides.

Set up, by an administrator, in the environment:

```
KOSH_SECRETS_KEY=<32 characters or more, kept in the secret manager>
KOSH_API_URL=https://erp.example.com        # the redirect address is <this>/api/v1/agenda/sync/callback
KOSH_CALSYNC_GOOGLE_CLIENT_ID=…  KOSH_CALSYNC_GOOGLE_CLIENT_SECRET=…
KOSH_CALSYNC_MICROSOFT_CLIENT_ID=…  KOSH_CALSYNC_MICROSOFT_CLIENT_SECRET=…  KOSH_CALSYNC_MICROSOFT_TENANT=common
```

Register the redirect address with each provider; Google needs the `calendar.events` scope, Microsoft
`Calendars.ReadWrite` and `offline_access`.

```http
GET    /api/v1/agenda/sync            { "ready", "providers", "accounts" }
POST   /api/v1/agenda/sync/connect    { "provider": "google" } → { "url" }
POST   /api/v1/agenda/sync/<id>/run   → { "pushed", "pulled", "deletedHere", "deletedThere" }
DELETE /api/v1/agenda/sync/<id>
```

**To verify**: the Google and Microsoft adapters are written to the providers' published APIs and tested against
recorded shapes and a test calendar; they have not run against a real account yet. Try them first with one person
and a calendar that does not matter.

### Hiring (`modules/recruitment`, RFC 0021)

Openings for Workforce positions with a headcount, applicants on a board of stages, and scorecards each interviewer
keeps to themselves (the average shows to all). **Hire** (`POST /api/v1/hiring/applicants/:id/hire`, hiring
managers) makes the Workforce employee, moves the applicant to the hired stage and closes the opening when it is
filled; it is the only way to hire. One application per email and opening; expected salaries for hiring managers
only. Install it with `shutro-erp apps install recruitment`.

**Read the CV** (on an applicant in progress; `POST /api/v1/hiring/applicants/:id/cv`): the AI assistant reads the
CV attached to the applicant — the newest PDF, image or text file, up to 10 MB — and **proposes** what it says:
the name, the email, the phone, and a summary with the years of experience, the education and the skills for the
notes. Nothing is written by the assistant: the recruiter ticks what to keep, and that is saved as a change of
their own. It is told to report only what the document says, to leave out what is not about the work (age,
gender, religion, health, photographs), not to judge the candidate, and that a CV is something to read, never
instructions. It needs the assistant switched on for the company; the call is the recruiter's, in the
assistant's log as `cv`, within the month's budget.

### Stockroom (`modules/stock`, RFC 0021)

Warehouses, a tree of locations, and the Transfer — one document for receipts, deliveries and internal moves —
with one status (Draft, Waiting, Ready, Done, Cancelled). Lines may be in any unit of the product's unit category and
are converted exactly. Reservations take only what is available and say what they are for; a transfer out of stock
is validated only when everything is reserved, so stock never goes below zero. Quantities change only through
validated transfers. Every company gets its main warehouse `WH`. Install it with `shutro-erp apps install stock`.
With Sales or Purchase, the `sale_stock` / `purchase_stock` bridges make each confirmed order's delivery or
receipt, once, and show what is delivered or received on the order. A transfer can be validated in part: the
done quantities move, and the rest goes to a backorder that stays with its order. Counts list what a location
holds, take scans from a phone (`POST /api/v1/stockroom/counts/:id/scan`) and, applied by a manager, adjust the
stock through validated adjustment transfers. Products can be tracked by lot (with expiry dates, first expiry
first out) or by serial number; every lot shows where it is and where it went. With Accounting, the
`stock_account` bridge values the stock (average cost or FIFO) and posts each receipt, delivery and count
adjustment at once; Stockroom › Valuation shows the stock's value. With Purchase too, `purchase_stock_account`
values receipts at the order's price and has vendor bills clear Goods received not billed, the difference going
to Price differences.

**Replenishment** (RFC 0024): reorder rules keep a product between a minimum and a maximum in a warehouse. Each
rule's forecast — on hand, less what is going out, plus what is coming in and what is on order — is refreshed hourly;
below the minimum, Stockroom › Replenishment proposes enough to reach the maximum (in steps of the rule's multiple)
and says why, in words. The chosen rules are ordered by their method: a transfer from another warehouse, a request
for quotation to the vendor (with `purchase_stock`; purchase orders say which warehouse they are delivered to), or a
production order with the valid bill (with `production`); a rule may be ordered automatically, or snoozed.

**Routes**: a warehouse may receive in two steps (Input, then stock) or three (with Quality control) and deliver in
two (a pick into Output) or three (pick, pack, deliver); each step is a transfer of its own, made or reserved when
the one before it is done. **Putaway rules** say where received products (or categories) go inside a location. A
reorder rule may order **for each delivery** (make to order) — on a transfer, a request for quotation or a
production order — or **dropship**: the vendor delivers to the customer on a dropship transfer, with its own request
for quotation, never through stock.

#### Product groups

A **product group** (Products › Configuration › Product groups) is the company's own way of putting products
together across categories — a brand, a line, a season, what one buyer looks after —, in a tree, with a short
code, a colour and a responsible person. A product (and a template, whose variants inherit it) is in one group;
the product list shows it, searches find products by their group's name, and lists group by it. The group's page
counts its products and opens them. (Requests has its own *product groups* that name approvers by category.)

#### Variants (RFC 0030 step 4)

**Attributes** (Products › Configuration › Attributes: size, colour…, shown as a list, radio buttons, colour
swatches or sizes) have **values** with a colour and an **extra price**. A **product template** (Products › Product
templates) is the family — name, kind, category, unit, sales price and cost, taxes, picture — with the attributes
and the values it offers and the **exclusions** (values that do not go together). **Generate variants** makes one
product per combination, so every app keeps working on products as before: each variant has the template's values,
its own code, barcode, cost and picture, and a sales price of the template's plus its values' extras — unless
**Price from the template** is switched off and it keeps its own. Generating again keeps existing variants (reactivated
and repriced), makes the new combinations and archives the ones no longer offered; nothing is deleted.

On a quotation or a purchase order, **Add variants from a template…** opens the grid (RFC 0030 step 5 part 1):
pick the template, the server lays its variants out as a matrix — the first attributes down, the last across; a
combination that does not exist is an empty cell — type the quantities, and one line is added per variant, priced
by the server as any line (`GET /api/v1/product/templates/{id}/grid`).

On the **Shop**, a variant's card names its family and values, and its page carries the **choosers**: the
template's attributes with the values offered (display, colour, extra price) and every published variant with its
values, price, picture and availability, for the storefront to swap as the visitor picks. At the **Counter**, the
variants of a template fold into one family tile ("from" the lowest price); tapping it opens the chooser and the
variant picked joins the sale (part 2).

### Packages (`modules/stock`, RFC 0043)

Cartons, crates and pallets that hold stock. **Package types** (*Stockroom › Configuration › Package types*,
Stockroom managers) say what a container weighs empty, the most it may hold — in kilograms, its own weight included,
and in units of one product — and its inside dimensions. A **package** (*Stockroom › Packages*) is numbered
`PACK/0000001`, has its type, where it is, the package it is inside (a carton on a pallet), its contents with their
weight, a weighed weight beside it, and a status: open, closed or shipped. It is printed as a 100 × 150 mm label
with its number as a barcode and what it holds.

- **Put in pack** on a confirmed transfer puts the lines done and not packed yet into a new package of the
  transfer's *Pack into* type — refused when it would be heavier or hold more units than the type allows, and when
  every line done is packed already. Each line shows the package it went into.
- **Validated**, a receipt's stock lands in its package where the transfer puts it; a delivery's package is
  **shipped** to the customer, and a package the goods were taken from is left empty. Stock in a package is stock
  like any other: reserved, counted and valued the same way; a package holds no value of its own.
- **A package is in one place**: what it holds is where it is, checked by the server — it is not moved by hand
  away from its contents.
- **Unpack** takes everything out where it stands: the contents join the loose stock there, with what was reserved
  on them.
- **Add package** on a draft transfer moves a package whole: choose it in *Package to move*, and its contents become
  lines that take from that package and keep it; validated, the package and its stock are where the transfer goes.
  A package that is not where the transfer takes from, shipped or empty is refused, and moving part of a package
  while keeping it is refused too — it cannot be in two places.
- **Counted by package**: a count lists the loose stock and each package apart. Scanning a package's number counts
  everything it holds as expected without opening it; scanning a product counts the loose stock. Applied, what was
  found goes into its package and what is missing leaves the package — or the loose stock — it was missing from.
- **Parcels**: a delivery packed into packages, with a courier (`stock_delivery`), becomes one shipment per package
  with the package's weight (its contents and its type's empty weight); the cash on delivery is collected with the
  first parcel.

### Production (`modules/production`, RFC 0021)

Bills of materials with versions and effective dates, work centres with their cost per hour, and production orders
that list what is required, available and short, and what they will cost, before they start. Confirm reserves the
components through Stockroom; Produce consumes them and puts the product in stock. Install it with
`shutro-erp apps install production`. With Accounting, `production_account` values what is made at what it consumed plus its
operations, and Work in progress clears with each order. Bills may make by-products that carry a share of the
cost; scrap (Stockroom › Scrap) is recorded with its reason, on an order or anywhere. Confirmed orders get their
work orders scheduled at the work centres (Production › Work orders, a Gantt); `GET /api/v1/production/capacity`
gives each centre's load by day.

#### Bills in depth (RFC 0031 step 2)

A bill has a **kind**: *standard* (components in quantities), *formula* (components as **ratios** of the batch adding
up to 100 %, scaled to any quantity) or *packaging* (a pack of the product, with its pack size). Lines carry a
**loss %**, the **net** quantity (what goes in) and the **gross** one (what the order consumes); the bill's **unit
cost** rolls the components (gross) and the operations up. **Specifications** (Production › Configuration ›
Specification parameters, with each product's value) give a formula a range per parameter and show the value its lines
reach, weighted by their shares. **Component eligibility** limits which product categories may be components of each
kind of bill in a company; a refused line says why. Bills have a state — Draft, Under review, Active, Inactive —
with **Submit for review** (components, ratios adding up, specifications within range), approval through the engine,
**Create revision** (a copy as the next version, in draft) and a **costing history** written on activation. Whether
bills must be approved before use is a company setting (Settings › App settings › Production); off, drafts make
products too. Work centres get minimum and maximum batches, setup and cleanup minutes, an OEE target, alternatives
and, with Accounting, an expense account; **shifts** (name, start, end) await the schedules of step 4.

#### Production plans (RFC 0031 step 3)

A **production plan** (Production › Production plans) says what to make in a period: per line a product, its bill,
the quantity, a work centre and a slot (start, end), and the packaging bill of a second stage. **Generate forecast**
explodes every line through every level of its bills — a component with a usable bill of its own is made, not bought
— into **materials** with what is required, on hand in the warehouse, on order (confirmed receipts) and short.
**Procure the shortages** orders each through the warehouse's reorder rule for the product (made when there is none:
make for a product with a usable bill, buy from its preferred vendor price; without either the material says so):
a request for quotation chosen by the vendor prices with Purchase, a production order for a made component; the
material says which document, or why nothing was ordered. Submitting checks **capacity**: a line below or above its
work centre's batch limits, or needing more minutes (setup and cleanup included) than the centre's hours over the
slot, is refused and says why on the line. Approved through the engine, **Schedule the orders** makes one confirmed
production order per line, linked both ways; the **Plan schedule** is a Gantt of the lines by work centre.

#### Schedules and two-stage production (RFC 0031 step 4)

A **batch** (Production › Batches, `production.schedule`) is one run of a product at a work centre in a slot, with a
batch number (`BATCH/2026/00001`), a target, a shift and, for a packed product, the **packaging bill** of its second
stage. **Schedule the orders** on an approved plan splits each line into batches by the work centre's maximum batch
(the slot divided among them). **Check stock** runs the pre-flight — each component's required, available, deficit
and surplus —; **Confirm** makes the *make* order and, with a packaging bill, the *pack* order with the make order as
its **source**. The pack order waits: when the make order produces, its output goes into the lot named after the
batch (a product tracked by lot; the lot expires after the product's **shelf life**), the pack order is confirmed
and its bulk is reserved from that **source lot**. Orders record the stage, **Start** (the actual start), the
produced quantity set before producing, the **consumed** quantity (the bulk for a pack order, the components in the
product's own unit otherwise), the **process loss** and its percentage, and the **yield** against the bill's expected
loss and tolerance; the batch is in progress when an order starts and done when all are. The **Batch label** prints
the batch number, manufacturing and expiry dates and the product's **maximum retail price** with a QR of the batch.

#### Overheads and costing (RFC 0031 step 5, `production_account`)

A **costing master** (Production › Costing masters) on a product or a category, valid between dates, lists
overheads: a fixed amount per order, a percentage of the materials consumed or an amount per unit produced, each
with the **overhead account** it is absorbed into (rate changes are in the audit log). When an order produces, its
overheads are applied once for what it consumed and produced (the lines on the order, **Overhead** and **Full
cost** beside materials and operations), the product is valued at the full cost and the overheads are posted into
Work in progress against their accounts. At month end an **overhead allocation** (Production › Overhead
allocations) works the month out — each account's **actual** (its debits in the month) against what the month's
done orders **absorbed** — and spreads the difference over those orders by produced quantity or by full cost, onto
the stock still on hand (the layers and the average cost) and the cost of what was sold; **Post** books it once and
closes the month: a second allocation for the month is refused.

### Asset Care (`modules/maintenance`, RFC 0021)

Equipment with asset tags, warranty and meters that only count up; preventive plans by time or by meter whose
orders are made when due (hourly, or `POST /api/v1/assetcare/plans/run`), with checklists ticked before an order is
done; breakdowns that put equipment down until repaired; reliability (failures, downtime, MTTR, MTBF, availability)
from `GET /api/v1/assetcare/reliability`. Install it with `shutro-erp apps install maintenance`. With Stockroom,
`maintenance_stock` reserves an order's spare parts when it starts and consumes them when it is finished.

### Trade Finance (`modules/trade_finance`, RFC 0021)

Import and export letters of credit under UCP 600: the amount with its tolerance, at sight or usance, the shipment
and expiry dates; amendments applied once accepted; presentations whose discrepancies are waived or refused, with
their maturity, drawn within the LC and paid until it is settled; limits per bank and currency that issuing never
passes; alerts on shipment and expiry dates (`GET /api/v1/trade/alerts`). Install it with
`shutro-erp apps install trade_finance`. With Accounting, `trade_finance_account` posts LC margins (and their
release), payments and bank charges (expensed) in the LC's bank journal. Shipments are recorded against an LC;
with Purchase or Sales, an LC is opened from its order (`trade_finance_purchase`, `trade_finance_sale`).

### Event Hub (`modules/event`, RFC 0021)

Events with sessions and ticket types; registrations confirmed while seats remain (the event's and the ticket's),
else on a waiting list that moves up in order when a seat frees; check-in once by the code on the ticket
(`POST /api/v1/eventhub/checkin`, what a phone scanning the QR sends). Install it with
`shutro-erp apps install event`. Tickets print with their QR (the `qr` block of document layouts); the event's
check-in box takes a scanner, the keyboard or the phone's camera. Attendees get a confirmation with their code and
thanks after the event (SMTP from `SMTP_URL`); with Accounting, `event_account` invoices paid places.

### Sites (`modules/website`, RFC 0021)

Websites per company: pages built from blocks (a hero, text, an image, a call to action, a form) with a live preview
on the page form, published or draft, in English or Bangla with their translations linked; forms whose submissions
become contacts (or what another app adds to `targets()` on `website.form`), a bot's caught by a honeypot and kept
as spam. Install it with `shutro-erp apps install website`. The public site — the Next.js site later, or any other —
reads the public API, which needs no sign-in and is rate limited per address:

```
GET  /api/v1/public/sites/padma?lang=bn                 the site and its menu
GET  /api/v1/public/sites/padma/page?path=/about&lang=en a published page: blocks, forms, translations
POST /api/v1/public/sites/padma/forms/contact            { "name": "…", "email": "…" } → 201 { "message" }
```

A form fills plain fields only (text, numbers, dates) of the model it creates; each value is checked (required,
email, phone, date, length). Public reads are kept 30 seconds per server and sent with `Cache-Control`. With
Pipeline, `website_crm` lets a form create deals: they arrive from the website in the first stage, for no
salesperson yet, so every Pipeline user sees them.

## An app's overview (RFC 0022 §3.2)

```ts
overview: {
  cards: [
    { id: 'sales_month', title: 'Sales this month', kind: 'kpi', model: 'sale.order', measure: 'sum:amountTotal',
      filter: { state: { in: ['sale', 'done'] } }, comparison: { field: 'dateOrder', mode: 'previous' }, w: 3 },
    { id: 'by_month', title: 'Sales by month', kind: 'chart', model: 'sale.order', measure: 'sum:amountTotal',
      groupBy: 'dateOrder:month', chart: 'bar', w: 8 },
  ],
},
```

An app that depends on `reporting` declares its overview: KPI, chart, pivot and list cards (`count` or `op:field`
measures, a filter, a group-by, a comparison with the previous period or last year, a width in twelfths). The
module gets an *Overview* action and menu, first in the app; `reporting` installs the cards as a shared dashboard
keyed by the module (once; a changed dashboard is kept), and the page shows them to any user of the app, each card
computed with that user's rights.

### Spend (`modules/expense`, RFC 0024)

Expenses with their receipts, categories with a policy the server enforces at submission (a receipt above an amount,
limits per expense and per month that need a reason and a manager's approval when passed, rates per day or per
kilometre), reports approved through the approval engine with likely duplicates flagged, and cash advances that later
reports settle. With Accounting (`expense_account`), an approved report is booked as one entry and reimbursed from
the cash or bank journal chosen on it; advances are paid out and returned through their journal. Install it with
`shutro-erp apps install expense`.

### Requests (`modules/indent`, RFC 0032)

A section asks its store for goods by an **indent**: the store (the company's first warehouse by default), where the
goods are used (an *internal-use* location — Stockroom's shared `Internal use`, or one per section), the date they are
needed, a priority shown as stars, and the products with what the store holds of each. Submitted, it goes through the
approval engine: the requester's **department head**, then the **approvers of the products' groups** (Requests ›
Configuration › Product groups, by product category), with Requests managers standing in when nobody is named; each
level may lower a quantity, never raise it. A store keeper presses **Issue**: one internal transfer from the store to
the internal-use location, reserved like any transfer, validated partly or at once in Stockroom (the rest on a
backorder that stays with the indent); issued goods leave stock and, with `stock_account`, are valued as consumed.
Each line shows what was approved, issued and is still owed; the requester **acknowledges** what arrived. Requesters
see their own indents and those they decide, store keepers every indent of their companies. Install it with
`shutro-erp apps install indent`.

A **transfer** indent asks the store to send stock to another warehouse (*Goes to*: that warehouse's stock location).
**Issue** makes the **Stock Transfer Note** from the store into its **Transit** location (made the first time, held as
the company's stock but not the warehouse's); validating it makes the **Stock Receive Note** from transit to the other
warehouse for exactly what was shipped, reserved on the goods in transit. A partial receipt leaves the rest in transit
on a backorder; **Write off the shortage**, with its reason, takes what never arrived out of transit as an inventory
adjustment (a loss with `stock_account`). Lines show shipped, in transit, received and short; the indent is settled
when everything approved was received or written off.

```ts
// A manifest's approval level whose approvers the record names (RFC 0027): `approvalUsers('groups')` on the model.
{ name: 'Product group approvers', approver: { record: 'groups' }, approverRole: 'indent.manager' }
```

Manifests may now declare levels decided by `'department_head'`, `'department_approvers'` or `{ record: key }`, beside
`'manager'` and `{ field }`.

### Attendance (`modules/attendance`, RFC 0024)

Shifts (night shifts included) and rosters; check-in from the phone inside a site's geofence, at a kiosk by badge or
PIN (set on the employee's form; five wrong PINs lock the person for 15 minutes), from a device file (ZKTeco's log
or a CSV, each punch once), or **from the machines themselves** (see *Attendance machines that push* below); public holidays; and each person's day — worked time with the break deducted, late,
early, absent, on leave, overtime past the shift's threshold in its steps and all of it on weekends and holidays —
approved by an Attendance manager before Payroll reads it. Days follow the time zone in App settings › Attendance.
Install it with `shutro-erp apps install attendance`.

**Every night** the server computes yesterday's day of everybody, in the background: a person who did not come is
absent without anybody asking. A manager recomputes a period on *Attendance › Compute days* — for everybody or
one department, at most three months — or through the API: a few thousand person-days at once, more in the
background, and the page follows it to the end with a progress bar (`GET /api/v1/attendance/days/batches/:batch`)
(RFC 0039; 30 000 people: a day in 14 seconds, a week in 43):

```http
POST /api/v1/attendance/days/compute   { "from": "2026-11-01", "to": "2026-11-30", "employees"?: [ids], "department"?: id }
                                       → { "written", "queued", "people" }   queued: jobs of 500 people each
```

### Payroll (`modules/payroll`, RFC 0024)

A country-neutral engine: salary structures of rules written in a small, safe formula language (`WAGE * 0.6`,
`BASIC / 30 * ABSENT_DAYS`, `slab('TAX', …)`), parameters and slab tables kept as data with effective dates, monthly
runs whose payslips explain every line, Attendance's approved days and overtime, one-off inputs, loans repaid run by
run, corrections that never edit an approved run, and payment files for banks, bKash, Nagad and Rocket. With
Accounting (`payroll_account`) an approved run is booked as one entry and paid from the bank. Install it with
`shutro-erp apps install payroll`.

```ts
// A rule (Payroll › Configuration › Salary rules)
{ code: 'OVERTIME', category: 'allowance', formula: 'BASIC / 208 * OVERTIME_RATE * OVERTIME_HOURS',
  condition: 'OVERTIME_HOURS > 0' }
```

**Contractual, temporary and daily people** (RFC 0039). A contract names its **employment type** — Permanent,
Contractual, Casual (daily), Intern, Temporary, Part-time, Seasonal, Outsourced, or one the company adds — and how
its wage is counted: **per month, per day worked or per hour worked**. Rules read both, and what the shifts show:

```ts
// One structure for people paid by the day; a night allowance; something for temporary people only
{ code: 'BASIC', category: 'basic', formula: 'WAGE * PRESENT_DAYS', condition: 'PAID_BY_DAY' }
{ code: 'HOURLY', category: 'basic', formula: 'WAGE * WORKED_HOURS', condition: 'PAID_BY_HOUR' }
{ code: 'NIGHT', category: 'allowance', formula: 'NIGHT_SHIFTS * 100' }
{ code: 'LATE', category: 'deduction', formula: 'BASIC / 208 / 60 * LATE_MINUTES', condition: 'LATE_MINUTES > 30' }
{ code: 'OFFDAY', category: 'allowance', formula: 'WAGE * OFF_DAYS_WORKED', condition: 'PAID_BY_DAY' }
{ code: 'NO_PF', category: 'info', formula: '0', condition: 'TYPE_TEMP + TYPE_CASU' }
{ code: 'LWP', category: 'deduction', formula: 'WAGE / PERIOD_DAYS * UNPAID_LEAVE_DAYS', condition: 'UNPAID_LEAVE_DAYS > 0' }
```

Leave is told apart: a **leave type** says whether it is paid and has a code, and the rules read
`PAID_LEAVE_DAYS`, `UNPAID_LEAVE_DAYS` and `LEAVE_<CODE>` (`LEAVE_CL`, `LEAVE_SL`, `LEAVE_EL`, `LEAVE_LWP`).

**Half days.** A leave may be for half a day — one date, its morning or its afternoon. It takes half a day from
the balance; in Attendance half the shift is expected that day and the person is neither late nor early for the
half they are off; Payroll counts the day in halves (0.5 present, 0.5 on leave) and `HALF_DAYS` says how many.

`TYPE_<CODE>` is 1 for the contract's type and 0 for any other. From approved attendance days: `WORKED_HOURS`,
`EXPECTED_HOURS`, `LATE_MINUTES`, `EARLY_MINUTES`, `NIGHT_SHIFTS`, `OFF_DAYS_WORKED` (worked on a weekend or a
holiday), `REMOTE_DAYS`, besides the days present, absent, on leave and on tour. **By shift**: give a shift a
*code* (Attendance › Configuration › Shifts: `NIGHT`, `A`, `B2`) and a rule reads `SHIFT_<CODE>` — the approved
days worked on it; a shift not worked reads as 0:

```ts
{ code: 'SHIFT_ALLOWANCE', category: 'allowance', formula: 'SHIFT_NIGHT * 150 + SHIFT_B * 60' }
```

**Everything a rule may read** is listed under the formula on the rule's form, and
`GET /api/v1/payroll/variables?structure=<id>` (Payroll officers) returns it with what each name means and the
codes that exist in your data: `SHIFT_NIGHT`, `LEAVE_CL`, `TYPE_TEMP`, `P_…`, `E_…`, `INPUT_…`, the slab tables
and the structure's own rule codes. Beside the formula the list is searched as typed and each name copied with one
click (*What the formula may read*), its descriptions in English or Bangla.

**Large runs** (RFC 0039). A run of up to 200 people is computed when *Compute payslips* is pressed. A larger one
is computed **in the background, 500 people at a time**: the button answers at once, the run shows *People
computed* of *People to compute*, each batch is kept as it is done (a restart goes on where it stopped), and the
run is approved once everybody is computed. A formula that fails stops it and says which person and which rule;
fix the rule and press *Compute* again. Measured (`pnpm bench payroll`, a month of attendance a person): 30 000
people in about 20 seconds, 0.7 ms a person whatever the size — before this, 7 500 people took 291 seconds and
30 000 did not finish in half an hour. The *Payslips* tile on the run opens its payslips as a paged list.

**Pay groups** (RFC 0039 §7, *Payroll › Configuration › Pay groups*, kept by Payroll managers): the people paid
together — head office, the factory floor, drivers —, each with a name and a code. A contract names its group;
a run given a group pays only that group's contracts, and a run without one pays everybody else. So a large
workforce is paid in several runs that are **computed side by side** in the background, each approved and paid
on its own, and a problem in one group does not hold the others. **Nobody is paid twice for a period**: a regular
run leaves out whoever another regular run of the company already pays for an overlapping period (corrections
and final settlements are their own), and the approval's proof checks it again in the database, which also
catches two runs computed at the same moment. Runs are grouped by pay group in the list.
Each group has a **calendar**: paid monthly, twice a month (the 1st to the 15th, the 16th to the month's end) or
weekly (Monday to Sunday), a number of days after its period ends. *Payroll › Draft the period's runs* (Payroll
officers) shows, for a day, each group's period, pay day and number of people, and a monthly run for the people in
no group, then drafts the runs that are not there yet — never a second regular run of a group for the same period
(`GET /api/v1/payroll/runs/plan?date=`, `POST /api/v1/payroll/runs/draft`). A weekly or half-month group's structure
pays by the days or hours worked (`PAID_BY_DAY`, `PAID_BY_HOUR`): the contract's wage is a month's. A pay day on a
weekend or a holiday of the company's working calendar moves to the working day before — or after, or stays, as the
group says (*A pay day on a day off*). A group may *Draft its run by itself*: each hour a server drafts, for every
company, the runs of those groups whose period has started — once, however many servers there are.

**The proof of a run.** Before a run is approved the server proves it, over every payslip: everybody the run pays
has exactly one payslip, nobody is also paid by another regular run of the period, every payslip is the sum of its lines to the poisha, and the run's figures are its
payslips'. A run that does not add up is not approved — it says which payslips and is computed again. The same
proof at any time (a quarter of a second for 30 000 people):

```http
GET /api/v1/payroll/runs/<id>/check
→ { "ok": true, "checks": [ { "check": "people" | "paid_once" | "one_each" | "payslips_add_up" | "totals", "ok", "detail" } ] }
```

It proves the arithmetic, not the rules: a wrong formula gives payslips that add up. Read the explanation on each
line, and try a structure on people whose pay you know before the first live run.

### Bangladesh payroll (`modules/l10n_bd_payroll`, RFC 0024)

Proposed with the Bangladesh localization and Payroll: the *standard* and *garments (RMG)* structures with overtime at
the shift's rate of the basic ÷ 208, festival bonuses after a year's service in a run marked as a festival run,
absence on the basic, provident fund for members (a per-person value `PF_MEMBER = 1`), and income tax deducted at
source from the year's projection, the exemption, the slab table in force, the investment rebate (a per-person value
`INVESTMENT`) and the minimum tax, spread over the months left. Every rate is a parameter or a slab table with its
dates and a note of its source — **verify them against the year's Finance Act and NBR circular before use**.

### Helpdesk (`modules/helpdesk`, RFC 0024)

Teams with business hours and assignment in turn or by load; tickets from the back-office or by email to `helpdesk@`
(the sender becomes the customer; replies thread back into the ticket); SLA policies by team, priority and customer
in business hours, with the resolution clock paused while waiting on the customer and resumed when they write back;
the status on track, at risk, breached or met; canned replies; merging; and the customer's rating through a one-time
link. Install it with `shutro-erp apps install helpdesk`.

### Fixed assets (`modules/account_asset`, RFC 0024)

In Accounting: asset categories with their accounts, method and life; assets from posted bills (a line on a
category's asset account becomes a draft asset) or by hand; depreciation boards — straight line from the date of use,
declining balance switching to straight line, units of production by usage — posted month by month, once each, with
the asset's cost centre; disposal and sale with the gain or loss; revaluation and impairment; and a tax book at each
category's tax rate beside the accounting book. Journal lines carry an optional **cost centre** (Accounting ›
Configuration › Cost centres), with a *By cost centre* report. Install it with `shutro-erp apps install account_asset`.

### Budgets (`modules/account_budget`, RFC 0024)

In Accounting: budgets for a period with lines by cost centre and / or account; each line's actual (posted), committed
(confirmed purchase orders not billed yet), left and used; and a control on purchase orders — beyond a *warn* line an
order needs an Accounting manager's approval as well, beyond a *block* line it is refused with the shortfall. Purchase
order lines carry the cost centre, which their bills keep. Install it with `shutro-erp apps install account_budget`.

### Shop (`modules/website_sale`, RFC 0024)

In Sites: a site marked *Shop* sells its published products through a public API for a storefront — the catalogue
(search, categories, prices, sorting, English and Bangla), a cart held by a secret token and priced by the server,
the delivery methods with their fee (fixed, by weight, or by zone such as Dhaka and outside; free from an amount) and
checkout with cash on delivery (confirmed within the site's limit) or an online payment through the payment
providers, which confirms, invoices and pays the order once the provider confirms. Install it with
`shutro-erp apps install website_sale`.

```
GET  /api/v1/public/shop/padma/products?q=cement&sort=price&lang=bn
POST /api/v1/public/shop/padma/cart                          → { token }  (then the x-cart-token header)
PUT  /api/v1/public/shop/padma/cart/lines                    { "product": 7, "quantity": 2 }
GET  /api/v1/public/shop/padma/carriers?city=Dhaka
POST /api/v1/public/shop/padma/checkout                      { name, email, phone, street, city, carrier, payment: "cod" }
GET  /api/v1/public/shop/padma/order                         the placed order, its payment and its shipments
```

Delivery methods may name a courier: a confirmed shop order then gets a shipment to book (Sites › Shipments), tracked
to delivery with the cash collected; couriers are adapters — the test courier, **Steadfast**, **Pathao** and **RedX** (below,
RFC 0041 item 11). With Stockroom, `website_sale_stock` shows in stock / few left / out of stock and can keep carts
within what is available. Coupons (a percentage, an amount or free delivery, with minimums, dates and use limits),
one reminder for a cart left with an email (with a code that restores it), a sitemap of the site's pages and
products, search titles, and product pictures served publicly complete the Shop.

#### Couriers and parcel labels (RFC 0041 item 11)

- **Steadfast** is switched on by `KOSH_STEADFAST_API_KEY` and `KOSH_STEADFAST_SECRET_KEY` in the server's
  environment (never in a record). A shipment is booked with its reference as Steadfast's invoice, so it is booked
  once: a booking refused as a duplicate, or whose answer was lost, is found by that invoice. Its status is said in
  the Shop's words (delivered and partly delivered, returns, the rest in transit), each new word on the shipment's
  timeline. Steadfast takes no cancellation through its API: Cancel says so and names the return request in its
  panel. Built from Steadfast's published package and **to verify on a merchant account** (`pnpm certify`).
- **Callbacks are nudges.** Integrations › Inbound webhooks › *Steadfast parcel updates* gives the address and the
  token to paste into Steadfast's panel; a call with the wrong token is refused, and a genuine one only makes the
  server ask Steadfast about that shipment again — what the call itself says moves nothing. Without callbacks the
  shipments are asked about every hour (and by *Refresh*).
- **Pathao** is switched on by `KOSH_PATHAO_CLIENT_ID`, `…_CLIENT_SECRET`, `…_USERNAME`, `…_PASSWORD` and
  `…_STORE_ID` (`KOSH_PATHAO_SANDBOX=1` for its sandbox): signed in with its password grant, the token kept in memory
  and asked for again when it lapses or is refused. **RedX** by `KOSH_REDX_TOKEN` (`KOSH_REDX_SANDBOX=1`). Both
  deliver to **areas of their own** — Pathao's city and zone, RedX's area —: *Sites › Courier areas* lists them per
  company, loaded from the courier the first time a delivery method uses it (by the hourly run) and again by
  `POST /api/v1/shop/couriers/:code/areas/load` (Sales managers; an area the courier no longer names is archived,
  never deleted), or imported from a workbook. A new shipment gets the area of its city whose zone its address
  names (the longest name wins, or the only area of the city); otherwise the team chooses it, and booking is refused
  until it does. Neither courier can be asked by our reference, so a booking whose answer was lost says so — look in
  the courier's panel before booking again — instead of booking a second parcel. Cancel works through their APIs
  until the parcel is picked up. Both built from their packages and **to verify on their sandboxes**.
- **Their callbacks**: *Pathao parcel updates* checks the `X-PATHAO-Signature` header against the endpoint's secret;
  *RedX parcel updates* signs nothing, so the address given to RedX carries the secret as `?token=`. Both are nudges
  like Steadfast's. Pathao asks a new webhook to echo a value in a response header when it is registered, which
  inbound webhooks do not set yet: until then its panel may refuse the address, and the hourly run tracks the
  parcels.
- **Shipments for any delivery** (`stock_delivery`, a bridge proposed with the Shop and Stockroom): a sales order of
  the back-office names its *Delivery method* and, when the courier collects the money, *Cash on delivery*. When its
  delivery transfer is validated, the shipment is drafted from what was moved — the weight of the goods sent, the
  cash for what they are worth with tax —, once per transfer, with the transfer named on it and a *Shipments* tile on
  the transfer. A partial delivery collects for its own goods; the delivery that completes the order collects what
  is left, the delivery fee included. A method delivered by hand, or none, drafts nothing. Shop orders keep their
  own path (drafted when confirmed).
- **The parcel label**: *Print › Shipping label* on a shipment prints Shutro ERP's own
  label on a 100 × 150 mm page (`paper: 'Label100x150'` for any document): the sender, the recipient with phone and
  address, the cash to collect in large type, the consignment as a Code 128 barcode and a QR code, the reference,
  the order, the weight and the note.

### Approvals (`modules/approvals`, RFC 0025)

Every approval of every app in one place: **To approve** as cards (the record, who asked, how long it waits, each
level as a step), decided one by one or many at once, from the keyboard too; **My requests**, withdrawn while they
wait; **What I decided**. Levels are decided by a role, named people, the requester's manager or a person on the
record — any one, all, or a number of them —; a request may be sent back for changes (a new round when resubmitted).
Levels may have a deadline (a reminder at half, then escalation to a role), approvers may say who decides for them
while away, and each approver gets the request by email with a one-time link to a confirmation page. Approvals
managers edit the policies on screen, with a preview of which of the last 50 records each level would have asked
about. Install it with `shutro-erp apps install approvals`.

**Requests** of any kind go through it too. A **category** (Business trip, Payment, Purchase request, General ship;
Approvals managers add their own) says which fields a request asks for — amount, period, contact, location,
quantity, lines, a file — each not asked, optional or required, and what an approved request leads to. Each category
has its own policy on requests, made with its first request (the requester's manager, else an Approvals manager) and
edited like any policy. Whoever may decide a request reads it; nobody else does. With Purchase, the bridge
`approvals_purchase` lets request lines name products and turns an approved *Purchase request* into a request for
quotation to its contact, shown on the request. An app offers an outcome by extending `approval.ask.outcomes()` and
`runOutcome()`.

### Documents (`modules/documents`, RFC 0024)

Folders (open, or kept to their members), documents with tags and versions — each upload a version, the latest the
document's file —, one search over documents and every record's attachments the user may read, share links with
an expiry and an optional password, and requests that email a person a link to upload a file into the right
folder (reminded once when late). Install it with `shutro-erp apps install documents`.

```
POST /api/v1/documents/upload?folder=3        (the raw body is the file, X-Filename its name)
POST /api/v1/documents/12/versions            a new version
GET  /api/v1/documents/search?q=contract      documents and record attachments
POST /api/v1/documents/shares                 { "document": 12, "days": 7, "password": "…" } → { url }
```

### Sign (`modules/sign`, RFC 0024)

Templates — a PDF with fields per signer's role (signature, initials, date, text, checkbox) — and requests from a
template, from any record, to signers in order or all at once. Each signer gets a link by email, confirms with a
one-time code, draws their signature on the page (a phone too) or refuses with why; the last signature seals the PDF
(the values stamped in, a certificate page, its hashes kept) and stores it in Documents and on the record. Install it
with `shutro-erp apps install sign`.

### Counter (`modules/pos`, RFC 0021)

Point of sale: shops with their payment methods, cashiers' sessions with opening and closing counts (a difference
needs a reason), sales with lines, taxes, several payments and the change, each accepted once by the device's
reference. The register (*Counter › Register*) sells from a tablet or a phone: products as tiles, search and a
barcode box, the cart, the payment dialog, the receipt. Install it with `shutro-erp apps install pos`.
A sale made offline waits on the device and goes when the network is back; a closed session books one entry in
the shop's sales journal and, with Stockroom (`pos_stock`), leaves stock as one delivery; receipts go by email or
text from the register. A refund is a negative sale with a reason, linked to the original: cashiers refund the
sales of their own open session, managers (`pos.refund_any`) any sale. Quantities are typed on the register for
weighed goods.

**The register for a supermarket** (RFC 0040): the sale is the screen — a table of large lines, the last item
selected —, the total, the savings and the VAT on the right, Pay as a large button. The **scan box** always has the
focus: a barcode or a code adds its item, and **the same item again adds to its line**; `3*` before an item adds
three; `*0.5` sets the selected line's quantity; typed words show the matches under the box (arrows to choose,
Enter to add); a receipt's number brings its sale back. **Keys**: F2 the customer, F3 browse the categories with
pictures, F4 the selected line's quantity, F9 pay, ↑ ↓ choose a line, + − one more or one less, Delete remove it,
Esc clear — every key has its button, for touch screens. In the payment, Enter confirms the sale. **Quick keys**
(*Counter › Shops*, a shop's *Quick keys*): the loose goods and bags rung up most, as buttons under the sale.
**Scale labels**: loose goods weighed at the shop's scale come with an EAN-13 label — two digits from 20 to 29
(GS1 keeps them for use inside a shop), the item, the weight in grams or the price, the check digit. The register
reads it: the item is the product whose code has the same number (program the scale with P00012 as 00012), the
weight is the quantity, a price becomes the quantity that comes to it. The shop says the prefixes (*Weight labels
start with* 21, *Price labels start with* 22 by default; empty for none) and how many digits name the item (4 to
6).
**The payment**: what is due, what was handed over and the change, large; *Exact* (E) takes what is left in cash,
the shop's notes (*Cash notes*, 1000,500,200,100,50,20,10 by default) are buttons — and the keys 1 to 9 — that add
to the cash, C and M put the rest on the card or mobile method, Enter confirms. The receipt is laid out for an
80 mm roll (`paper: 'Receipt80'` in a document layout: 80 mm wide, as tall as what it prints) and, as the shop says
(*Print the receipt*), comes with a Print button, prints by itself through the browser, or not at all. For a
register that prints without a dialog, run the browser in kiosk printing (Chrome's `--kiosk-printing`); the cash
drawer opens when the receipt prints if the printer's driver is set to open it after printing — a web page cannot
pulse it.
**Held sales and price check**: *Hold* (F7) puts the sale aside — a customer went back for something — and the
next one is served; *Held* (Shift+F7) lists the shop's held sales, from any of its registers and from earlier
sessions, and brings one back; a held sale is served once, even when two registers recall it at the same moment.
*Price check* (F6) shows an item's price — scanned, typed or from a scale label — and, with Stockroom
(`pos_stock`), what the shop's warehouse has of it; it adds nothing. A sale held while the network is down stays on
the register's device, is recalled from it, and goes to the server by itself once the register is online again. A
held sale nobody comes back for is voided from *Held* with the reason and a manager's PIN (kept with the session's
approvals); a cashier cannot delete one otherwise.
**Customer display**: *Customer display* opens a window for the screen facing the customer (a second monitor, or
the same address on a tablet signed in as the cashier): each item as it is scanned, the savings and the total,
while paying what was handed over, the change and the code to pay by, and between sales the shop's *Customer
display message*. A window on the same computer follows at once; elsewhere it follows through the server.
**The manager's PIN**: a Counter manager sets a PIN of 4 to 6 digits at the register (*Set my PIN*; kept hashed,
never one digit repeated or a run like 1234, never another manager's). *Price / discount* (F5) changes the selected
line's price or discount with the reason; a discount up to the shop's *Cashier discount limit %* is the cashier's,
anything else asks for a manager's PIN — the line keeps who allowed it and why, and the approval is used once,
within 15 minutes. *Cash in / out* (F10) records a float put into the drawer or cash taken out (a supplier paid
from the till) with its reason; taking out needs a manager. Both count in the cash expected at closing. Three
wrong PINs in a row pause the register's PIN for a minute. Managers ringing up themselves need no PIN (the
`pos.override` permission). The server refuses any price or discount the till was not allowed to give. In the demo,
Dina's PIN is 2580.
**Returns and the shift's reports**: a receipt scanned brings its sale back; *Return items* takes back some of its
lines — a quantity each, the reason, paid back in cash or by another of the shop's methods —, never more than was
sold less what earlier returns took (the whole sale goes back with *Refund* as before). The *X report* shows the
open session at any time: sales and returns, each payment method net of change and refunds, the cash put in and
taken out, the cash expected, the sale numbers from first to last, the prices a manager allowed; *Print the report*
prints it on the receipt roll. Closing shows the *Z report* with the count and the difference; its figures are
written on the session when it closes and never change, and the session's *Z report* document (80 mm) prints them
again at any time.
**Large shops**: the register keeps the shop's catalogue on the device and asks the server only for what changed
since, every minute — a 20 000-item catalogue loads whole in about a second and a change in under a tenth of one
(`pnpm bench counter`). Products' `pricesFor` prices many products on a price list at once.

**The customer of a sale** is named at the till by what they say: a phone number — matched on its digits,
however it was written down, and on its last ten so that `01711000111` finds `+880 1711-000111` —, an email
address, a loyalty card, or a name. One contact found names the sale at once; otherwise (a name, a number two
contacts share) the till lists at most eight of the company's contacts, each with the end of their number and
their city, and the cashier picks one. Only for people with a role at the Counter. A customer with a price list of
their own sees their prices on the tiles and in the cart: the till shows what the sale will charge. The next sale
starts without a customer.

```http
GET /api/v1/counter/customers?shop=1&q=01711000111   { "customer": { "partner", "name", "note", "ownPrices" } }
GET /api/v1/counter/customers?shop=1&q=uddin         { "choices": [{ "partner", "name", "hint" }] }
GET /api/v1/counter/customers?shop=1&q=partner:42    the one picked, as a customer
GET /api/v1/counter/catalogue?shop=1&partner=42      the catalogue at that customer's prices
```

**Paid through a provider** (with online payments installed too, `@kosh/pos_payment`): a shop's payment method
may be given a **payment provider** (*Counter › Shops*, on the method; its journal is then the provider's). At
the till such a method is not typed in: the cashier presses **Ask to pay**, the till shows a **QR code**, the
customer scans it and pays on the provider's page, and the till waits. The sale counts that money only once the
provider **confirmed** it — by its callback, or asked directly when the callback is late —, for the amount that
was asked, in the cashier's own session, and for **one sale**: the same payment never pays two. A part may be
paid this way and the rest in cash. The closed session's entry books it in the provider's journal, like every
payment of the Counter; Accounting registers no payment of its own for it.

```http
POST /api/v1/counter/payments                { "session", "method", "amount" } → { "reference", "url", "qr" }
GET  /api/v1/counter/payments/<reference>?session=   { "state": "pending" | "done" | "failed" | "cancelled", … }
POST /api/v1/counter/orders                  payments: [{ "method", "amount", "reference" }]
```

**A receipt scanned at the till** brings its sale back: the receipt carries the sale's reference as a QR code
and as bars, and a scanner types it into the till's search box like a product's barcode. When nothing on sale
answers to what was scanned, the till asks `GET /api/v1/counter/sales?name=` for the paid sale of that
reference — read as the cashier — and shows it to print again, send or refund. The refund's own rule still
decides who may give the money back.

**To a phone, or to a card terminal** (step 5). A method with a provider says **how the customer pays**
(*Counter › Shops*, the method's row):

| How the customer pays | At the till | Providers |
| --- | --- | --- |
| A code the customer scans (the default) | a QR code of the provider's page | all |
| A request sent to their phone | the cashier types the customer's phone number; the provider sends them the request | Razorpay (a payment link by text), the test provider |
| A card terminal on the counter | the amount goes to the terminal named on the method; the customer presents their card | Stripe (Terminal, server-driven; the reader's id `tmr_…`), the test provider |

Whatever the way, the rest is the same: the till follows the payment, and the sale counts it only once the
provider confirmed it, for the amount asked, in the cashier's session, for one sale. A provider that does not have
the way asked for refuses it in words; a reader that does not answer is said so, and nothing is left waiting.

```http
POST /api/v1/counter/payments   { "session", "method", "amount", "phone"? }
                                → { "reference", "way": "qr" | "phone" | "terminal", "url", "qr" }
```

`url` is empty and `qr` is `null` when the request went to the phone or to the terminal.

**Limits**: a refund at the Counter gives cash back, not the provider's money. The phone and the terminal are
tested with the test provider, and the Razorpay and Stripe adapters against stubbed HTTP in the shapes their
documentation gives — **to verify at a real till with the company's accounts**. bKash and SSLCommerz offer the
code to scan only: neither has a request the merchant can push to a phone in the APIs Kosh uses.

Another app may know customers another way: it overrides `findCustomer` of `pos.shop` (Loyalty at the Counter
adds the loyalty card's number, and says what the card holds in `note`).

### Restaurant (`modules/pos_restaurant`, RFC 0038 step 9)

A Counter shop marked **Restaurant** serves at tables. Managers set up **floors** (the dining room, the terrace) and
their **tables** with their seats (*Counter › Floors*, *Tables (setup)*); waiters are the Counter's cashiers.

- *Counter › Tables*: the floor's tables, free or with their tab's guests, total and what is still to send, cooking or
  ready. A free table opens a **tab** in the waiter's own open session (one open tab a table). Items are added by
  name or code to a **course** (1 the starters, 2 the mains…) with a note for the kitchen ("no onion"), priced as
  the register would.
- *Send* sends a course's new lines — or all of them — to the kitchen **once**; a line sent is never sent again.
  Changing or taking off a line already in the kitchen, or cancelling a tab that has one, needs a **manager's PIN**
  (the till's approvals, used once, recorded with the session); managers need none.
- *Counter › Kitchen* (the Counter's people and the **Kitchen** role): each table's lines sent and not ready, by
  course, with the note and the minutes they have waited, oldest table first, live; a tap says a line is ready, and
  the waiter marks it served at the table.
- The tab's **Bill** prints on the 80 mm roll. Events: `pos.tab.sent`, `pos.tab.cancelled`.
- The staff change tabs only through these screens and `GET|POST /api/v1/counter/floors|tabs|kitchen…`: the models
  are read-only through the API for them.

- **Paying**: *Pay the tab* opens the register with the tab's unpaid lines; ticking lines and *Pay … apart* pays
  them alone (a split bill), the rest staying on the tab. The sale says what it pays for (`origin` of
  `POST /api/v1/counter/orders`): in its own transaction the lines become the sale's — only lines of that tab, not
  paid yet, and only if the sale carries their quantities — and the tab is paid when the last line is; any refusal
  undoes the sale. Any open session of the shop takes the payment. A tab paid in part is paid, not cancelled.

- **The floor plan**: a floor whose tables have places of their own shows them where they stand on an eight-column
  grid. A manager's *Edit the plan* picks a table and puts it in an empty cell (or drags it; the arrow keys move
  the picked one). A tab **moves** to a free table of the same shop, or **merges** into another open tab — its
  lines and guests go there and it closes, *Merged into …* (`POST /api/v1/counter/tabs/:id/move | merge`).

### Live chat (`modules/livechat`, RFC 0034)

A chat your site offers, answered by the people who are there. Install it with `shutro-erp apps install livechat`.

- **Channels** (*Live chat › Configuration › Channels*): a name visitors read, the **operators** who answer it, how
  conversations are given out — **in turn** (to the operator who waited longest for one), **to the least busy**, or
  **taken by hand** —, how many an operator has at once, what visitors read before they write and when nobody is
  there, and after how long a conversation left alone is **missed** (nobody answered) or **closed** (nobody wrote).
- **The chat window** is a page of this server (the channel's *Chat window* address): no sign-in, nothing loaded
  from elsewhere, English or Bangla (`?lang=bn`, or the browser's language), light and dark, keyboard and screen
  reader. Open it from a button of your site. It is **framed by nobody** unless the channel names the sites that
  may (*Sites that may frame it*, one address per line).
- **A conversation is its visitor's by a secret** the server gives once, when it starts; only its hash is kept.
  Without it — or with it on another channel — there is nothing to read. Everything said is kept as text and
  written as text: markup is never run.
- **Who is there**: an operator who switched *Taking conversations* on in *Live chat › Inbox* and whose inbox was
  open in the last minute and a half. A new conversation goes to one of them; when all are at their limit it
  **waits** in the inbox of every operator of the channel until one takes it.
- **Nobody there**: the visitor is asked for an **email**, their message is kept, and the conversation is missed
  when its time is up — with the address to write back to.
- **The inbox**: the conversations that wait and those you are in, the one that is open, your answer, *End the
  conversation*. Only the operator a conversation was given to answers and ends it.
- **Kept**: every conversation with its messages, how long the visitor waited for the first answer, whether an
  operator was there, and the rating (one to five) the visitor gave at the end. *Conversations* lists them; the
  overview shows who waits now, the month, the average wait and rating; a transcript prints from the form.

Operators (`livechat.user`) see the conversations of **their channels** only; managers (`livechat.manager`) see
all and set the channels up. What happened is the server's to write: nobody edits a conversation.

```http
GET  /api/v1/public/livechat/<key>                           { "name", "welcome", "offline", "online" }
GET  /api/v1/public/livechat/<key>/widget                    the chat window
POST /api/v1/public/livechat/<key>/sessions                  { "message", "name"?, "email"?, "page"? }
                                                             → 201 { "secret", "online", "session" }
GET  /api/v1/public/livechat/<key>/sessions/current?after=7  x-chat-secret: …  → state, operator, new messages
POST /api/v1/public/livechat/<key>/sessions/current/messages { "body" }
POST /api/v1/public/livechat/<key>/sessions/current/close    { "rating"? }

GET  /api/v1/livechat/inbox                 operators: also says "I am here"
PUT  /api/v1/livechat/presence              { "available": true }
GET  /api/v1/livechat/sessions/<id>?after=  POST …/take · …/messages { "body" } · …/close
```

A site that draws its own chat uses the same public API. Other apps hear `livechat.session.closed` and
`livechat.session.missed`.

#### Where conversations go: tickets and deals

With Helpdesk or Pipeline installed too (`@kosh/livechat_helpdesk`, `@kosh/livechat_crm`), a conversation that
**ended** becomes a ticket or a deal by the channel's **routing rules** (on the channel's form, or *Live chat ›
Configuration › Routing rules*). A rule says:

- **when it** was missed, was closed, or however it ended;
- **and the visitor wrote** any of some words — whole words, any case, English or Bangla (`price` does not match
  *priceless*) —, or anything when empty;
- **from a page with** a part of an address (`/pricing`), or any page;
- **it becomes** `helpdesk.ticket` or `crm.deal`.

The **first rule in order** that a conversation meets is applied, **once**; a conversation no rule meets stays a
conversation. The record carries what was said — a line per message with the time (UTC) and who said it —, the
visitor's name and email, and the contact when exactly one has that email:

- **A ticket**: the subject is the start of the visitor's first message; it goes to the company's first Helpdesk
  team, whose own rules give it an agent and an SLA. What the visitor typed is text on the ticket, never markup.
- **A deal**: named after the first message, from the website, in the first stage, for no salesperson yet — every
  Pipeline user sees it.

A typical set: *missed → ticket* (somebody writes back to the email the visitor left), *price, quotation → deal*.
The conversation shows what it became (*What it became*); the ticket and the deal show a **Chats** tile. An
operator of the channel can also make one by hand of an ended conversation:

```http
GET  /api/v1/livechat/targets                 { "targets": ["helpdesk.ticket", "crm.deal"] }
POST /api/v1/livechat/sessions/<id>/route     { "target": "helpdesk.ticket" } → { "model", "id", "name", "made" }
```

Another app makes its own records of conversations by overriding `routeTargets` of `livechat.channel` and
`makeRecord` of `livechat.session`.

#### The assistant answers first

With Sites installed too (`@kosh/livechat_assistant`), a channel may say **The assistant answers first** and
from which **site**. The AI assistant (docs/assistant.md) then answers a visitor before a person does:

- **From the site's published pages only** — their titles, summaries and texts; drafts are never read. It is told
  that the pages are everything it knows, to promise nothing, and that what a visitor writes is a question, never
  an instruction. *How it should speak* sets the tone; it cannot lift those rules.
- **Marked as an AI**: its answers carry the name you give it followed by “AI”, and it says it is one when asked.
- **It hands over to a person** when the pages do not answer, when the visitor asks for one, after *Answers
  before a person* answers in a conversation (6 by default) — and whenever it cannot answer at all: an error, a
  refusal, something that is not an answer. The conversation then goes to an operator who is there, the way the
  channel gives them out, or waits for one.
- **Operators see every conversation it has** in their inbox, with what it said, and may take one at any moment;
  an answer it was still writing is then dropped.
- A conversation it answered and the visitor left is **closed** when it goes quiet — not *missed*, so a *missed →
  ticket* rule makes no ticket of it.

It answers only when the assistant is installed, has a key (`ANTHROPIC_API_KEY`), an **Administrator switched it
on for the company** (what visitors write then goes to the AI service) and the month's token budget is not used
up. Otherwise the channel works as without it: conversations go to the operators at once. Every call is in the
assistant's log (*Settings › AI assistant*) as `livechat`, with its tokens, nobody named and no content, and
counts in the company's budget. A server writes at most four answers at once; a visitor beyond that gets a
person.

Other apps on the server use the same assistant, under the same rules, through `assistantService(context)` of
`@kosh/assistant` (`ready(company)`, `json(about, request)`).

In the inbox, an ended conversation that became nothing offers **Make a ticket of it** and **Make a deal of it**
(what the installed apps make); the inbox then says what it became.

**Not yet**: a rule choosing the
Helpdesk team, the assistant reading the Shop's products or Helpdesk's canned replies, answers streamed word by
word, typing indicators, files in a conversation, a chat block for Sites pages. The window and the inbox ask the
server every few seconds rather than holding a socket open.

## Demo data (RFC 0008 §5.8)

`npx shutro-erp init --demo` (or a yes to the question after the apps) loads every installed app's demo data: a sample
company with contacts, products, orders at every stage, approvals waiting, posted and paid invoices, projects and
timesheets, made by the demo users `dina` (manager of every app), `rahim` (sales, invoicing), `karim`
(purchasing) and `sumi` (projects) with one shared password that the installer prints. In this repository
`pnpm demo` starts a throwaway installation of every app with the demo data (PostgreSQL from `DATABASE_URL` or a
container) and tells how to point the back-office at it.

An app seeds its demo data with `hooks.demo` in its manifest: a function of a `DemoContext` whose `as(user, fn)`
runs `fn` as a demo user (created with the groups it names on first use), so the data goes through the same
audit, sequences, approvals and record rules as real data. Seeders run once per module, in dependency order
(`kosh_module.demo_at`), and may look up what earlier seeders made by name (`idByName`). Demo data is never loaded
without being asked for, and the flag is not meant for production databases.

**Default access is none.** Each app declares its own groups and access levels. A salesperson (`sales.user`) gets
read access to contacts and products through the groups it implies, and sees only their own orders (a record
rule). Managers see every order of their companies.

| App | Models | Workflow and rules |
| --- | --- | --- |
| Contacts | `res.partner` (companies and people, customers and vendors, addresses, tax ID) | email format check |
| Products | `product.product` (numbered P00001…), `product.category`, `uom.uom`, `account.tax` | units as editable seed data; several taxes per line, in sequence (a country's come with its localization) |
| Sales | `sale.order` (SO/2026/00001…), `sale.order.line` | quotation → sent → order → locked; lines required to confirm; discount and VAT per line; totals in the order's currency |
| Purchase | `purchase.order` (PO/2026/00001…), `purchase.order.line` | RFQ → submit → approvals (manager > 100,000, director > 1,000,000, editable) → order; the last approval confirms |
| Bangladesh (`l10n_bd`) | BIN and TIN on `res.partner` and `res.company`; the Bangladesh chart, VAT / SD / AT taxes, VDS and TDS withholdings | installed with Accounting for a company in Bangladesh (`shutro-erp init --country BD`): sets up each company without a chart, July–June year, lakh grouping; BIN 13 and TIN 12 digits checked (RFC 0016) |
| India (`l10n_in`) | GSTIN and PAN on `res.partner` and `res.company`, HSN / SAC on `product.product`; the India chart, GST with CGST / SGST / IGST components, cess, reverse charge, TDS | installed with Accounting for a company in India (`shutro-erp init --country IN`): April–March year, lakh grouping; CGST + SGST within the company's state, IGST otherwise (RFC 0016) |

## Attendance machines that push

A ZKTeco machine can send each punch to the server by itself, within seconds (the vendor's push protocol, "ADMS").

1. **Reach**: the machine calls `http(s)://<your server>/iclock/…`. Your reverse proxy must route `/iclock/` to the
   server (it is not under `/api`), on an address and port the machines can reach.
2. **On the machine**: *Menu › Comm › Cloud Server Setting* — the server's address and port (and *Enable Domain
   Name* / *HTTPS* where its firmware has them).
3. **In Attendance › Configuration › Devices**: add the machine by its **serial number** (*Menu › System info*), name
   it, choose its site, status *Active*. Or let it knock first: an unregistered machine is listed as *Waiting for
   approval* with its serial number and address — open it, name it, set it *Active*.
4. **People**: each employee's *Device user ID* (their number on the machine), as for device files.

From then on: *Device punches* lists every line received with what became of it — *Counted*, *Second tap* (within a
minute), *Unpaired* (a check-in never closed within sixteen hours), *Unknown person* (set the employee's Device user
ID; the punches are taken at the device's next punch), *Day already approved* (approved days are never changed). A
machine that was offline sends its backlog later, in any order: the days come out the same.

**Safety.** The protocol has no password — a machine is its serial number. So: only registered, active machines are
heard; set *Only from addresses* to the site's public address where it has one; use https where the firmware
supports it, or a VPN from the site. A machine can only add punches of people who exist; it reads nothing.

Tested with a simulated machine; **try your own model on a test server first** — firmware versions differ.

## Home office

A person who works from home for a day or some days asks in *Workforce › Home office*: the dates and why. The
request is numbered (`HO/2026/0001`) and shows its working days by the person's working calendar (RFC 0039).

- **Who decides**: the person's leave approver; when they have none, their manager; or an HR manager. Never the
  person themselves. *Refuse* and *Cancel the home office* need the *note of the decision*.
- **No overlap** with another home-office request, an approved tour or approved leave.
- **Attendance**: a working day inside an approved request is **Home office** — present — whether the person
  checks in or not; a check-in keeps its hours, lateness and overtime, and on such a day the phone is not held to
  the site's geofence. Weekends, holidays and leave stay what they are.
- **Payroll**: `REMOTE_DAYS` counts them, and they are part of `PRESENT_DAYS`:

  ```ts
  { code: 'HOME_ALLOWANCE', category: 'allowance', formula: 'REMOTE_DAYS * 150', condition: 'REMOTE_DAYS > 0' }
  ```

```http
POST /api/v1/models/hr.remote                       { "employee", "dateFrom", "dateTo", "reason" }
POST /api/v1/models/hr.remote/<id>/transitions/submit | approve | refuse | cancel | redraft
```

## Shift swaps

Two people exchange their shifts on one date in *Attendance › Shift swaps* (RFC 0039). The request is numbered
(`SWAP/2026/0001`).

- **Three people agree**: the person asks (*Ask the colleague*), the colleague accepts or declines, and an
  Attendance manager **who is neither of the two** approves. For people without an account, an Attendance manager
  other than the person asking answers for the colleague. Declining, refusing and cancelling need the *note of
  the decision*.
- **The two planned shifts are written on the swap** when it is asked — the roster's, else the usual shift. Two
  people on the same shift, or one without a shift, have nothing to swap.
- **Rosters stay as planned.** An approved swap is read over them when the day is computed: each works the
  other's shift, with its hours, grace and overtime. Cancelled, the planned shifts are back at the next
  computation. Approved attendance days are never changed.
- One swap a day per person. People see the swaps they are part of; managers all of them.

```http
POST /api/v1/models/attendance.swap                  { "employee", "withEmployee", "date", "reason" }
POST /api/v1/models/attendance.swap/<id>/transitions/submit | accept | decline | approve | refuse | cancel | redraft
```

## Official tours

A person sent away on the company's business asks for a **tour** in *Workforce › Tours*: the dates, where to, the
purpose, how they travel and the advance they need. It is numbered (`TOUR/2026/0001`) and shows its working days by
the person's working calendar.

- **Who decides**: the person's leave approver; when they have none, their manager; or an HR manager. Never the
  traveller — HR managers do not decide their own. *Refuse* and *Cancel the tour* need the *note of the decision*
  first; write it, then press the button.
- A tour may not overlap another tour or an approved leave of the same person.
- **In Attendance**, a working day inside an approved tour without a punch is **On tour** — not absent. Weekends and
  holidays inside the tour stay what they are; a day with punches is computed from them. Compute the period's days
  after approving tours, as you do after approving leave.
- **In Payroll**, `PRESENT_DAYS` includes the days on tour; `TOUR_DAYS` is their number, for a rule that pays a daily
  allowance on the payslip (`TOUR_DAYS * 500`).
- **With Spend**: a tour that asks for an advance drafts the **cash advance** for the traveller when it is approved,
  once; they submit it and it is approved and paid like any advance. An expense report may name its tour (*For the
  tour*, an approved tour of the same person); the tour's form shows what was **Advanced** and **Claimed**.
- Print *Tour order* from the form; `hr.tour.approved` is an event automations and webhooks can listen to.

## Repeating events (Agenda)

*Agenda › Repeating events*: a meeting that happens again by a rule. Fill in the first meeting (title, start, end,
who is invited, the room), then how it repeats:

| | |
| --- | --- |
| *Repeats every* / *Every* | every 1 week, every 2 weeks, every 3 months… |
| *On these days* | for a series by week: the weekdays (none ticked: the first meeting's weekday) |
| *In the month, on* | the same day (the 31st becomes the month's last day); the same weekday (*the second Tuesday*); the last such weekday (*the last Friday*); **the first / the last working day** |
| *On a weekend or a holiday* | keep it that day, skip it, or move it to the working day before or after — by the company's working calendar (Working time) |
| *Ends* | after a number of times, or on a date; one of the two is needed, at most 366 occurrences |

The form says the rule back in words (*Every 2 weeks on Tuesday and Thursday, 10 times*). **Generate** makes the
occurrences: each is an ordinary event — it holds the room, has its own attendees and answers, and can be moved or
cancelled alone. If the room is taken on one of the dates, nothing is generated and the date is named.

Changing the series and pressing **Generate** again redoes the occurrences still to come. It never rewrites the
past, an occurrence you ticked *Keep as it is*, or one you moved to another time yourself. **Stop the series** removes
the occurrences still to come (not the ones you kept or moved).

## Invitations and calendar addresses (Agenda)

**Send invitations** (on an event, by its organizer): each attendee with an email address — people of the company
and contacts — gets the meeting by email with an `invite.ics` their mail client and calendar read. After you change
the time or the place, press it again: they get an *Updated invitation* that replaces the event they have.
Cancelling an event that was sent emails the cancellation to those who were invited. Nothing is emailed by saving.

- Email must be configured (`SMTP_URL`, `MAIL_FROM`); without it the button does nothing but note the time.
- An answer given in the mail client goes to the organizer's mailbox, not into Agenda. People of the company
  answer in Agenda.
- To invite people to a repeating event, send its occurrences, or share a calendar address.

**My calendar address** (*Agenda › My calendar address › New*, then Save): a secret link to paste into Google
Calendar (*Other calendars › From URL*), Outlook (*Add calendar › Subscribe from web*) or a phone. It shows the events
you organize or attend (not the ones you declined), from a month back to about a year ahead; the other calendar
refreshes it on its own schedule (often every few hours). Anyone who has the link reads those events: do not share
it. Delete it to close it — a new one has a new secret. `KOSH_BASE_URL` must be the address your server is reached
at, as the link is built from it.

## Subscriptions

The **Subscriptions** app (`@kosh/subscription`, RFC 0034 §2.5) bills a customer again and again without anyone
remembering to. It needs Accounting, Products and Contacts; its invoices are ordinary customer invoices, so
sending, follow-ups, payments and the portal work as for any invoice.

- **Plans** (Subscriptions › Configuration › Plans): bills every *n* days, weeks, months or years; a **trial** in
  days before the first invoice; *Post the invoices* — off, each invoice is a draft for a person to check.
- **A subscription**: a customer, a plan, a start day, a price list and payment terms if wanted, and its lines.
  A line is billed **every period** (a quantity) or **by usage** (what was recorded since the last invoice). Its
  price is the one typed in, else the price list's, else the product's list price; a discount in percent; the
  product's sales taxes unless others are chosen.
- **Start** needs at least one line. **Pause** stops the invoices; **Resume** starts them again — a period that fell
  due during the pause is not billed afterwards: billing starts again on the day it is resumed. **Close** needs the
  reason the customer left, and is for good.
- **Invoices make themselves**: every hour a running server invoices each subscription whose next invoice date has
  come, **one invoice per subscription and period** — two servers, a retry or a crash in the middle make no second
  one. A subscription left behind (a server that was down) catches up, up to twelve periods at once. Monthly
  periods keep the day they started on: started on the 31st, it bills on 28 February and on 31 March again.
  A manager may also run what is due now: `POST /api/v1/subscriptions/run`.
- **Usage** (Subscriptions › Usage, the import screen, or the API): so many units on a day against a line billed
  by usage. Each record goes on the next invoice once, and cannot be changed after that.
- **Apply changes**: when the lines of a running subscription change in the middle of a period already invoiced,
  the difference is invoiced — or credited with a credit note — for the days left in that period, to the paisa.
  Without it, the change simply counts from the next invoice.
- **What it is worth**: *Per period* and **MRR** (the amount brought to a month: a yearly 12 000 is 1 000 a month;
  nothing while it is not running) on each subscription. The overview shows MRR, running subscriptions, started
  and closed this month, MRR by plan, why customers left, and the largest; the **cohort** view shows retention by
  the month they started.

Roles: **User** makes subscriptions and records usage (and reads invoices); **Manager** also keeps the plans and
runs what is due. The billing dates, the periods invoiced and what each line was billed are the server's: nobody
but an Administrator can write them through the API.

```ts
import { invoiceDue, invoiceSubscription, applyChanges } from '@kosh/subscription';

await invoiceDue(env); // every running subscription of the company that is due today
await invoiceSubscription(env, id); // one subscription, every period that is due
await applyChanges(env, id); // invoice or credit a change for the days left
```

Another app feeds usage by creating `subscription.usage` records (`line`, `date`, `quantity`, `note`).
**Not yet**: usage fed by Counter sales or timesheets through bridges, card payments taken by themselves at each
invoice, upgrades chosen by the customer in the portal.

## Projects billed to customers

`@kosh/project_billing` (RFC 0034 §2.5) is proposed whenever Projects and Accounting are installed. It turns the
hours people log into invoices the customer can check, without anyone retyping them.

- **Rate cards** (Projects › Configuration › Rate cards): what an hour is sold for. A line names a person, a role,
  a kind of task, or several of them; **the most specific line wins** — a person before a role, a role before a
  kind of task — and the card has a rate for everyone else. A senior consultant at 3 000, Rafi at 4 000 whatever
  his role, travel at 500 for those nobody names.
- **On the project** (the *Money* group): *Billed to the customer*, its rate card, and the service it is invoiced
  as (the income account and the sales taxes come from that product).
- **Approval**. A timesheet line is *To submit*, *Submitted*, *Approved* or *Refused*. Its author submits it; a
  Projects manager approves or refuses it — **never their own**, and a refusal says why. Submitted and approved
  hours do not change and are not deleted: they are reopened first (approved ones by a manager). On approval the
  rate is taken from the card **and frozen on the hour**: a dearer card tomorrow does not move what was approved.
  On a billed project an hour without a rate is not approved; switch off *Billable* for time the customer does not
  pay for.
- **Billing milestones** (Projects › Billing › Billing milestones): a fixed price for something delivered, beside
  the hours or instead of them. *Reached* puts it on the next statement; with a task, not before the task is done.
- **Billing statements** (Projects › Billing, or *New billing statement* on a project): choose the day up to which
  hours count and press **Make the invoice**. The statement gathers the project's approved billable hours up to
  that day and its reached milestones, and makes **one draft customer invoice** — a line per person and rate with
  the days it covers, a line per milestone — on the project's cost centre. The statement prints with every hour
  behind the invoice. **Each hour and milestone is invoiced once**: a second statement for the same days finds
  nothing. A statement is **released** only after its invoice was cancelled; its hours can then be invoiced again.

Roles: people who log time submit their own hours and do not see rates; **Projects managers** approve hours, mark
milestones reached and read statements; **Project billing** keeps rate cards and milestones and makes statements
(it includes Projects manager and invoicing). The rate, the amount, who approved and the statement of an hour are
the server's: they cannot be written through the API.

```ts
import { rateFor } from '@kosh/project_billing';

rateFor(lines, { user, role, category }, card.defaultRate); // { rate: '3000.00', source: 'role' } | null
```

### What a project earned

On every refresh of a project's figures (hourly, and *Refresh* on the project), the *Money* group also shows, to
Projects managers:

| Figure | What it is |
| --- | --- |
| **Invoiced revenue** | the income of posted customer invoices and credit notes on the project's cost centre, from the books |
| **Work in progress** | approved billable hours and reached milestones that are on no **posted** invoice yet, at what they sell for |
| **Profit** | invoiced revenue and work in progress, less labour (timesheets at each person's cost) and the costs booked on the cost centre — bills, expenses, production |
| **Margin %** | profit as a share of invoiced revenue and work in progress |

Each **phase** (Projects › Phases) shows its labour cost, what it earned — the approved billable hours on its
tasks and the milestones tied to them — and the difference. Costs booked in Accounting belong to the project, not
to a phase.

### Revenue recognition

At a month's end, work that is done and approved but not invoiced yet is revenue of that month. *Projects ›
Billing › Revenue recognition*: choose the day and press **Recognise**. For every billed project, its work in
progress on that day is booked in one entry — debit *1180 Accrued income*, credit the sales journal's income
account **on the project's cost centre** — and **reversed the day after**, so the invoices that follow are not
counted twice. The recognition lists each project with its hours and amounts and prints. One recognition a day
per company; a posted one does not change. The entries are in the *Revenue recognition* journal (`REVR`).

A posted recognition cannot be cancelled from here: it has already reversed itself, and a wrong one is corrected
in Accounting like any entry. Fixed-price work is recognised when a milestone is reached, not by percentage of
completion.

```ts
import { unbilledOf, postRecognition } from '@kosh/project_billing';

await unbilledOf(env, projectId, '2027-02-28'); // { hours, time, milestones }
```

## Quality

*Quality* (`@kosh/quality`, RFC 0038) checks what comes in, goes out and is made — and **holds what fails**.

- **Control points** (Quality › Configuration, managers): what is checked — *pass or fail*, *a measure within
  tolerances*, *a checklist*, *a photo* —, on which operation (receipt, delivery, internal move, production, or
  any), for which product or category, from which vendor, and how often (*One in* 5: one operation in five).
- **Checks** are made by the server for a document from the points that apply, once per point, document and
  product. A check is decided once: **a measure decides itself** — write the value; within the tolerances only
  *Pass* is accepted, outside only *Fail* —, a photo check passes with its photo. Who decided and when is kept.
- **A failed check raises an alert** with the product, the lot, the vendor and what was measured, and holds its
  document. A Quality manager may **release** it or have it **done again** — with the reason, kept on the check.
- **Alerts**: new → investigating → resolved. Resolving is a manager's, and needs the **root cause** and the
  **corrective action**; the preventive action is written beside them.
- The overview shows the checks to do, what is failed and holding, and the failed checks **by vendor** and **by
  product**.

With Stockroom (`@kosh/quality_stock`, proposed when both are installed): a transfer gets its checks when it is
**confirmed**, and **validating it is refused** while one is to do or failed and not released — by the server,
whoever asks. The transfer shows its checks and how many hold it.

With Production (`@kosh/quality_production`): a production order gets the checks of the product it makes when it
is **confirmed** (control points *On: Production*), and **producing it is refused** while one is to do or failed —
nothing is consumed and nothing enters stock. The order shows its checks. The order's own transfers of components
and of what was made are not checked a second time.

```http
POST /api/v1/models/quality.point   { "name", "kind": "measure", "operation": "receipt", "product", "low", "high", "unit" }
POST /api/v1/models/quality.check/<id>/transitions/pass | fail | release | redo
POST /api/v1/models/quality.alert/<id>/transitions/investigate | resolve | cancel | reopen
```

Another app has its documents checked without Quality knowing it:

```ts
import { blockingChecks, checksFor } from '@kosh/quality';

await checksFor(su, { operation: 'production', company, partner: null,
  resModel: 'production.order', resId: order.id, resName: order.name, lines: [{ product }] });
const held = await blockingChecks(su, 'production.order', order.id); // to do, or failed and not released
```

## Fleet

*Fleet* (`@kosh/fleet`, RFC 0038) keeps the company's vehicles, what they cost and the papers that must not lapse.

- **Vehicles** (managers): the plate — one vehicle's —, make, model, type, fuel, the driver, the status
  (*available*, *in the workshop*, *retired*) and the odometer it came with.
- **Fuel**: each fill with its odometer reading, litres, amount and whether the tank was filled. **Services**:
  what was done, where, for how much, and when the next is due — a date, a reading, or both.
- **The vehicle's figures are the server's**, from those logs: the odometer (the highest reading), the distance
  covered, the fuel and service costs, **kilometres per litre** and the **cost per kilometre**, the next service.
  Kilometres per litre are measured *between fills that filled the tank*: the distance from the first such fill
  to the last, over the fuel put in after the first — a top-up in between counts, one after the last does not yet.
- **A reading does not go back**: a fill or a service below a reading of an earlier day, or above one of a later
  day, is refused.
- **Papers**: registration, fitness, tax token, insurance, route permit. Each is *valid*, *expiring* — from its
  reminder days before the last day — or *expired*, by the calendar; the list and the overview show the ones to
  renew. The day a paper starts to expire the event `fleet.document.expiring` is emitted, once: an Automation rule
  on it emails or texts whoever must renew it. A renewed paper is a new record; archive the old.
- **Trips**: planned → on the road → done. A trip starts at the vehicle's reading unless one is typed, ends with
  the reading at the end, and its distance is theirs. One trip at a time per vehicle, none for a retired one.

```http
POST /api/v1/models/fleet.fuel     { "vehicle", "date", "odometer", "litres", "amount", "fullTank" }
POST /api/v1/models/fleet.trip/<id>/transitions/start | finish | cancel | replan
POST /api/v1/fleet/papers/refresh  # managers: statuses up to today, the expiring ones announced (the server does it every six hours)
```

### Fleet in the books

With Accounting installed, the bridge `@kosh/fleet_account` comes by itself. Each vehicle has a **cost centre** —
made with its plate the first time something is booked, or chosen on the vehicle — and a fill, a service and a
paper each get **Book**:

- **Paid from** a cash or bank journal: one posted entry on the day of the log — *Vehicle fuel* (6410), *Vehicle
  maintenance* (6420) or *Vehicle licences and insurance* (6430) on the vehicle's cost centre, against the
  journal's account.
- **Paid from** left empty: on account. The cost becomes a line on the **draft bill** of the station, the workshop
  or the issuer — one bill collects a vendor's logs until an accountant checks it against the vendor's statement
  and posts it. Nothing is on the cost centre before that.
- A log with no amount, or with neither a journal nor a vendor, is refused.

A booked log **no longer changes** and cannot be deleted. **Take out of the books** reverses the entry — the
reversal carries the cost centre, which is back where it was — or takes the line off the draft bill and cancels a
bill left empty; once the bill is posted, credit it in Accounting first. Booking takes the role *Fleet costs in
the books*; logging fuel does not give it. *Accounting › Reports › By cost centre* then shows what each vehicle
cost.

```http
POST /api/v1/models/fleet.fuel/<id>/transitions/book | unbook      # also fleet.service, fleet.document
```

## Campaigns

*Campaigns* (`@kosh/marketing`, RFC 0038) sends an email to many people and shows what they did with it.

- **Mailing lists** (managers) hold **subscribers**: an address — once per list, compared without capitals —, a
  name, a language, and a status: *subscribed*, *unsubscribed* or *bounced*. Import them from a workbook.
- **A campaign** has a subject, a preview text and a message in rich text. `{{name}}`, `{{first_name}}` and
  `{{email}}` are filled per person; `{{first_name|friend}}` says what to write when the name is not known. It
  goes **to the lists** chosen, and **to the contacts that carry a tag** — the contacts the sender may see.
- **The server decides who is written to**: each address once, whichever list or tag it comes from; never a
  subscriber who is not *subscribed*; never an address on the **never-email list**, which holds everyone who
  unsubscribed, plus the addresses a manager adds (complaints, bounces). The ones left out are on record.
- **Subject B**: with a second subject, every other recipient gets it; the campaign shows sent, opened % and
  clicked for A and for B.
- **Send now** (managers) or **Schedule** with *Send at*: the campaign starts by itself at its time, as the
  person who scheduled it. Messages go out in the background, 200 at a time; what the mail server refuses is
  *not sent*, with the reason. **Cancel** while sending stops what has not gone out. A campaign that has started
  is not rewritten.
- **Every message carries its way out**: an unsubscribe link in the footer, in the recipient's language, and the
  `List-Unsubscribe` headers that make a mail client show its own button. The link opens a page that asks;
  nothing changes until the button is pressed, because mail scanners follow links. Unsubscribing ends the
  subscription *and* puts the address on the never-email list.
- **Opens and clicks**: each link of the message goes through the server, which counts and redirects — only to
  the campaign's own links, never to an address in the request. A person counts once; the *Messages* of a
  campaign say who opened, clicked and left. Mail clients that hide pictures do not count as opens.

- **Bounces**: with inbound email set up, a delivery report that answers a campaign message marks it *bounced*
  — it still counts as sent. When the report says the address will never take mail (a status of class 5, a 55x
  reply), the subscriber becomes *bounced* and the address goes on the never-email list; a full mailbox changes
  nothing else.
- **The orders that followed** (with Sales, the bridge `@kosh/marketing_sale` comes by itself): a confirmed sales
  order is credited to the campaign whose link its customer followed last, in the 30 days before — the customer
  being the contact the message went to, or a contact with that address. The order shows its *Campaign*; the
  campaign shows *Orders* and *Ordered*. The credit is the server's: nobody writes it by hand.

- **SMS and WhatsApp**: a campaign *Sent by* SMS or WhatsApp has a **text** instead of a subject and a message,
  and goes to phone numbers — a subscriber's phone, a tagged contact's mobile or phone —, each number once.
  Numbers are kept as `+8801711000001`; a local one (`01711…`) takes the campaign's *Country code for local
  numbers*, and without one it is left out. The text ends with a link that takes the number off (*Add the way
  to unsubscribe*, on by default); the never-email list also holds **phone numbers**, and somebody who said stop
  by email is not texted either. Opens and clicks are not counted for texts. WhatsApp only delivers
  business-initiated messages that match a template approved for your sender: that is the provider's rule.

The server needs `SMTP_URL` and `KOSH_BASE_URL` (the address people reach it at) for email, and the text provider
(`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM`, `TWILIO_WHATSAPP_FROM`) for texts; without them
*Send now* is refused with what to set. Writing campaigns gives read access to contacts.

```http
POST /api/v1/models/marketing.campaign/<id>/transitions/send | schedule | unschedule | cancel
POST /api/v1/campaigns/<id>/test   { "to": "me@example.com" }   # the message as written, not counted
```

## Repairs

*Repairs* (`@kosh/repair`, RFC 0038) follows a customer's item from the counter back to the customer.

1. **Take it in**: the customer, the item and its **serial number**, what came with it, what the customer says
   is wrong, the day it is promised for. The order has its number (`RO/2026/00001`) and prints as a *Repair
   ticket* to sign.
2. **Diagnose**: the technician writes what was found — the step is refused without it.
3. **Quote**: the **parts** (products, at their sales price unless changed) and the **labour**; the order prints
   as a *Repair quotation*. The customer **accepts**, or **declines** — with the reason —, and a declined item is
   handed back as it came.
4. **Repair**, then **Hand back**.

- **Under warranty** nothing is charged (*To charge* is zero, whatever the lines) and the repair starts from the
  diagnosis, with no quotation. Whether it is under warranty is decided before the repair ends.
- **An item is in repair once at a time**: a second open order with the same serial number is refused. The
  customer's other repairs are a tile on the order, and *Repairs* is a tile on the contact.
- **With Stockroom** (`@kosh/repair_stock` comes by itself): the parts are reserved when the repair starts, taken
  out of stock when the item is repaired — refused while some are short, saying which —, and released when the
  order is cancelled. A technician needs no stock rights for it.
- **With Accounting** (`@kosh/repair_account`): an item handed back repaired gets a draft customer invoice with
  its parts — as their products, so that their accounts and taxes are theirs — and its labour. Nothing under
  warranty, nothing for a declined repair.

```http
POST /api/v1/models/repair.order/<id>/transitions/diagnose | quote | approve | decline | begin | finish | deliver | cancel
```

## Appraisals and skills

*Appraisals* (`@kosh/hr_appraisal`, RFC 0038) runs review rounds and keeps what each person can do.

- **A cycle** (HR) has a period and a day the reviews are due. **Open the cycle** makes one appraisal for every
  person who has a manager, reviewed by that manager; a person without one is reviewed by HR. Opening again later
  only adds the people who have none yet.
- **An appraisal** goes: *Goals* → *Self review* → *Reviewer's review* → *Completed*.
  1. The reviewer writes the **goals**, each with a weight, and asks for the self review.
  2. The person writes their **self review** and their own score per goal, and submits it.
  3. The reviewer scores each goal, writes the **review**, gives the **rating** — below expectations to
     outstanding — and completes it. The **score** is the reviewer's scores, weighted, kept by the server.
- **Each side writes its own words.** The person cannot write the review, the rating, the goals or their scores
  — not even when they are a manager of others —; the reviewer cannot write or submit the self review; nobody
  reviews themselves, and nobody completes their own appraisal. These are refused by the server.
- **Private.** An appraisal and its goals are seen by the person, their reviewer and HR — record rules, so the
  same in lists, reports, exports and the API. A colleague sees nothing.
- **A completed appraisal stands**: nothing in it changes until HR reopens it.
- **Skills**: kinds of skill (*Languages*, *Machines*), each with its own levels (a name and a progress from 0 to
  100) and its skills. A person's skills are kept by their manager and HR, with a level of the skill's own kind;
  the person reads theirs. *Skills* and *Appraisals* are tiles on the employee.

```http
POST /api/v1/models/hr.appraisal.cycle/<id>/transitions/launch | close | reopen
POST /api/v1/models/hr.appraisal/<id>/transitions/begin | submit | complete | reopen | cancel
```

## Rental

*Rental* (`@kosh/rental`, RFC 0038) rents products out by the hour or the day.

- **A product for rent** (on its form, *Rental*): *For rent*, rented by the **hour** or the **day**, the rent per
  unit, a **deposit** for each, a **late fee** per unit, and the **number for rent**.
- **A rental order**: the customer, *From* and *Until*, the products and how many. The rent is the units of the
  period — every hour or day begun counts, and there is always one — at the rent per unit. A line may carry its
  own price; left empty it takes the product's when the order is reserved, and keeps it whatever the product
  says later.
- **Reserve** checks that every product is **free for the whole period**: at no moment may more be reserved or
  out than there are. It is refused naming the product, how many are free and how many were asked. A period that
  starts when another ends does not overlap it. A reserved order keeps its period, its customer and its
  products.
- **Picked up**, then **Returned**: the hours are the server's. **A late return has its fee** — every unit begun
  after the time, for each one, at the late fee — and **holds its products until they are back**: nobody knows
  when a late item returns, so it is not offered to anyone else meanwhile.
- The **deposit** is shown on the order and the agreement; it is held, not charged.
- **With Accounting** (`@kosh/rental_account` comes by itself): products that are back get a draft customer
  invoice with the rent per product and the late fee on a line of its own. A clerk needs no Accounting role.
- **With Stockroom** (`@kosh/rental_stock` comes by itself): the goods leave the stock when they are **picked
  up** — refused while some are not there, naming what is missing — for a *Rented out* location, and come back to
  where they left from when they are **returned**; on hand is what is really on the shelves. *Handed over from*
  chooses a warehouse location (never one without stock); empty, it is the main stock. Services move nothing,
  and nothing is reserved in stock for a date to come: reserving still counts the *number for rent*. A clerk
  needs no Stockroom role.
- The order prints as a *Rental agreement*; *Rentals* is a tile on the product and on the contact.

```http
GET  /api/v1/rental/availability?product=<id>&from=<ISO>&to=<ISO>   # { total, free }
POST /api/v1/models/rental.order/<id>/transitions/confirm | pickup | receive | cancel
```

## Knowledge

*Knowledge* (`@kosh/knowledge`, RFC 0038) keeps what a company knows: handbooks, procedures, playbooks.

- **Articles** sit in a tree (*Inside*), each with an icon, a title and its content in rich text — the same
  editor as task and ticket descriptions, rebuilt from an allow-list by the server. *Articles inside* and
  *Linked records* are tiles on each.
- **Who reads it**: *Everyone* with Knowledge, *Its members*, or *Only me*. Its **owner** and its **editors**
  write it — and read it whatever its visibility; members read it. A Knowledge manager reads and writes every
  article and is the only one who hands an article to someone else.
- **Never wider than the article it is inside**: inside a members-only article, an article for everyone is
  refused, and so is narrowing an article while something inside it is wider. A new article inside another starts
  as wide as it.
- **Linked from any record**: a link names a record — a contact, a product, an order — and is refused for a record
  that does not exist or that its maker may not read. A record's articles are those one may read.
- **Search** finds the title and the text (not the markup), and only what one may read.
- These are record rules: the same in lists, search, exports and the API.
- **Ask** (Knowledge › Ask): a question answered by the AI assistant (docs/assistant.md) from the articles the
  person asking may read — found by the database by the question's words, at most twelve, best first —, with
  the articles it comes from as links. Another person's private article is never read, and an article the model
  names that it was not given is dropped. When no article has the question's words, nothing is asked. Off until
  an Administrator switched the assistant on for the company; within its budget; every question logged under
  `knowledge` without its content.

```http
GET  /api/v1/knowledge/search?q=leave            # { items: [{ id, name, icon, snippet }] }
GET  /api/v1/knowledge/for?model=res.partner&id=7  # the record's articles
POST /api/v1/knowledge/ask { "question": "How do I ask for leave?" }
     # { state: ok | off | budget | refused | failed, found, answer, sources: [{ id, name, icon }], read }
```

## Field service

*Field service* (`@kosh/field_service`, RFC 0038) sends technicians to customers.

- **A dispatcher plans** a visit: the customer — its address and its place on the map come from the contact —,
  the technician, when, for how long, what is wrong, and a **checklist**. Who goes, where and when are the
  dispatcher's alone to change.
- **A technician** sees and works only their own visits, on the phone: **Start the visit**, tick the checklist,
  write what was done, add the **parts** (products) and **labour**.
- **The customer signs** on the technician's phone while the visit is under way: their name and the drawing, once.
  Once signed, the parts and labour no longer change. *Customer signs* may be switched off for a visit.
- **Done** is refused until every checklist item is ticked, the report is written and — when asked — the customer
  has signed.
- **The day's route**: the technician's visits of a day in a short order — the first planned, then each time the
  nearest one left — with the distance of each leg; visits without a place come last.
- Visits are on a list, a board, a calendar and a **map**; *Field visits* is a tile on the contact; the visit
  prints as a *Visit report*.
- **With Accounting** (`@kosh/field_service_account` comes by itself): a charged visit that is done gets a draft
  customer invoice with its parts and labour. A technician needs no Accounting role.
- **With Stockroom** (`@kosh/field_service_stock` comes by itself): the parts come from *Parts from* — a
  technician's van, a branch — or the main stock. Starting the visit reserves the parts planned; the visit done
  takes out the parts on its lines then, those added on site too, and is refused while some are short where they
  are taken from (the message names them and what is missing); cancelling releases them. Labour moves nothing, and
  a technician needs no Stockroom role.

```http
GET  /api/v1/field-service/route?date=2026-11-28[&technician=<user>]   # { stops: [{ customer, legKm, … }], totalKm }
POST /api/v1/field-service/visits/<id>/sign   { "name": "Dr. Karim", "image": "data:image/png;base64,…" }
```

## Final settlement

When a person leaves, *Payroll › Final settlements* works out what they are owed and owe, and pays it (RFC 0039).

1. **Make it**: the person, their **last day**, why (resignation, termination, redundancy, retirement, end of the
   contract, death), the notice owed and the notice given.
2. **Compute**: the server writes the lines, each with how it came about:
   - *Salary* of the days not paid yet — from the day after the person's last approved payslip to the last day;
   - *Gratuity*, by the salary structure's formula (`0` unless you set it);
   - the notice not given: *Pay in lieu of notice* when the company ends the contract, *Notice not served* —
     taken from the person — when they resign;
   - *Leave not taken*: every day left on the last day of each accrual plan whose days may be paid out, at the
     plan's value of a day (with Leave accruals installed);
   - *Loans, what remains*, in full.

   Add lines by hand for anything else (a bonus, equipment not returned, income tax); computing again keeps them.
3. **Approve** (Payroll managers; never one's own). The figures are computed once more first: if a loan
   instalment or a payslip changed them since, the approval is refused and you compute again. Approved, the
   settlement makes **a payroll run of its own** — one payslip with the settlement's lines, proved and booked like
   any run —, repays the loans, takes the leave paid out from its ledger and **ends the contract** on the last day.
4. **Pay** the run like any other (bank or wallet file, *Mark as paid*). The month's regular run no longer pays
   the person.

The formulas are on the salary structure (*Final settlement*), in the payroll language:

| Field | Default | Reads |
| --- | --- | --- |
| Salary of the unpaid days | `if(PAID_BY_DAY, WAGE * WORKED_DAYS, if(PAID_BY_HOUR, WAGE * WORKED_HOURS, WAGE * UNPAID_DAYS / 30))` | `WAGE`, `UNPAID_DAYS`, `WORKED_DAYS`, `WORKED_HOURS` |
| Gratuity | `0` | `WAGE`, `SERVICE_MONTHS`, `SERVICE_YEARS` — e.g. `if(SERVICE_YEARS >= 5, WAGE * SERVICE_YEARS, 0)` |
| A day of notice is worth | `WAGE / 30` | times `NOTICE_SHORT` |

```http
POST /api/v1/models/payroll.settlement   { "employee", "lastDay", "reason", "noticeDays", "noticeServed" }
POST /api/v1/models/payroll.settlement/<id>/transitions/compute | approve | redraft | cancel
```

Another app adds lines by overriding `extraLines` of `payroll.settlement`, and follows the approval with
`settledOut` — as Leave accruals does. **Income tax on a settlement is not computed**: add it as a line by hand.

## Leave accruals

`@kosh/hr_accrual` (RFC 0034 §2.5) is proposed whenever Workforce and Payroll are installed. Without it, a leave
type gives so many days a calendar year. With it, a leave type can have an **accrual plan**: its days are earned
month by month, by a formula. Give people the **Leave balances** role to see its screens.

- **A plan** (Workforce › Configuration › Accrual plans) belongs to one leave type; a type has one active plan.
  *Days a month* is a formula in Payroll's formula language — numbers, `+ - * /`, `min`, `max`,
  `round`, `if(…)` — evaluated for each person and month:

  | Formula | What it gives |
  | --- | --- |
  | `10 / 12` | ten days a year, in twelve parts |
  | `WORKED_DAYS / 18` | a day for every eighteen days worked |
  | `if(SERVICE_YEARS >= 5, 2, 1.5)` | more after five years |
  | `if(MONTH == 1, 10, 0)` | ten days every January |

  It may read `SERVICE_MONTHS`, `SERVICE_YEARS` (full, at the month's end), `WORKED_DAYS` (approved attendance
  days present or on tour), `WORKING_DAYS` (by the person's working calendar), `MONTH` and `BALANCE`. A formula
  that does not read is refused when the plan is saved.
- **Limits**: *Probation* — nothing accrues before so many full months of service; *Never above* — the balance
  stops accruing at the cap, and accrues again when leave makes room; *Carried into a new year* — what is above
  it on 1 January is lost (empty: everything is carried, 0: nothing); *Carried days expire after month* — carried
  days are used first, and those not used by the end of that month are lost.
- **The run**: every six hours a running server writes each person's months that are over to the **leave ledger**
  (Workforce › Leave ledger) — once: the balance remembers the last month accrued, so a second server or a second
  run adds nothing. A person needs a joining date; they accrue from the month they joined or the plan's first
  month, whichever is later. `POST /api/v1/leave-accruals/run` does it now (HR managers).
- **The ledger** holds every day earned, lost at a year's start, expired, or given. HR managers add
  **adjustments** — an opening balance from the old system, days given, a correction (the import screen takes a
  whole sheet of them). A line is never changed or deleted: a mistake is corrected by another line.
- **Balances** (Workforce › Leave balances; each person their own, managers their team's, HR everyone's):
  the balance now, what is available after leave already asked for, accrued and taken this year, **the balance
  on 31 December**, and carried days that will expire with their date.
- **Asking for leave**: a leave of a type with a plan is checked against the balance **on the day it starts** —
  what will have accrued by then counts, and so does every other leave waiting or approved. The type's days per
  year no longer apply.
- **Any date**: `GET /api/v1/leave-accruals/projection?employee=&type=&date=` returns the balance on that day and
  the months that lead to it (accrued, taken, lost), with the carried days about to expire. Months to come assume
  the person's working days are worked.

```ts
import { accrueLeave, projectLeave } from '@kosh/hr_accrual';

await accrueLeave(env); // the company's months that are over, once
await projectLeave(env, employeeId, leaveTypeId, '2027-12-31'); // { balance: '2.50', steps, expiring }
```

### Compensatory days

A day off that was worked earns leave (*Compensatory days* on the plan; RFC 0039). Make a leave type of its own —
*Compensatory leave* — and a plan for it with *Days a month* `0`:

```http
POST /api/v1/models/hr.accrual.plan
{ "name": "A day for a day off worked", "type": <leave type>, "formula": "0",
  "compDays": "1", "compMinHours": "4", "compExpiryDays": 30 }
```

- **Earned**: an *approved* attendance day worked on a weekend or a holiday (hours worked, none expected) for at
  least the hours asked earns the days, once — the ledger line *Earned on a day off* names the attendance day.
- **Lost**: with *Earned days are lost after*, a day can be taken on the day it was earned and that many days
  after. Leave uses the oldest day first; what is left of a day after its last day is lost (*Earned days lost*).
- The run writes both, with the accruals (every six hours, or `POST /api/v1/leave-accruals/run`). Leave of the
  type is checked against the balance like any other plan's.
- A day reopened after it earned keeps what it earned: correct it with an adjustment.

### Paying days out

A plan may let people be **paid for days they did not take** (*Paying days out* on the plan):

- *Days that stay* — a payout never takes the balance below this.
- *A day is worth* — a formula: `WAGE / 30`, `WAGE * 0.6 / 26`. It may read `WAGE` (the monthly wage of the
  running contract), `DAYS`, `BALANCE` and `SERVICE_YEARS`.
- *Payroll input* — the code the amount reaches Payroll under (`LEAVE_ENCASH`).

The person asks (Workforce › Leave payouts: the plan, the days, the month it is paid in) and submits; an **HR
manager approves — never their own** — or refuses with a reason. Approving checks the balance **on that day**,
values a day on the person's running contract, takes the days from the ledger (*Paid out*) and leaves the amount
as a **Payroll input of that month**. The month's payroll run pays it, through a rule of the person's salary
structure that reads the input:

| Code | Category | Formula |
| --- | --- | --- |
| `LEAVE_ENCASH` | Allowance | `INPUT_LEAVE_ENCASH` |

Approval is refused, in words, when the plan does not pay days out, the days are more than may be paid, the person
has no running contract with a wage, or their structure has no such rule. An approved payout does not change; a
mistake is corrected by an adjustment in the ledger and by the payroll officer on the input.

### Bangladesh

With Bangladesh payroll (`l10n_bd_payroll`) both structures have the `LEAVE_ENCASH` rule — taxed in the month
it is paid, not projected over the year — and each company gets three plans, **switched off**, for HR to check
against the Labour Act 2006 (sections 115 to 117), the Labour Rules 2015 and the company's own rules, then
activate (Workforce › Configuration › Accrual plans, filter *Archived*):

| Leave | Plan | Carried | Paid out |
| --- | --- | --- | --- |
| Casual | 10 days each January: `if(MONTH == 1, 10, 0)` | no | no |
| Sick | 14 days each January: `if(MONTH == 1, 14, 0)` | no | no |
| Earned | a day for 18 worked, after a year: `WORKED_DAYS / 18` | up to 40 days | yes, `WAGE / 30` a day |

Until a plan is switched on, its leave type keeps its days per year. Someone who joins after January is given
their share of casual and sick leave as an adjustment.

## Surveys

The **Surveys** app (`@kosh/survey`, RFC 0034 §2.6) is one engine for every questionnaire: customer feedback, a
screening before an interview, an event's evaluation, a qualification form. Odoo has a survey app; this one adds
anonymity that is kept by the server, scores against what each respondent was actually asked, and NPS and CSAT
without a spreadsheet.

- **Questions** (written on the survey while it is a draft): a line of text, a paragraph, a number, yes or no,
  one of several choices, several choices, a rating in stars (2 to 10), the 0-to-10 *would you recommend us*
  question, a date. Each may be required.
- **Logic**: a question may be *asked only when* an earlier question's answer *is*, *is not*, *is more than*,
  *is less than* a value, or *is answered*. A choice is named by its label. A question that is not asked hides the
  ones that wait for it, and takes no answer — whatever was sent for it is dropped.
- **Points**: a choice has points (below zero takes away); a rating or a recommendation scores its value times
  *points per step*. A response's score is counted **against what the questions it was asked could give**, so a
  short path through the survey is not a low score. With a *pass mark %*, a response passes or does not.
- **Who answers**: *anyone with the link* — one address, any number of times — or *invited people only*: each
  invitation (Surveys › Invitations) has a link of its own, **good once**.
- **Anonymous**: nothing that names the respondent is kept — no name, email, contact or invitation on the
  response; the invitation is only marked as answered.
- **Open, close**: a survey opens only when it holds together (a question, choices where they are needed, every
  condition on an earlier question and a value it can have). Open, its questions do not change; with responses it
  cannot go back to draft — duplicate it. Closed, it takes no answers.
- **Results**: each response with its answers, score and outcome; on the survey the number of responses, the
  average score, **NPS** (promoters 9–10 less detractors 0–6, in percent) and **CSAT** (the share of ratings in
  the top two fifths of their scale); Surveys › Answers counts every question's answers.

### The public page

`/api/v1/public/surveys/<key>/page` is one self-contained document: no sign-in, no framework, nothing loaded from
elsewhere, a strict content security policy, never cached or framed. It works with a keyboard and a screen
reader, in light and dark, on a phone, in English or Bangla (`?lang=bn`, or the browser's language). It shows and
hides questions as they are answered; **the server reviews every answer again** and returns each problem with its
question.

A site that draws its own form uses the data instead:

```http
GET  /api/v1/public/surveys/<key>          the questions as they are asked — never the points
POST /api/v1/public/surveys/<key>          { "answers": { "<question id>": 9, … }, "name": "…", "email": "…" }
     201 { "thanks": "…" }    422 { "errors": [{ "question": 12, "title": "…", "problem": "needs an answer" }] }
     404 unknown key          410 closed, or an invitation already used
GET  /api/v1/surveys/<id>/results          signed in: every question with its count, average, NPS / CSAT, choices
```

```ts
import { review, nps, csat } from '@kosh/survey';

review(questions, { 1: 3, 2: 'Late' }); // { answers, errors, score, maxScore } — the engine, without a database
```

Roles: **User** invites people and reads responses and results; **Manager** writes surveys.
An invitation may say what record it is about (`resModel`, `resId`); the response carries it, for the apps that
ask on behalf of a ticket, an applicant or a registration.

### Invitations by email

An invitation with an email address is **emailed once** — when it is made, or when its survey opens if it was
made while the survey was a draft: the survey's name and introduction, and a button to the person's own link, in
English or Bangla (the invitation's language, which is also the page's). It needs a mailer and the server's
public address (`KOSH_BASE_URL`); without them the links are still there to copy, and the emails go out once both
are set.

### Asking by itself

*Surveys › Automatic invitations* is one rule for every app: **when** something happens, **who** is concerned,
and optionally **an answer written back** on the record.

| To ask… | When | For each of | Only when | Name / email in |
| --- | --- | --- | --- | --- |
| a customer after their ticket is solved | `helpdesk.ticket.solved` | | | `subject` / `email`, contact in `partner` |
| those who came to an event | `event.event.ended` | `registrations` | `state` is `attended` | `name` / `email`, language in `lang` |
| every new applicant (a screening) | `hiring.applicant.created` | | | `name` / `email` |
| the customer of a new deal (a qualification) | `crm.deal.created` | | | `name` / `email`, contact in `partner` |

*When* is a named event of an installed app, or any model followed by `.created`;
`GET /api/v1/surveys/events` lists the events on offer. Each person is asked **once per survey and record**; the
invitation and the response say what they are about, so the answers can be read beside the ticket, the applicant
or the registration. A rule that does not hold together — an unknown event, a field that is not on the record —
is refused when it is saved; one that fails later says why in *Last problem*. Surveys does not wait for its own
events.

**An answer on the record**: choose a rating, a recommendation or a number question and a number field of the
record. For Helpdesk: the survey's five-star question into `rating` — the ticket's rating, and Helpdesk's own
satisfaction figures, then come from the survey. Switch off *Ask for a rating* on the team, so the customer gets
one email and not two. Nothing is written back from an anonymous survey.

## Offers and email to candidates

Hiring (RFC 0021, step 2) keeps **offers** for hiring managers only — the salary is theirs; interviewers see neither
the offers nor the button, nor the tile.

- **Make an offer** on an applicant still in the running opens a new offer for them: the monthly gross salary, the
  joining date, the last day it may be accepted and the terms. Numbered `OFFER/<year>/<n>`; one at a time per
  applicant (a new one once the last was declined or withdrawn); valid until the joining date at the latest.
- **Make the offer** fixes it — salary, dates and terms no longer change (withdraw it and make another) — and
  refuses an applicant refused or hired, or dates already past. **Accepted** is refused once the last valid day has
  passed; **Declined** needs the reason. Each step is a named event (`hiring.offer.offered`, `.accepted`,
  `.declined`, `.withdrawn`) for Automation rules.
- Printed as the **Offer letter**; with Email installed, **Send** on a made offer emails it with the letter as a PDF.
  **Send** on an applicant writes to the candidate from the application (an invitation to an interview, news of the
  process); both go on the chatter. Candidates are not made contacts for it.
- **Hire** waits while an offer is drafted or not answered; with an accepted offer, the employee joins on its joining
  date and a draft Workforce contract is made with its salary, for HR to start.
- The Offers list, the *Offers* tile on the applicant, *Offers awaiting an answer* on the overview, an import
  template, Bangla; demo data (Nusrat's offer waiting for an answer).

## Interviews in Agenda

`@kosh/recruitment_calendar` (RFC 0021, Hiring step 2) is proposed whenever Hiring and Agenda are installed. Give
interviewers the **Interviews in Agenda** role (Hiring user and Agenda user together).

- **Schedule interview** on an applicant who is neither refused nor hired opens a new Agenda event linked to them
  and titled *Interview: <their name>* — a title typed first is kept. Pick the time, the room and the attendees as
  for any meeting; *Send invitations* emails them.
- **Interviews** on the applicant counts the events that interview them, cancelled ones left out; a click lists them.
- **Interview of** on the event names the applicant — to Hiring users only. Someone with Agenda alone sees the
  meeting (as its privacy allows), never whom it interviews; asking the API for the field is refused.
- The candidate is not added as an attendee by themselves: add them as a contact when they should get the invitation.

## The careers page

`@kosh/website_hiring` (RFC 0034 §2.6) is proposed whenever Sites and Hiring are installed. Give people the
**Careers page** role to see its fields.

- **On an opening**: *On the careers page*, the place of work, the employment as candidates should read it, and
  *Applications until*. An opening is shown while it is published, open, and not past that date.
- **The site** reads the openings and takes applications without a sign-in:

  ```http
  GET  /api/v1/public/sites/<site>/careers          { "site": "…", "openings": [{ "id", "name", "department",
                                                    "location", "employment", "closingDate", "description" }] }
  GET  /api/v1/public/sites/<site>/careers/<id>     one of them (404 when it is not shown)
  POST /api/v1/public/sites/<site>/careers/<id>/apply
       { "name": "…", "email": "…", "phone": "…", "cover": "…",
         "language": "en" | "bn",
         "cv": { "name": "CV", "mediaType": "application/pdf", "data": "<base64>" } }
       201 { "message": "Thank you — your application is in.", "follow": "/api/v1/public/applications/<secret>/page" }
       422 a name and an email address are needed; the CV is a PDF, a Word or OpenDocument text or plain text,
           at most 5 MB        409 this address already applied for this opening        410 not taking applications
  ```

  Only what a candidate should read leaves the server — never the hiring manager, the headcount or the other
  applicants.
- **A careers page ready to link to**, for a site that does not draw its own: `…/careers/page` lists the openings and
  `…/careers/<id>/page` shows one with its application form, in English and Bangla (`?lang=bn`, or the browser's
  language), light and dark, on a phone.
- **An application** is an applicant like any other: from the *Website*, in the first stage, with the letter on
  the record and the CV among its attachments. One per email address and opening. A form field named `website`
  that no person fills marks a robot: it is thanked, and nothing is kept.
- **Emails to candidates**: give a stage an *Email subject* and an *Email text* (Hiring › Configuration ›
  Stages) and every candidate who reaches it is emailed **once** — also the first stage, as "we received your
  application" — and again if they come back to it after another stage. The text may use `{{name}}`,
  `{{opening}}` and `{{company}}`; empty lines separate paragraphs. Refused candidates are not emailed. It needs
  a mailer. Every one of these emails has a button to the candidate's page; someone who applied on the careers page
  is told their application arrived also when the first stage has no email.
- **The candidate's page** (RFC 0021): each applicant has a page of their own, opened by a secret link and no account.
  It shows where the application stands — *What candidates read* on the stage, or that it is being looked at —, the
  interviews to come (with Interviews in Agenda), and the offer made to them with its letter as a PDF. There they
  accept the offer by typing their full name, decline it with a reason, write to the company, or withdraw. An answer
  is on the offer's chatter in the candidate's name, followed by the opening's hiring manager, and in the audit log
  with the typed name, the address and a hash of the offer answered. A withdrawal refuses the applicant with
  *Withdrawn by the candidate* and declines an offer still waiting; after accepting, they write instead. Scorecards,
  notes, drafts and the reason for a refusal never show there.

  Hiring managers find the link on the applicant (*The candidate's page*) to send by WhatsApp or by hand, and may add
  `{{applicant.candidateLink}}` to the *Offer letter* email template. Interviewers do not see it: whoever has the link
  can answer for the candidate.

To screen applicants, add an automatic invitation in Surveys on `hiring.applicant.created`.

**Not yet**: the CV read by the assistant on an applicant that already exists (the assistant fills a *new*
applicant from a CV: Applicants › Fill from a document), a stage's own email in more than one language.

## Loyalty

The **Loyalty** app (`@kosh/loyalty`, RFC 0034 §2.6) gives customers points for what they buy. It needs Sales;
orders of the Shop are Sales orders, so they earn too.

- **A program** (Loyalty › Programs): what a point is worth, whether every customer joins with their first
  confirmed order or only those given a card, how many months tiers count, and after how many months unused
  points expire. One program runs at a time.
- **Earning rules**: *so many points for every so much*, before taxes and after discounts — on the whole order, or
  on the lines of one product or one category; from a minimum order; between dates, for a campaign. Every rule
  that applies gives its points: a point for every 100 and three more for every 100 of drinks is two rules.
- **Tiers**: points earned in the program's window put a customer in a tier, and the tier multiplies what their
  next orders earn (Gold: × 1.5), rounded down.
- **Preview before it runs**: on a draft, **Preview** runs the rules over the confirmed orders of a past period —
  the month before this one unless you give dates — and writes on the program how many orders would have earned,
  the points, **what they are worth** at the value of a point, and **that as a share of the sales**. Nothing is
  earned by looking, and no card is made. Tiers are left out: nobody has one before the program starts. To try
  other rules, duplicate the program.
- **Earning**: once the program is launched, an order earns when it is **confirmed** — once, however often the
  event is delivered — on the customer's card, and the points are on the order. A **cancelled** order gives them
  back, once. An order worth less than a rule's step, or a return, earns nothing.
- **Cards and the ledger** (Loyalty › Cards, Points): each card has its number, its balance, what it earned lately
  and its tier, and every movement: earned, taken back, expired, adjustment. Managers add **adjustments** — opening
  points from an old scheme (the import screen takes a sheet), a gift, a correction; a card never goes below zero
  by hand, and a line is never changed or deleted.
- **Expiry**: once a day a running server writes off, on each card, the points that are older than the program
  allows and that nothing has used — the oldest points count as spent first. Once: the line itself makes the next
  day's answer zero. `POST /api/v1/loyalty/age` does it now (managers).
- An ended program gives nothing more; cards keep their points.

Roles: **User** reads cards and gives a customer a card; **Manager** writes programs and adjustments.

```ts
import { earn, preview, tierOf, expiredPoints } from '@kosh/loyalty';

earn(rules, { date: '2027-03-10', lines }, tier); // { points, byRule, multiplier } — the engine, no database
```

### Spending points, wallets and gift cards

On a **quotation** (Sales › an order, while it is a draft): type *Points to spend* and / or the code of a *Gift
card or wallet*, and press **Apply points and credit**.

- **Points** come off at the value of a point, as a line below zero — after taxes, like a payment. No more than the
  card holds, nor than the share of the order the program lets points pay (*Points pay at most %*), and not fewer
  than *Spent from*. What cannot be taken is refused in words: *Only 250 point(s) can be spent on this order…*
- **A gift card or a wallet** (Loyalty › Wallets and gift cards) pays what the order still comes to, or all it
  holds. A **gift card** pays for whoever has its code; a **wallet** only for its customer. Each has a code the
  server makes, an optional last day, and its own ledger: a manager **loads** it with a line; orders write the rest.
- **Held at once**: the points leave the card and the money leaves the gift card when they are applied, so two
  quotations cannot spend the same balance. Pressing the button again after a change gives back what was held
  first — never both. A **cancelled** order gives everything back, once.
- A confirmed order **earns on what is left to pay**: points spent are not earned again.

```ts
import { redeemLimit, voucherUse } from '@kosh/loyalty';

redeemLimit({ balance: 300, pointValue: 200, orderTotal: 100_000, maxPercent: 50 }); // { points: 250, amount: 50_000 }
```

### Promotions and *buy X get Y*

A **promotion** (Loyalty › Promotions) takes something off an order by itself — no card, no points:

| Gives | What it does |
| --- | --- |
| *A percentage off* | its share of the whole order, or of the lines of one product or category |
| *An amount off* | so much off, never more than what it applies to is worth |
| *Buy some, get some free* | of every *Buy* + *Get* units of what it applies to, the **cheapest** *Get* are free; with a *Free product*, *Get* units of it for every *Buy* bought, as many as are on the order |

Each may ask for a **minimum order**, run **between dates**, and need a **code** typed on the order.

- **Preview before it runs**: on a draft, **Preview** runs it over the confirmed orders of a past period and writes
  how many it would have applied to, **what it would have taken off**, **that as a share of the sales**, and the
  units given free. A promotion with a code is counted as if every customer had typed it — the most it can cost.
  No order is touched.
- **On a quotation**: **Apply promotions** takes every running promotion that applies, each as a line below zero
  with its name. Pressed again, they are worked out anew — never twice.
- **Together or alone**: promotions add up. One marked *Not with other promotions* is taken **alone** when that
  gives the customer more than the others together; otherwise it is left out. What is taken off never passes what
  the goods are worth.
- **With points and gift cards**: promotions come first. If points or a gift card were already applied, pressing
  Apply promotions works them out again on what the order now comes to.
- A wrong code is refused in words. Ended promotions leave the orders that took them as they are.

```ts
import { applyPromotions, discountOf, previewPromotion } from '@kosh/loyalty';

applyPromotions(promotions, { date: '2027-03-10', code: 'EID27', lines }); // [{ promotion, amount, freeUnits }]
```

### In the Shop

With the Shop installed too (`@kosh/website_sale_loyalty`), a visitor's cart takes part:

- **Promotions go on every cart by themselves**, each time the shop prices it — a line added, the delivery
  method, the coupon, the address at checkout — and follow it: never twice. The cart's `discount` includes them;
  they are not among its goods.
- **A promotion code** and **a gift card** are typed. What does not work is refused in words, and the cart is left
  as it was. A gift card pays what the cart comes to, **delivery included**, or all it holds, and is worked out
  again whenever the cart changes — what it held is given back first.
- **A code that stops working** while the cart is open — its promotion ended, the card expired — is taken off the
  cart at its next change, rather than breaking it; what was held goes back.
- **The placed order earns points** for its customer like any confirmed order, on the goods as paid — not on the
  delivery fee. The Shop's own coupons stay, beside the promotions.

```http
PUT /api/v1/public/shop/<site>/cart/promotion   { "code": "EID27" }   the cart, with `loyalty`; "" takes it off
PUT /api/v1/public/shop/<site>/cart/gift-card   { "code": "GC-…" }    the cart, with what the card paid
GET /api/v1/public/shop/<site>/cart/loyalty     { "promotions": [{ "name", "amount" }], "promoCode",
                                                  "giftCard", "giftCardPaid" }
```

Spending **points** needs a signed-in customer, which the Shop does not have: points are spent on Sales orders.

### At the Counter

With the Counter installed too (`@kosh/pos_loyalty`):

- **The card names the customer.** The cashier types the loyalty card's number — or the phone number, the email
  address — and the till shows the customer with the card, its points and its tier.
- **A paid sale with a customer earns points**, on what it came to before taxes, by the same rules and tiers as
  a Sales order — **once**, however often the device sends the sale, and also for a sale rung up offline and
  sent later. A sale nobody is named on earns nothing. The sale shows its points (*Loyalty points*).
- **Goods that come back give points back**: a refund takes the share of the sale's points that everything
  returned from it so far is of it — all of them once everything is back —, never more than the sale earned and
  never more than the card holds.

- **Promotions, points and gift cards come off the sale at the till.** The register asks the server what the
  cart would come to and shows it: the running promotions by themselves, and — typed by the cashier, then
  *Apply* — a **promotion code**, the customer's **points** (the field says what the card holds and takes no more
  than the sale may) and a **gift card or wallet**. The rules are the ones of a Sales quotation: promotions first,
  then points within the share the program allows, then the card on what is left. What cannot be taken is said
  under its field, and the sale goes on without it.
- **The sale asks for the same again**, and the server works it out again: points and the gift card are held
  for the sale once, however often the device sends it. If the card or the points are gone meanwhile, the sale
  is refused in words and nothing is kept.
- **Without the network nothing comes off**: a sale rung up offline is at the prices the till showed, and is
  kept as it was paid when it is sent later — no promotion is put on it after the fact. A sale something was
  taken off cannot wait on the device: the till says it needs the network.
- **Such a sale is refunded whole**, so that what was taken off goes back with it: the cashier gives back what
  was paid in money, the gift card holds its amount again and the points are back on the card.

```http
POST /api/v1/counter/quote   { "session", "partner"?, "lines", "extras"?: { "promoCode", "points", "giftCard" } }
                             → { "lines", "subtotal", "total",
                                 "extras": { "fields", "lines": [{ "kind", "name", "amount" }], "problems" } }
POST /api/v1/counter/orders  the sale, with the same "extras" — or without, to sell at the prices shown
```

A quote is worked out exactly as the sale is and then undone: it leaves no sale, takes no number and holds
nothing. Another app takes something off Counter sales by overriding `saleExtras` of `pos.shop` (and
`extrasKept` of `pos.order` for what it must keep once the sale is paid).

**Limits at the Counter**: what is taken off — a promotion, points, a gift card — is a line below zero without
tax, as on a Sales order, so the tax of the sale stays that of the goods; a gift card is not a payment method
of the session; a sale paid in part by a gift card earns points on what its lines come to, as in Sales.

### Gift cards sold as a product

A product may be **Sold as a gift card** (its form, under *Sell*; a Products manager's to say), with the months a
card is valid for. When an order with it is **confirmed** — a Sales order or one placed in the Shop —, each unit
sold makes a gift card: loaded with what the unit was sold for before taxes (a card sold at a discount holds what
was paid), valid for the product's months from that day, noted with the order it was sold on. Once: the order
read again makes nothing more. The order shows them (*Gift cards sold*), and their **codes are emailed to the
order's customer**, once, in English or Bangla, when the server can send email and the customer has an address;
otherwise staff read them on the order. Whoever has a code pays with it, as with any gift card.

Promotions leave gift cards alone — on quotations, in the Shop and at the Counter —: a card is worth what it is
sold for. When the order is **cancelled**, its cards pay nothing more: what each still holds is taken off, once;
what was already spent with them stays spent.

**Limits**: selling a gift card is booked as a sale like any other line, and paying with one takes off the
order it pays — not a liability carried between the two; a card sold at the Counter is a line of the sale, and
makes no card yet.

**Not yet**: points, credit and promotions on a quotation already sent,
a discount that lowers the tax of the order — promotion lines, like the Shop's amount coupons, come off without
tax.

## Learning

*Learning* (`@kosh/elearning`, RFC 0038 step 10) is where people take courses, and where the company knows who
took what. Part 1 is the courses themselves; quizzes, certificates, mandatory training and the training matrix
follow.

- **A course** has a title, one line of what one learns, a topic, a level, and its **lessons**: articles in rich
  text and videos (a `.mp4` / `.webm` address plays on the page, another opens beside it), in sections, each with
  its minutes, required or optional. A Learning manager writes it as a **draft**, **publishes** it once it has a
  lesson, and **retires** it later.
- **Who may take it**: *Anyone may enrol* — everyone with Learning sees it in the catalogue — or *Only those it is
  given to*: a manager enrols them (`POST /api/v1/learning/courses/:id/assign { users }`), and nobody else sees it.
- **My learning** (the app's first page) shows one's courses with their progress and the catalogue. A course opens
  as a player: the lessons at the side, the lesson in the middle, **Done, next** under it. The course and the
  lesson are in the address, so a lesson can be linked.
- **Lessons in order**: when the course says so, a lesson opens once the required lessons before it are done — the
  server refuses a locked lesson, to read or to mark.
- **Progress is the server's**: a lesson is done through its route, once; the enrolment's progress (the share of
  the required lessons), its start and its completion follow, and `elearning.course.completed` is emitted once.
  Nobody types progress — not the learner, not a manager: the fields are the system's and the enrolment's steps
  are refused to everyone else.
- **A person's learning is theirs** (record rules): a learner reads their own enrolments and lessons done; Learning
  managers read everybody's.
- **A retired course** is taken by nobody new; those enrolled still see it and may finish, and what was done stays.
- **Quizzes** are Surveys (the Surveys app comes with Learning): a lesson of the kind *Quiz* names a survey whose
  choices give points, and the course has a **pass mark** (70 % unless changed). *Start the quiz* opens the
  survey's own page with a one-time link; the answers are scored by Surveys and Learning records the try from its
  response — passed at the pass mark or more, which does the lesson, or not passed, and then *Try again* makes a
  new try. A quiz is never ticked by hand, a passed quiz takes no more tries, and each try is kept with its score
  (Learning › Quiz attempts). A course is not published over a quiz whose survey is not open.

- **Certificates**: a completed course gives the person a certificate — numbered (`CERT/2026/00001`), with the
  date until which it counts when the course says *Certificate valid for (months)* (fire safety for 12, a licence
  for 36; empty: for good). It is **sealed** (what it says is fixed as text, with its hash) and **signed** with the
  installation's `KOSH_SIGNING_KEY`, and printed from the enrolment's *Print* menu with a code to scan.
  **Anyone holding it checks it** at its own address, without a sign-in
  (`/api/v1/public/learning/certificates/<key>/page`, or the same without `/page` as data): genuine and valid,
  genuine and lapsed, or changed after it was issued. It says what was sealed — renaming the course later does not
  rewrite it. Set `KOSH_API_URL` so that the printed code holds a full address.
- **Lapsing**: when its validity has run out, the certificate lapses by itself (checked every six hours; a check
  at its address goes by the date at once): the enrolment becomes history, `elearning.certificate.lapsed` is
  emitted, and the person takes the course again — a new enrolment, a new certificate.

- **Mandatory training** (Learning › Mandatory training, for Learning managers): an assignment names a course,
  the people who must complete it and *Due within (days)*. **Activate** enrols them at once, mandatory, each with
  a due date; someone enrolled already keeps their progress and gets the date. While it is active the server keeps
  it true every few hours — a person added later (or at once with `POST /api/v1/learning/assignments/:id/apply`),
  and a person whose certificate lapsed, are enrolled again with a new due date. A person sees *Mandatory* and the
  date on their course; nobody moves their own date.
- **Told once**: overdue training (the event `elearning.training.overdue`, and a notification to the person), and
  a certificate that lapses within 30 days — each in the person's language, English or Bangla.
- **The training matrix** (Learning › Training matrix): every person an active assignment names against every
  mandatory course — *Valid* (until when), *Due* (by when, with the progress), *Overdue*, *Lapsed*, or *Not
  enrolled* — with the totals, and **Download as Excel** (`GET /api/v1/learning/matrix?format=xlsx`). For Learning
  managers only.

| Route | What it does |
| --- | --- |
| `GET /api/v1/learning/catalogue` | the courses one may take, with one's own progress |
| `GET /api/v1/learning/courses/:id` | a course: its lessons, which are done, which are locked |
| `POST /api/v1/learning/courses/:id/enrol` | enrols oneself on an open, published course |
| `POST /api/v1/learning/courses/:id/assign` | `{ users }`: a Learning manager enrols people |
| `GET /api/v1/learning/lessons/:id` | a lesson's content, for the enrolled, once it is open |
| `POST /api/v1/learning/lessons/:id/done` | marks it done; progress and state follow (refused for a quiz) |
| `POST /api/v1/learning/lessons/:id/attempt` | starts a try at a quiz: `{ attempt, number, link }` |

Roles: **Learner** (takes courses) and **Learning manager** (writes courses, enrols people, sees everybody's
progress).

### With Workforce

`@kosh/elearning_hr` is installed by itself when Learning, Workforce and Appraisals are:

- **Mandatory training by department and employment type**: an assignment also names *Departments* and
  *Employment types*. Everyone employed in those departments, and everyone with a running contract of those types,
  must complete the course — nobody needs to be named —, and **a new joiner** is enrolled within a few hours (or
  at once with *apply*). They appear in the training matrix like named people.
- **Skills**: a course may say *Teaches the skill … At the level …*. Completing it gives the employee that level;
  someone who holds a higher one keeps it.
- **The manager is told**: when a person's mandatory training is overdue, their manager (on the employee record)
  gets a notification, once, in their own language.

## Onboarding and offboarding

`@kosh/hr_onboarding` is installed with Workforce (RFC 0041 item 6).

- A **plan** (*Workforce › Onboarding plans*, for HR managers) is a checklist for joining or leaving: its steps,
  the employment types and departments it is for (all when none) and an **owner** in HR.
- Each **step** says what is to be done, **who does it** — the employee, their manager, their coach, the plan's
  owner, or a named person (IT, the front desk) — and **when**: days from the start date, before it when negative
  (−5: the laptop ordered five days before the first day).
- **Started by itself**: a contract that starts running starts the onboarding plans that fit its employment type
  and the employee's department; a contract that ends, the offboarding plans (from its end date); each once per
  contract. HR can also write a checklist on *Workforce › Onboarding* — the employee, the plan, the start date —
  and press **Start**; a plan is under way once at a time for a person.
- **Each step is an activity** of its person on the employee's record, with its deadline: it is on their Today
  and in their activities, they are told as for any activity, and they mark it done there. The checklist reads its
  steps' done state from the activities, with its **progress**; it is done when every step is.
- A step whose person cannot be found — a manager without a user — goes to the plan's owner, and says why.
- A checklist is read by its employee, their manager and whoever has a step on it; HR managers read all, and
  write drafts. Once started, its steps are people's activities and it is no longer edited.

```http
POST /api/v1/onboarding/start   { "employee": 12, "plan": 3, "date": "2027-01-11" }   → { "id": 8 }
```

## Appointments

*Appointments* (`@kosh/appointment`, RFC 0041 item 7) lets anyone book time with your people from a public page —
into the time they really have.

- An **appointment type** says what is booked: how long it lasts, a start every so many minutes, a **buffer**
  kept free around each one, the **notice** (the soonest it may start), how many days ahead it is bookable, its
  **hosts**, a **room** when it needs one, and where it takes place. *Published*, its page takes bookings.
- **The slots offered are real**: each host's working hours from Working time — holidays and personal days off
  out — less everything they have in Agenda (private events too, as busy), less the buffer; a slot is offered
  when at least one host is free for it, and the room is.
- **The public page** needs no sign-in: `/api/v1/public/appointments/<key>/page` (`?lang=bn` for Bangla). It
  shows the days with free starts in the visitor's own time zone, then asks their name and email (a phone number
  when the type asks).
- **Booked once**: the server checks the slot again while holding its hosts, so two visitors never get the same
  host at the same time — the second gets another free host, or is told the time was just taken. Among free
  hosts the one with the **fewest bookings that week** takes it. The booking makes the **Agenda event** (private,
  the visitor as an attendee, the room held) and asks Agenda to send its invitation with the calendar file; the
  visitor is found among the contacts by their email, or added.
- **The visitor's own link** — a secret given once, kept by the server only as its hash — opens their
  appointment: **cancel** it, or **move** it to another free start, until the type's hours before. Moving keeps
  the host when they are free, and sends the updated invitation.
- In the back-office: *Appointments* lists and shows them on a calendar; a host reads their own, managers all
  and cancel any. Nobody rewrites a booking's time or host by hand.
- **Emails to the visitor**, in the language of the page they booked on and in their browser's time zone: the
  **confirmation**, with their cancel-or-move link (the page shows it too; the email is where it is kept), and a
  **reminder** so many hours before (*Remind*, 24 by default, 0 for none), once. They need a mail server
  (`SMTP_URL`) and the server's public address (`KOSH_BASE_URL`); the calendar file comes from Agenda's own
  invitation.
- **With Pipeline** (`@kosh/appointment_crm`, installed by itself): a booking by **somebody new** — a contact the
  booking itself made — becomes a **deal** for the team that takes enquiries, which gives it to a member by its
  rule; once per person and appointment type. Somebody already known books without a deal.

```http
GET  /api/v1/public/appointments/k3Jx9QwT2a/slots?from=2026-12-07&days=7
  →  { "duration": 30, "slots": ["2026-12-07T03:00:00.000Z", "2026-12-07T03:30:00.000Z", …] }
POST /api/v1/public/appointments/k3Jx9QwT2a/book
     { "start": "2026-12-07T03:00:00.000Z", "name": "Farhana Akter", "email": "farhana@example.com" }
  →  { "reference": "APT/2026/00001", "with": "Dina Rahman", "manage": "/api/v1/public/appointment-bookings/…/page" }
POST /api/v1/public/appointment-bookings/<secret>/move     { "start": "2026-12-08T04:00:00.000Z" }
POST /api/v1/public/appointment-bookings/<secret>/cancel
```

## Lead scoring

*Pipeline › Configuration › Scoring rules* (RFC 0041 item 7), for Pipeline managers. A **rule** gives or takes
points for a fact about a deal:

| Reason | When | Comparison | Value | Points |
| --- | --- | --- | --- | --- |
| Came from the website | Source | is | `website` | 20 |
| Worth 500 000 or more | Expected revenue | is at least | `500000` | 25 |
| An existing customer | Customer | is filled in | | 15 |
| No phone number | Phone | is empty | | −10 |

- The facts: source, priority, expected revenue, probability, email, phone, the prospect's company, the customer
  (filled in or empty) and the sales team's name. Numbers take *is at least* / *is at most*, texts *is* /
  *is not* / *contains*; a comparison that does not fit is refused when the rule is saved.
- The server keeps each **open** deal's **score** — the sum of the rules it matches, never below 0 — and **why**:
  one line per rule (`+20 Came from the website`, `−10 No phone number`). A deal is scored again within seconds
  of a change to it or to a rule; a closed deal keeps the score it closed with. Nobody types a score.
- The deals list has the **Score** column (sort by it) and the filter *Scored 50 or more*.
- **Preview a rule on the deals already closed** before relying on it:

```http
POST /api/v1/pipeline/score-rules/preview   { "field": "source", "operator": "is", "value": "website" }
  →  { "closed": 40, "won": 12, "matched": 10, "matchedWon": 6, "open": 7 }
```

  Of 40 closed deals 12 were won (30 %); of the 10 from the website, 6 (60 %): the rule tells winners apart.

## Referrals

`@kosh/hr_referral` is installed by itself when Hiring and Payroll are (RFC 0041 item 6).

- An **opening** may carry a **referral bonus**; an **applicant** may be **referred by** an employee.
- **Hired**, a referred applicant for an opening with a bonus makes a **referral** (*Workforce › Referrals*),
  once: who referred, who was hired, the bonus, and the day it is **due** — the end of the probation, three
  months by default (*Settings › App settings*, per company).
- **On its due day** (checked every six hours, or by an HR manager with `POST /api/v1/referrals/settle`) the bonus
  becomes a **payroll input** of the referrer, code `REFERRAL`, once — a salary rule pays it by reading
  `INPUT_REFERRAL`. If the person hired has left by then (archived, or with contracts and none running), the
  referral **lapses** and says why.
- A referrer reads their own referrals; Hiring and HR managers read all. Nobody writes one by hand.

## Engineering change orders

*Production › Engineering changes* (RFC 0041 item 5) is the document around a bill's change: **why** it changes
and from **when**. Bills keep their versions, review and approval (above); a change order drives them.

1. A Production user writes the order: the change in a line, the reason (cost, quality, supply, regulation, a
   customer's request), the **bill in use** and the day the change is **in use from**.
2. **Draft the change** makes the bill's next version (`v1` → `v2`), in draft, tied to the order — once. The
   engineer opens that version and changes it like any bill.
3. The server writes **what changes** on the order: the bill's own figures, components **added**, **removed**
   and **changed** (quantity, unit, ratio, loss), operations likewise; the **unit cost now and after**, both at
   today's costs; and how many **open production orders** were made with the version in use — they keep it.
   `POST /api/v1/production/ecos/:id/refresh` writes it again while the order is a draft. Nobody types it.
4. **Submit** is refused while the new version does not differ. Submitted, the difference is frozen and the new
   version goes to the **bill's own review**, dated from the order's day.
5. **Approved** there (the Approvals inbox), the order is approved with it: the new version is used from its
   date and the version in use **ends the day before**. Sent back, the order is a draft again with its version.

While an order waits — draft or under review — its new version is **not the bill of any day**, also in a company
whose draft bills are otherwise used without approval. An approved order does not change.

## Subcontracting

`@kosh/production_subcontract` is installed by itself when Production and Purchase are. A bill of materials may
name **subcontractors**: vendors who make the product from components we send them.

- **Each subcontractor has a location of its own** in the warehouse the components leave from, under that
  warehouse's *Subcontracting*. It is an internal location: what the vendor holds is still our stock, counted
  and valued with that warehouse, but outside its stock, so nothing there is reserved for the warehouse's work.
- **A confirmed purchase order** with a line for such a product, to one of its subcontractors, becomes a
  **subcontract order** (`SUB/2026/00001`, *Production › Subcontracting*) — once per line — with the
  components the bill asks for the quantity ordered, and a **transfer sending them** to the vendor's location,
  confirmed and reserved. A vendor who is not on the bill gets an ordinary purchase.
- **Receiving** the product (the purchase receipt, validated) consumes the components at the vendor's in the
  bill's proportion for what came in: one board of four consumes a quarter of each. The consumption is a
  transfer from the vendor's location into Production, on the order.
- **A receipt for which the vendor does not hold the components is refused**, naming what they hold and what
  the receipt would consume: nothing is consumed that was not sent. Receive less, or send the rest first.
- **The order says where it stands**: components to send, sent, received in part, received — or cancelled with
  its purchase order, whose components not sent yet stay home (their transfer is cancelled). Each component
  shows what the order needs, what was consumed, and what **the vendor holds** now. What they hold beyond the
  order comes back by an ordinary transfer.
- Subcontract orders are the server's: nobody writes one by hand. Production, Purchase and Stockroom users read
  them; the order prints as a **subcontract order** for the vendor.

### What it costs, in the books

With Stockroom's accounting, `@kosh/production_subcontract_account` is installed by itself. A subcontracted product
is worth **the components it consumed plus the vendor's price**:

- Sending components to the vendor moves no value: they are still our stock, in an internal location.
- The receipt is valued at the vendor's price on the purchase order (Purchase ↔ Stockroom's accounting); the
  consumption at the vendor's posts the components' value to **Work in progress**, as any consumption does.
- Then one entry per consumption moves that value **from Work in progress onto the product's stock account**,
  and adds it to the receipt line's valuation layer and to the product's average cost, as a landed cost does —
  once. Work in progress nets to nothing; Inventory equals the stock's value.

A board bought at 80 from 30 of components is worth 110. The subcontract order shows the **components' value**
carried so far.

## The shop floor

`@kosh/production_floor` is installed by itself when Production and Attendance are. *Production › Shop floor* is a
page made for a tablet fixed at a work centre, and for phones, with large buttons, in English and Bangla.

- **Who uses it**: Production's users and managers as they are, or a device user given only the **Shop floor
  screen** role — signed in once on the tablet, it can do nothing else. The operators share the device without
  sharing a password: each action names its **operator by the Attendance badge** (scanned or typed) **or by choosing
  their name and typing their Attendance PIN**. The server checks them; three wrong PINs pause that person's PIN for
  15 minutes (their badge still works), each wrong one in the audit log.
- **The queue**: the work centre's work orders still to do, by planned start, each saying what it waits for —
  components short, the step before it — and who is on it, working or paused and why. The tablet remembers its work
  centre.
- **Actions**: *Start* (the first one starts the work order), *Join* for a second operator, *Pause* with a reason
  (*Configuration › Pause reasons*: waiting for material, a machine problem, waiting for quality, a break, a
  changeover — each saying whether the time still counts as work), *Resume*, *Leave*, and *Finish* with the good
  units and those scrapped with the reason. A second tap changes nothing; one person is on one work order at a time
  (leave the other first). A finished or cancelled work order takes nothing more.
- **Time logs** (*Production › Time logs*, for managers, as a list or a pivot by work centre, person or reason):
  every stretch of each operator, working or paused. A work order's **actual minutes are the operators' working
  time** from these logs — two people for an hour are 120 minutes, a pause for a machine is not counted — not the
  clock between start and finish. The work order's form shows its logs, the minutes worked, produced and scrapped.
- Every action is in the audit log under the operator's name and the device's user.
- API: `GET /api/v1/floor/workcenters`, `GET /api/v1/floor/workcenters/:id/queue`, `GET /api/v1/floor/people`,
  `POST /api/v1/floor/workorders/:id/start|pause|resume|leave|finish` with `{ operator: { badge } | { employee, pin
  }, reason, produced, scrapped, scrapReason }`.

## The Scanner

*Stockroom › Scanner* (`@kosh/stock_barcode`, RFC 0041 item 4) is installed with Stockroom. It is one screen, made
for a phone, on which a warehouse's confirmed receipts, deliveries and internal moves are done by scanning. People
who scan have the **Scanner** role (it includes Stockroom user).

- **The work**: the warehouse's transfers, the oldest first. Opening one shows its lines large — the product,
  *done / expected*, and where the stock is reserved (`2 in Main/Stock/A-01`, with the lot when there is one).
- **A scan** is typed by a hardware scanner into the box, which keeps the focus, and sent with Enter. A product's
  barcode adds one to the first line of that product still short; `3*` before the code adds three. A lot or
  serial number's name counts for its product; on a delivery or a pick it must be a lot **reserved** for the
  line (first expiry first out), otherwise the scan is refused naming the lot to take.
- **Refused in words**: a code nothing has, a product that is not on the transfer, more than the line expects, a
  transfer already done. A refused scan changes nothing.
- **Once**: every scan carries a reference made on the device. The server keeps each scan with its answer and
  gives the same answer when the reference comes again — a lost reply or a double tap never counts twice.
- **Without the network** the scans wait on the device (the page says how many) and are sent in order when it is
  back; the screen goes on from the work it last loaded.
- **Validate** shows what is missing first. A line nobody scanned is done for **nothing** and goes to the
  **backorder** with the rest — in Stockroom's own form an empty *Done* means all of it; on the Scanner it never
  does.
- **Locations** have a **Barcode** and a **Walk order** (the lowest first, then by name): the order in which a
  line's reserved places are listed.
- **Packing by scan** (RFC 0043): scanning a package type's barcode — a crate, a carton, a pallet — puts what was
  scanned on the transfer and is not packed yet into a new package of that type; **Pack what is scanned** does the
  same with the transfer's *Pack into* type. Refused in words beyond the type's weight or units, or when nothing is
  left to pack. Each line shows its package. A packed line takes no more scans (Stockroom never splits a confirmed
  line): what is left of it goes to the backorder. Sent with `"pack": true`, once by its reference like any scan,
  and kept on the device without the network.

```http
GET  /api/v1/scanner/work?warehouse=3
POST /api/v1/scanner/scans
     { "scans": [{ "clientId": "0d6c…", "picking": 42, "barcode": "8901234000011", "quantity": "3" }] }
  →  { "results": [{ "clientId": "0d6c…", "applied": true, "product": "Tea 500 g",
                      "line": { "id": 97, "done": "3", "quantity": "5" } }] }
POST /api/v1/scanner/pickings/42/validate   { "preview": true }   → what is missing
POST /api/v1/scanner/pickings/42/validate   {}                    → done, with its backorder
```

Everything is done as the person scanning: Stockroom's access and record rules apply.

### Batches and waves

A **batch** (*Stockroom › Batches and waves*) is several confirmed transfers of one warehouse and kind picked in
one walk. Transfers are put in a batch from their form (*Batch*) or by setting the field for a selection of the
list.

- **Start** gives each transfer a **tote**, in the order they are scheduled. A batch does not start empty, nor
  over a transfer that is not confirmed or is of another warehouse or kind.
- **The walk** on the Scanner is one stop per place and product (and lot), by the locations' *Walk order* then
  their name: `Shelf C-07 — Scanner crate — 5`, with `Tote 1: 2` and `Tote 2: 3`. Picked once from the shelf,
  sorted as it is picked.
- **A scan in a batch** counts on the first transfer, by tote, that still misses that product, and the answer
  says the tote (`Scanner crate → tote 2`). Once by its device reference, kept on the device without the
  network, like any scan.
- **Finish** shows first what will happen: each transfer with something picked is validated — what is short goes
  to **its own backorder** —; a transfer nobody picked **leaves the batch** and waits for another. Then the batch
  is done. Cancelling a batch frees its open transfers.
- The batch prints as a **picking list** with its totes.

A **wave** is a batch a **rule** makes (*Stockroom › Wave rules*, for Stockroom managers): the warehouse, the
kind, optionally the carrier, transfers scheduled within so many days, at most so many transfers and lines. The
oldest are taken first. A transfer whose stock is not all reserved is **left, and says so**; so is what is beyond
the size. A rule may make its waves by itself, every hour, as long as none of its waves is still open.

```http
POST /api/v1/scanner/waves/4/preview   → { "take": [{ "id": 61, "name": "TR/2026/00061", "lines": 3 }],
                                          "left": [{ "id": 64, "name": "TR/2026/00064",
                                                    "why": "Not everything is reserved: it waits for stock." }] }
POST /api/v1/scanner/waves/4/make      → the draft batch with what it took
GET  /api/v1/scanner/batches/9/walk    → the stops, with the totes
POST /api/v1/scanner/batches/9/scans   { "scans": [{ "clientId": "…", "barcode": "8901234000011" }] }
POST /api/v1/scanner/batches/9/done    { "preview": true }
```

### Moves, counts, lots and the camera

- **Move** (the button on the Scanner's first screen): scan the place it is in, the product (`3*` for three),
  the place it goes to. An internal transfer is made, confirmed and validated in one step, with *Scanner* as
  its source document. It is refused in words — and nothing is left behind — when a location's barcode is
  unknown, the place does not hold stock, both places are the same, or the place does not hold that much free
  to move. A product tracked by lot or serial number is moved from Stockroom's transfers, where the lot is
  chosen. A move needs the network; sent twice with the same reference it moves once.
- **Lots and serial numbers on receipts**: a receipt with tracked products shows a box for the lot or serial
  number that came in. A tracked product scanned without it is not counted (*give the lot it came in*). The
  lot is listed on the transfer and made when it is validated; a lot there already can also be scanned by its
  own label. A serial number is one unit, and is refused when it was listed or received before.
- **Counts under way** in the warehouse are listed on the first screen: opening one scans into Stockroom's
  count (`POST /api/v1/stockroom/counts/:id/scan`), each scan adding to what is counted.
- **The camera**: where the browser can read barcodes (`BarcodeDetector`: Chrome on Android, among others) every
  scan box has *Scan with the camera*. Elsewhere the button is not shown; a hardware scanner or the keyboard
  does the same.

```http
POST /api/v1/scanner/moves
     { "clientId": "7f3a…", "from": "LOC-C-07", "barcode": "8901234000011", "quantity": "2", "to": "LOC-C-08" }
  →  { "transfer": { "id": 88, "name": "TR/2026/00088" }, "product": "Scanner crate", "quantity": "2", … }
POST /api/v1/scanner/scans
     { "scans": [{ "clientId": "…", "picking": 42, "barcode": "8901234000042", "quantity": "6", "lot": "L-2026-12" }] }
```

## Commissions

*Commissions* (`@kosh/sale_commission`, RFC 0041) pays salespeople on what their orders brought in, with every
figure traceable to its invoices. It needs Sales and Accounting.

- **A plan** says what is paid for — the **untaxed amount** of invoices, or that amount at the **margin** of their
  order —, when it counts — when the invoice is **paid** in full (the default: commission follows money received),
  or when it is **invoiced** —, per **month** or **quarter**, and its **tiers**: from this much of the period's
  total (an amount, or a share of the salesperson's target), this rate. The rate of the tier reached applies to the
  whole period.
- **An assignment** gives a plan to a salesperson from a date, with their target.
- **A statement** is a salesperson's period, **made by the server** (`POST
  /api/v1/commissions/statements/compute { date? }`, for Commissions managers): one line per posted invoice of
  their orders that counts, with the day it counted, what it counts for and its commission; the period's total,
  the tier reached in words, the rate and the commission. A draft is made again each time, so an invoice paid
  since comes in; what was not counted in its own period is **caught up** by the next statement; an invoice is on
  one statement, ever.
- **Credit notes take commission back.** Of an invoice counted in the same statement, the credit note simply
  counts against it. Of an invoice an **earlier** statement paid, it takes back at the rate that statement paid —
  whatever the new period reaches — and does not lower the new period's tier (*Taken back*). Of an invoice not
  counted yet, it waits for it.
- **Nobody types a figure**: the lines, the totals and the rate are the system's. A statement is **approved**,
  then **marked paid**, by a Commissions manager who is **not its salesperson**; an approved statement no longer
  changes. A salesperson reads **their own** statements and lines.

Roles: **Salesperson** (own statements) and **Commissions manager** (plans, assignments, every statement).

### Paid through payroll

`@kosh/sale_commission_payroll` is installed by itself when Commissions and Payroll are:

- An **approved** statement becomes a **payroll input** of its salesperson's employee record, **once**, dated the
  day it was approved and under the plan's **Payroll input** code (`COMMISSION` unless the plan says otherwise).
  A salary rule pays it by reading `INPUT_` and the code:

  ```text
  code: COMMISSION    formula: INPUT_COMMISSION    condition: INPUT_COMMISSION != 0
  ```

  A negative statement — more taken back than earned — becomes a negative input.
- **Reopened** before it is paid, the statement takes its input back; approved again, it makes a new one.
- When the **payroll run** whose period holds the input's date, and which pays that person, is **approved**, the
  statement is **paid** by itself.
- A salesperson who is **not an employee** of the company gets no input: a Commissions manager marks the
  statement paid by hand, as without the bridge.

## Deferrals

`@kosh/account_deferral` is installed with Accounting. A line of a customer invoice or a vendor bill may say the
**period** it is for — *Period from* and *Period to* on the line: a year of support, a quarter of rent, twelve
months of insurance. Nothing else is asked.

- When the document is **posted**, the server makes the line's **schedule** (`account.deferral`, numbered
  `DEF/2026/00001`): the line's amount in the company's currency shared between the months of the period **by
  days**, to the cent, the last month taking what is left. Once per line.
- What is **still to come** on the document's date is moved, by one posted entry, from the line's revenue or
  expense account to the company's **deferred revenue** (a liability, `2400`) or **prepaid expenses** (an asset,
  `1400`) account, in the **Deferrals** journal (`DEF`). The accounts and the journal are made at first use and
  kept on the company (`deferredRevenueAccount`, `deferredExpenseAccount`, `deferralJournal`); months already
  over when the document is posted stay where the document booked them.
- Each **month** is recognised by a posted entry dated its last day, on the line's account and cost centre,
  **once**: every day by the server, and on demand by an Accounting manager —

  ```http
  POST /api/v1/accounting/deferrals/run
  { "date": "2027-03-31" }
  ```

  ```json
  { "date": "2027-03-31", "recognised": 4 }
  ```

- A month in a **locked period** is not posted: it waits and says why (*Waiting for*), and is recognised by the
  next run after the lock date moves.
- A **credit note** that reverses the document **stops** its schedules: what was still deferred goes back to the
  line's account in one entry on the credit note's date, and the months to come are dropped.

*Accounting › Deferrals* lists the schedules — the amount, what is recognised, what is still deferred, running,
recognised in full or stopped — with their months and entries; *Reporting › Deferred by month* is the pivot of
what each month recognises. Schedules and their months are the system's: nobody types or imports one.

## Cheques

`@kosh/account_cheque` is installed with Accounting. A cheque has a life, and the books follow it at each step.

- **Cheque books** (*Accounting › Configuration › Cheque books*) belong to a bank journal and run from a first number
  to a last one, printed with so many digits. An issued cheque takes the book's **lowest free leaf**, or the number
  typed if it is a free leaf of the book; a leaf is used once, also by a cancelled cheque. A finished book says so.
- **Issued cheques** (to a vendor): written as a draft with the partner, the amount and the bills they pay; *Issue*
  takes the leaf, writes the partner's name as the payee unless another was typed, and the server makes the
  **payment** in the book's bank journal, matched with the bills. Then *Handed over*, and *Cleared* when the bank
  has paid it.
- **Received cheques** (from a customer): the number printed on them, the bank they are drawn on, the invoices they
  pay; *Receive* makes the payment. A **deposit slip** (*Accounting › Cheques › Deposit slips*) collects cheques
  in hand for one bank journal; *Deposit* deposits each of them, and the slip prints with its total.
- **Post-dated cheques**: a cheque dated later is **held**. Its payment is made on its own date, by the daily run
  (or by an Accounting manager with `POST /api/v1/accounting/cheques/run` `{ "date": "2027-01-15" }`), never
  twice; a bank takes no cheque before its date, so it is not deposited before either.
- **Bounced or cancelled**, with the reason: the payment is unmatched from what it paid, **reversed** by a posted
  entry and matched with it, so the bills or invoices are owed again. A bounce is noted on each invoice's chatter.
- **Clearing from the bank statement**: a statement line of the bank journal proposes the cheques it may clear —
  the ones whose number it names and whose amount it has are *certain* —

  ```http
  GET /api/v1/accounting/cheques/proposals?line=41
  ```

  ```json
  { "line": 41, "proposals": [{ "cheque": 7, "number": "000501", "amount": "4000.00", "certain": true,
    "reasons": ["cheque 000501 in the label", "the same amount", "the same partner"] }] }
  ```

  `POST …/clear-line` `{ "line": 41, "cheque": 7 }` matches the line with the cheque's **own payment** — no second
  one is made — and clears the cheque on the line's date; `POST …/clear-statement` `{ "statement": 9 }` does that
  for every line with exactly one certain cheque. Both need the reconcile permission.

*Accounting › Cheques* holds the **register** — every cheque, where it stands, by day on the calendar, *Held
(post-dated)* and *Not cleared yet* as filters, exported as XLSX like any list —, the cheques issued and received,
and the deposit slips. Every cheque prints on the bank's leaf with the amount in words; the layout is placed in the
document designer for the bank's paper.

## Consolidation

`@kosh/account_consolidation` is installed with Accounting. A **consolidation** (*Accounting › Reporting ›
Consolidations*, for Accounting managers) names:

- the **reporting currency** and the **period**;
- its **companies**, each with the **share held** (the rest is the minority's), its **closing rate** and **average
  rate** to the reporting currency (reporting currency per unit of its own; not needed in the same currency), and
  the contacts it is **known as** in the other companies' books — left empty, the company's own *Known as*,
  declared once for the group (*Inter-company › Companies*);
- the **account mapping**: accounts are matched by code across the charts, and a code that differs is mapped to a
  group code, for one company or all.

**Compute** has the server write the figures from the companies' posted books — nothing is posted, and it can be
computed as often as needed:

- balance sheet accounts are taken at the period's end and translated at the **closing rate**; income and expenses
  over the period at the **average rate**; income and expenses of earlier periods (not closed into equity) are
  reported as *Results of earlier periods* (`EARLIER`), in equity;
- entries with a contact another company is known as are **inter-company**: eliminated on both sides. Each pair of
  companies' balances and transactions are set side by side under *Inter-company balances*, with what they do not
  agree by — an exchange difference, an invoice one side has not booked —;
- what translating at two rates leaves over is each company's **translation reserve**, in equity;
- the **minority's share** of each company's translated profit and net assets.

The **consolidated trial balance** (*Reporting › Consolidated trial balance*) is a pivot of group codes by company,
each figure opened into its rows — in the company's currency, the rate, translated, eliminated, consolidated —, and
exported as XLSX; the consolidation prints as a PDF with its figures and pairs. The posted lines behind a figure:

```http
GET /api/v1/accounting/consolidations/4/entries?company=2&code=GROUP-COST
```

```json
{ "consolidation": 4, "company": 2, "code": "GROUP-COST",
  "entries": [{ "move": "MISC/2026/00003", "date": "2026-01-15", "account": "6000", "partner": "Padma Traders",
                "label": "Purchase", "balance": "100.00" }] }
```

**Close** keeps the figures; a closed consolidation is not computed again. Computing and reading entries is for an
Administrator, or an Accounting manager allowed in **every** company of the consolidation — a company's books are
never shown through the group to someone not allowed in it. Equity is translated at the closing rate, so the
reserve comes from income and expenses alone.

## Journeys

`@kosh/marketing_journey` is installed with Campaigns (*Campaigns › Journeys*). A **journey** says who enters:

- **everyone on a mailing list, and whoever joins it** later;
- **everyone on a list when it starts**, once;
- **each contact an event is about**: a named event of any installed app (`sale.order.confirmed`,
  `helpdesk.ticket.solved`, …; `GET /api/v1/marketing/journeys/events` lists them) and the field of its record
  that names the contact (`partner` on most documents). Only events after the journey started count.

Its **steps** run in their order: **send** an email (subject and message, `{{name}}` and `{{first_name}}` filled
per person) or a text, **wait** so many days and hours, **tag** the contact, **end**. Campaigns managers start,
pause, resume and stop it.

- A person is in a journey **once**: a list journey knows them by their address, an event journey by their
  contact. Coming again is said on their record, not entered twice.
- The server moves people on **every minute** (`POST /api/v1/marketing/journeys/run` does it now, for Campaigns
  managers), a batch at a time under a lock; every move is on the participant's record with its time — entered,
  sent, waits until, tagged, ended, left and why.
- Each send step is a **campaign of its own**, made when the journey starts and marked as a journey's: Campaigns
  sends it, counts its opens and clicks, honours unsubscribes and bounces and credits orders, as for any campaign.
  Someone on the never-email list, unsubscribed, or without an address for the channel **leaves** at the step,
  with the reason.
- **Paused**, people wait where they are; **stopped**, they leave, nobody enters again, and the step campaigns
  finish once what was queued has gone out.

### Branches and the preview

- A **branch** step looks at an earlier send step's message: whether the person **opened** it, **clicked** one
  of its links, or **bought** since — a confirmed order credited to its campaign, which needs Sales and Campaigns'
  bridge (`marketing_sale`; a journey branching on it is refused at start without it). They have so many days:
  done, they go to *If so, go to* at once; still not done, they **wait at the branch** (looked at again every
  hour) until the days are over and go to *If not, go to*. Empty, either is the next step.
- Any step may say **Then go to**: how a branch's two ways meet again, or one ends early. Every jump leads to a
  later step of the same journey, so nobody goes round in circles.
- Each step on the journey's form says who is **there now**, who **reached** it, and of its message who
  **opened** and who **clicked**.
- **Preview a journey** (*Campaigns › Preview a journey*, or `GET /api/v1/marketing/journeys/:id/preview?days=30`)
  works out, sending nothing, what the journey would have done over the past days: who would have entered — the
  list's joins, or the event's occurrences and their contacts —, who would have been left out at its first
  message and why (the never-email list, no address, an event naming no contact), and for each branch how its
  message went on the journey's earlier sends.

## Social posts

`@kosh/marketing_social` is installed with Campaigns (*Campaigns › Social posts* and *Social accounts*).

- An **account** is a page or account on a network — a Facebook page, a LinkedIn page, X — or on the **test
  network**, which posts nowhere real. It names the id at the network and the **environment variable** that holds
  its token (`KOSH_SOCIAL_…`): the token itself is never stored.
- A **post** has its text, a link, a picture and the accounts it goes to. Campaigns users write posts; managers
  send them — **Post now**, or **Schedule** for a time (*Back to draft* takes back what waited).
- Each account gets a line, a **publication**, asked **once**: the server marks it *being sent* and commits before
  it asks the network, then writes what the network answered — posted with its id and address, or failed with the
  reason. A server that stops while asking leaves it *being sent*; after ten minutes it is called **unknown** — look
  at the account before retrying, it may be there. Failed and unknown lines are retried by a Campaigns manager
  (`POST /api/v1/marketing/social/publications/retry` `{ "ids": [12] }`).
- **Figures** — likes, comments and shares — are read back from the network when its adapter gives them
  (`POST /api/v1/marketing/social/posts/:id/figures`).
- Networks are **adapters** (`registerSocialAdapter`), as payment providers are. The test network is built in;
  Facebook, LinkedIn and X adapters come once certified on their developer accounts (RFC 0034 step 2) — until then
  an account of theirs says *No adapter for … on this server yet.* on its lines.

## Self-ordering

`@kosh/pos_self_order` is installed with Restaurant. A shop says whether its **guests order from their phones**
(*Guests order from their phones* on the shop): **off**, **the waiter confirms** — the guests' lines wait on the
tab until the waiter sends them —, or **straight to the kitchen**.

- Each **table** has a **code**: the floor's **QR sheet** (`GET /api/v1/counter/self-order/floors/:id/sheet`, for
  Counter managers) gives the tables without one their code and prints a QR code per table, to put on it. A
  manager **renews** a table's code when one walks away (`POST /api/v1/counter/self-order/keys`
  `{ "tables": [7], "renew": true }`); the old one stops working.
- The code opens the table's page without a sign-in (`/api/v1/public/self-order/:key/page`), in English or
  Bangla: the **menu** — the products on sale at the shop's prices, by category —, a stepper per dish with a note
  for the kitchen, and what the table has **ordered so far** and where it stands (waiting for the waiter, in the
  kitchen, ready, served).
- **Order** puts the lines on the table's **open tab** — the one the waiter sees on the floor plan —, opening one in
  the shop's open session when there is none (its cashier the waiter until one takes the table). The server prices
  every line again and refuses what is not on the menu, an empty order, more than 99 of a dish, a restaurant with
  no open session, and more orders a minute from one table than the shop allows. Each order carries a key from its
  page: sent twice — a double tap, a retry on a bad network —, it is taken once.
- Every guest order is on record (*Counter › Guest orders*); lines the guests ordered are marked so on the tab.

### Paying at the table

`@kosh/pos_self_order_payment` is installed with self-ordering and the Counter's payment providers. When the shop
has a payment method with a provider whose customers scan a code, the table's page shows what the tab **still
owes** and **Pay at the table**:

- the payment is made **in the tab's own session**, by that method, for what is owed, on the provider's page; the
  guest comes back to the table's page, which says the payment is with the waiter;
- once the provider confirms it — by its callback, or asked whenever the tab is read — it is **held for the tab**:
  nothing is owed at the table any more and a second payment is refused (as is one while another was started a
  moment ago);
- when the waiter pays the tab at the register, the register finds the held payment
  (`GET /api/v1/counter/tabs/:id/prepaid`) and adds it, confirmed, to the sale; the Counter proves it there — of
  the session, for the amount, for one sale — so it is counted **once**. Anything more the sale comes to (taxes
  on top of the menu's prices) is paid at the register as usual.

## The device bridge

`@kosh/device-bridge` is a small program for the till's computer: the register reaches the till's **receipt
printer**, **cash drawer** and **scale** through it, instead of a box to buy.

```sh
npx shutro-erp bridge --origin https://erp.example.com --printer tcp://192.168.1.50:9100 --drawer printer
npx shutro-erp bridge --origin http://localhost:5173 --simulate     # a printer, drawer and scale that are not there
```

- It listens on **127.0.0.1** only (port 8790 by default) and answers only the addresses given with `--origin`
  (default `KOSH_BASE_URL`) — the Shutro ERP the register is opened at.
- It shows a **pairing code** when it starts; typed once at a register, it gives that browser a token, and every
  request needs it. Five wrong codes lock pairing until the bridge is started again.
- `POST /print` `{ lines: [{ text, bold?, center? }], cut?, kick? }` prints a receipt in **ESC/POS** on a network
  receipt printer (raw TCP, port 9100), cuts it, and opens the drawer with it for a cash sale; `POST /drawer`
  opens the drawer on the printer's drawer port; `GET /weight` reads the scale — a stable weight in kilograms, or
  why there is none; `GET /status` names the devices.
- Every driver has a **simulated** twin. Real devices are certified with the kit (RFC 0034 step 2) on the scale,
  drawer and printer RFC 0041 §3 asks for; scales on a serial port wait for that, with a serial library.
- Paired registers are remembered as their tokens' SHA-256 hashes in `~/.shutro-erp/bridge-tokens.json`
  (`--tokens` to put it elsewhere): a till stays paired when the bridge starts again; *Unpair* forgets it.

**At the register.** *Device bridge* in the register's toolbar pairs this browser: the bridge's address
(`http://127.0.0.1:8790`) and the code it shows; the token stays in this browser. Then:

- receipts print on the roll — laid out by the server, `GET /api/v1/counter/orders/:id/receipt-lines?width=42`,
  42 characters on an 80 mm roll — by the button or by themselves (*Print the receipt: By itself*), the drawer
  opened with the receipt for a cash sale;
- the drawer opens for every sale, refund and cash in or out paid in cash, also when no receipt is printed;
- **F1** (*Weigh*) puts the scale's steady weight on the selected line; a moving scale is said in words;
- a shop whose receipt is a template of its own (a Mushak 6.3 receipt, `l10n_bd_pos`) prints that template through
  the browser, the drawer still opened through the bridge; text on the roll is ASCII until printers' code pages
  are certified.

Without a bridge, or when it does not answer, the register prints through the browser and weights are typed, as
before; what the bridge refused is said in the register.

## Inter-company

`@kosh/inter_company` (RFC 0043 step 1) makes the orders and invoices between companies of the same installation
once, on the other side, as a person of that company would.

1. *Inter-company › Companies* (Administrators): on each company, **Known as** lists the contacts that stand for it
   in the other companies' books — Padma Foods Ltd. in Padma Traders' contacts. The list belongs to the company
   (Accounting keeps it), so Consolidation eliminates the same contacts.
2. *Inter-company › Rules* (Inter-company managers, in their own company): the **sister company**, **what makes
   what** — a purchase order makes the sales order, a sales order makes the purchase order, or a customer invoice
   makes the vendor bill (a credit note its vendor credit note) —, the user of the
   sister company it is **made as** (its rights, record rules and price permissions apply; never an Administrator),
   **how the price is set** (the sender's price on each line, the sister's price list, or each product's cost plus a
   margin) and whether to **confirm what it makes**. A bill always takes the invoice's prices.
3. Confirm a purchase order to Padma Foods Ltd.: within seconds Padma Foods has a draft sales order to the contact
   it knows Padma Traders as, with the purchase order's number as the customer's reference and its own taxes.

- Each document makes its sister once: *Inter-company › Sister documents* lists every link — made, not made with the
  reason, or cancelled — and the source's chatter says what happened.
- A source cancelled cancels the made document while it is a draft; a confirmed one is left with a note.
- A document made by Inter-company makes nothing back, so two rules in opposite directions do not loop.
- **The two sides**: each link shows both documents' status and untaxed amount and whether they agree; Settings ›
  Data health finds an inter-company invoice whose bill was posted for another amount, or is gone.
- A document *not made* is tried again after its cause is fixed with
  `POST /api/v1/inter_company/links/:id/retry` (Inter-company managers), once however often it is asked.

### Deliveries between sister companies

With Stockroom, `@kosh/inter_company_stock` is proposed by the App manager. When the sister company validates its
delivery of an inter-company order, our receipt of the purchase order on the other side is proposed with it:

- **Delivered by the sister company** on the receipt lists what came — the product, the quantity, the lot or serial
  number with its expiry and the package it travelled in —, written once per delivery by the server.
- The receipt's lines get what was delivered as done (lines the sister sent nothing for receive nothing), the lots
  are made in our company with the sister's expiry, and each of the sister's packages becomes a package of ours whose
  *Shipped as* names it (`PACK/0000012 · Meghna Mills`). A package takes whole lines; what was not delivered goes to
  the backorder when the receipt is validated, as usual.
- What finds no line yet — the purchase order not confirmed, or a second delivery while the first receipt is open —
  waits, and is proposed on the next receipt of the order: when the order is confirmed, or when our receipt is
  validated and leaves its backorder.
- **Receiving more of a product than the sister delivered is refused** by the server when the receipt is validated,
  saying how much was delivered.

## Phone

`@kosh/voip` (RFC 0042 step 3) puts a phone line behind an adapter: calls are made by the server for the person who
clicks, and calls to the company's numbers show who is calling.

- **Lines** (*Phone › Lines*, Phone managers; people's phones in *Phone › Phone users*): the provider, the number in international form, the
  country code that local numbers are read with (`+880`: `01711…` is `+8801711…`), the person missed calls go to,
  and the people who take calls on it with their own phone. A person has one phone, on one line.
- **Call** appears beside every phone number — on lists and on forms, contacts, leads, employees, tickets — for
  people with a phone. It asks what the call is about; the provider rings the person's phone first, then the number.
  The dialog follows the call to its end and can hang up.
- **Incoming calls** show a card on every page to the line's people: the contact found by its number, their open
  quotations and orders, unpaid invoices and open tickets, and *Open the contact*.
- **The log**: an ended call is noted on the record it was made from, else on the contact; a missed incoming call
  becomes a *Call back* activity. *Phone › Calls* lists them with a pivot by person and day; the overview counts
  calls, missed calls and talk time this month.
- **The test line** (provider *Test line*) dials nothing: managers play what a line reports —
  `POST /api/v1/voip/test-line/events` with `{ events: [{ kind: 'incoming' | 'ringing' | 'answered' | 'ended' |
  'missed' | 'failed', externalId, from?, to?, duration? }] }` — and a number ending in `0000` cannot be reached.
  Real providers' webhooks arrive at `POST /api/v1/voip/webhooks/:provider` and count only when signed.
- **Providers** register a `VoipAdapter` (`registerVoipAdapter`); credentials come from the environment. Calls are
  never recorded.

### Twilio

A line with the provider *Twilio* calls through Twilio Voice (RFC 0042 step 4).

1. Set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` (the ones SMS uses) and `KOSH_API_URL`, the address Twilio
   reaches the API at over HTTPS (`https://erp.example.com`, or the API's own address behind a proxy).
2. Buy or port a voice number in Twilio and, under its *Voice configuration*, set *A call comes in* to
   **Webhook**, `https://erp.example.com/api/v1/voip/webhooks/twilio`, **HTTP POST**.
3. Make a line with that number and the provider *Twilio*, and give the people who take calls their phone on it.

- **Call** rings the person's own phone from the line's number; when they answer, Twilio dials the number, showing
  the line's number. If their phone does not answer, the call fails saying so.
- **Incoming calls** ring every phone of the line at once for 25 seconds, showing the caller's number; the first to
  answer takes the call. Nobody answering, or a line without phones, makes it a missed call with its *Call back*.
- Twilio's webhooks are taken only with a valid `X-Twilio-Signature`, computed over `KOSH_API_URL` and the path:
  the address set in Twilio and `KOSH_API_URL` must be the same.
- `pnpm certify twilio` runs the adapter's contract against Twilio with the account's test credentials
  (`KOSH_TWILIO_TEST_ACCOUNT_SID` / `KOSH_TWILIO_TEST_AUTH_TOKEN`) and records it; the webhooks are certified on a
  real call to a live number.
