# Kosh RFCs

Design documents written before implementation. An RFC is implemented only after it is approved (status Accepted).

| #    | Title | Status |
| ---- | ----- | ------ |
| 0001 | [Module system & manifest](0001-module-system-and-manifest.md) | Accepted |
| 0002 | [Shutro integration & metadata-driven API generation](0002-shutro-integration-and-api-generation.md) | Accepted |
| 0003 | [Permission system](0003-permission-system.md) | Accepted, implemented |
| 0004 | [View definitions & shared search layer](0004-views-and-search.md) | Accepted, implemented |
| 0005 | [Reporting engine](0005-reporting-engine.md) | Accepted, implemented |
| 0006 | [Communication & notification architecture](0006-communication-and-notifications.md) | Accepted; parts 1–8 implemented (chatter, gateway, inbox, email, web push, SMS / WhatsApp, internal chat, inbound email, quiet hours / digests / fallbacks) |
| 0007 | [Frontend architecture & design system](0007-frontend-architecture.md) | Accepted, implemented |
| 0008 | [Default business apps & App manager](0008-business-apps-and-app-manager.md) | Accepted; steps 1–7 implemented (`kosh apps`, app host, Settings → Apps, Contacts / Products / Sales / Purchase / Accounting / Projects and the bridges, the default set, the apps' E2E catalogue) |
| 0009 | [Accounting](0009-accounting.md) | Accepted; steps 1–4 implemented (the ledger, documents and bridges, payments and reconciliation, reports and closing) |
| 0010 | [A modern, fast, friendly back-office](0010-modern-ux.md) | Phase A accepted (within RFC 0007); Phase B implemented; C: its three subsystems get RFCs of their own, 0011 first |
| 0011 | [Automation builder](0011-automation-builder.md) | Accepted, implemented (the engine, the API, the editor, webhooks, date and schedule triggers, rules shipped by modules, rules on any field) |
| 0012 | [Kosh Studio](0012-studio.md) | Accepted, implemented (the spec and generator, `kosh apps upgrade`, the API, Studio mode, approvals and rules, git proposals) |
| 0013 | [AI assistant](0013-ai-assistant.md) | Accepted, implemented (natural-language search, summaries, draft replies, forms from documents) |
| 0014 | [Data import](0014-data-import.md) | Accepted, implemented (the parsers and the import, keys, lines, skip errors, undo, background runs, saved mappings, templates, the screen) |
| 0015 | [Customer and vendor portal](0015-customer-portal.md) | Accepted, implemented (portal users and invitations, the internal-only guard, documents declared in manifests, the portal API with signatures, Sales / Accounting / Purchase / Projects in the portal, announcements, the portal app) |
| 0016 | [Country localizations (Bangladesh first)](0016-localizations.md) | Accepted; steps 1–4 implemented (several taxes per line, bank accounts and payment details, fiscal year start, amounts in words, lakh grouping; withholding at payment with certificates; the `localization` declaration and `l10n_bd`; the Mushak documents, registers and return; step 5 parts 1–3: tax components by place of supply, reverse charge, debit notes, `l10n_in`, GSTR-1 / 3B, e-invoicing and e-way bills with the fake provider) |
| 0017 | [Integrations platform](0017-integrations.md) | Accepted: API keys and service accounts, OAuth 2.0 apps, outbound and inbound webhooks, online payments |
| 0018 | [Workspace back-office](0018-workspace-ui.md) | Accepted, implemented |
| 0019 | [Settings](0019-settings.md) | Accepted, implemented |
| 0020 | [App settings](0020-app-settings.md) | Accepted; step 1 implemented (the declaration, the API, the per-app page; Sales, Purchase, Accounting) |
| 0021 | [Business apps, part 2](0021-business-apps-2.md) | Accepted; Focus, Agenda, Pipeline, Workforce and Hiring step 1 implemented; Stockroom, Production, Asset Care, Trade Finance and Event Hub complete; Sites step 1, `website_crm` and Counter steps 1–2 implemented |
| 0022 | [App depth and polish](0022-app-depth-and-polish.md) | Complete: tiles, overviews, widgets, guidance, columns and printing on the platform; a depth pass on every app; overviews per person and `requiredWhen` |
| 0024 | [Business apps, part 3](0024-business-apps-3.md) | Implemented (Spend and `expense_account`; Attendance; Payroll with `payroll_account` and `l10n_bd_payroll`; Helpdesk; cost centres, fixed assets and budgets; replenishment, routes, putaway, make to order and dropship; the Shop with couriers, stock, coupons and SEO; Documents and Sign) |
| 0025 | [Approvals: an app of its own](0025-approvals.md) | Accepted; steps 1–3 implemented (the engine: approvers, quorum, send back, withdraw; the app: inbox cards, bulk, my requests, history, the record's steps; deadlines with reminders and escalation, delegation, decisions from email) |
| 0023 | [The module standard](0023-module-standard.md) | Accepted; step 1 implemented (the checker in `pnpm lint` with waivers; search specs, archivable masters, chatter on every document, lists and forms) |
| 0026 | [Projects for programmes](0026-projects-programmes.md) | Complete: structure, plans with approvals and baselines, teams and workload, money and health, risks, change requests and the critical path |
| 0027 | [Approvals matrix](0027-approvals-matrix.md) | Complete: approvers by department and record, backups, reassignment, segments of companies, the Matrix page |
| 0028 | [The commercial core](0028-commercial-core.md) | Complete: price lists, credit control, invoicing by delivered and received quantity, deals to quotations, quotation templates and portal options |
| 0029 | [Accounting in depth](0029-accounting-depth.md) | Complete: bank statements and reconciliation rules, sending documents, payment follow-ups, fiscal positions and account determination |
| 0030 | [Products in depth](0030-products-in-depth.md) | Accepted: vendor prices, returns, landed costs, variants |
| 0031 | [Production in depth](0031-production-planning.md) | Accepted: explain popovers, formulas and packaging BOMs, plans, schedules and two-stage production, overheads |
| 0036 | [Tools on Shutro](0036-tools-on-shutro.md) | Accepted: step 1 done (the opening-balance kit from the command line with its proof); step 2 part 1 done (the kit on screen for Administrators, Undo until the first posting); step 2 part 2 done (the sealed and signed opening certificate, verified from the command line); step 3 done (`shutro-erp make model` and `make field`, as parts merged into the manifest, passing the standard); step 4 part 1 done (`make transition`: documents, proved running on a real server); step 4 part 2 done (make action, report, page, bridge, seed data, the model's test on `testInstallation`); step 5 done (`shutro-erp check data`: checks declared by the modules — books, documents, numbering, stock against its transfers and its value); step 6 part 1 done (duplicates found by declared keys, merged with every link moved, undone for 7 days); step 6 part 2 done (drafts pointing at archived records, each run recorded, a weekly run with a notification, the doctor's data line); step 6 part 3 done (Settings › Data health: checks, duplicates, merge and undo on screen); complete, generators that pass the module standard, data health with merging and repairs |
| 0043 | [Inter-company documents, packages, the shop floor and Planning](0043-group-floor-and-planning.md) | Accepted 2026-12-22: inter-company first, then packages, the shop floor, Planning |
