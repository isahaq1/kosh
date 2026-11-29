# Custom modules

A **custom module** is your company's own app or change, kept in `custom_modules/` beside the business apps in
`modules/`. It is built exactly like them — the same manifest, the same models, the same standard — and it is
never mixed with them, so the framework and its apps can be upgraded without touching your code.

The worked example is **Visitor management** (`custom_modules/visitor`): gate passes registered at reception,
approved by the host, checked in and out at the gate, who is inside now, blocked visitors kept out. Read it next
to this page.

## Where things go

```
custom_modules/
  visitor/
    package.json          # "@custom/visitor", depends on the @kosh packages it uses
    tsconfig.json         # as any module's
    tsconfig.build.json
    src/
      module.ts           # the data layer: models, fields, rules, steps, groups, permissions, sequences
      index.ts            # the manifest: app, menus, access levels, events, print, import, overview, views
      demo.ts             # demo data (hooks.demo)
      i18n/bn.ts          # Bangla, filled by `pnpm i18n:extract`
      .kosh/              # typed views of the models, written by `pnpm generate:models` (do not edit)
    test/
      visitor.integration.test.ts
```

- **Name** the package `@custom/<name>` and the module `<name>` (lower case, one word or with `_`).
- **Boundaries** (checked by `pnpm lint`): a custom module may use the framework (`packages/`) and any business
  app (`modules/`); neither of them may ever import a custom module.
- **Never edit a business app** to change it. Extend it from your module:
  - a field on another app's model: `extendModel('res.partner', { fields: { … } })`;
  - a screen: `viewExtensions` with `append`, `insertAfter`, `replace` operations on its view;
  - behaviour: override its hook methods (`extendModel(…, { overrides: { … } })`), or listen to its events
    (`context.shutro.subscribe('<topic>', …)`);
  - something that connects two apps: a bridge module, installed when both are.

## Where the business logic goes

| What the rule does | Use | In the example |
|---|---|---|
| A value worked out from others | a computed field (`compute`) | `minutesInside` from check-in and check-out |
| Something that must always hold | a constraint (`check`) | a blocked visitor has a reason; inside once at a time |
| A unique value | a SQL constraint (`sqlConstraints: { unique }`) | — |
| A document's steps and their conditions | the state's transitions with `guard`, `before`, `after` | only the host approves; checked in on the day, with a badge |
| A step only some may take | a permission (`definePermission`) checked in the guard or `requires` | `visitor.decide`: a manager decides any visit |
| Who sees which records | record rules | a host sees only their own visitors |
| Who may change a field | `groups: { write: [...] }` on the field | only a manager blocks a visitor |
| Fields only the server writes | `groups: { write: ['base.admin'] }`, written in `asSuperuser` | `checkedInAt`, `checkedOutAt` |
| What other modules may react to | named events (`emitting`) and hook methods (`method`) | `visitor.visit.arrived`, `arrived()` |
| Heavy work | a background job, in batches | — |
| An approval by amount, a "when X do Y" a business user should own | the Approvals and Automation apps, no code | — |

The server is the authority: a React page shows and asks, it never decides. Money is always `Decimal`.

## Making one

```bash
# 1. The folder, the package and the files (copy custom_modules/visitor, or generate in a project):
npx shutro-erp module create library            # in a project made by `shutro-erp init`
npx shutro-erp make model library book --fields "title:char! isbn:char price:decimal"
npx shutro-erp make transition library.book lend --from available --to lent

# 2. In this repository: link the packages (pnpm lint, test, typecheck and build do it first by themselves;
#    custom_modules/ is outside the pnpm workspace, so the lockfile never changes for it), type the models,
#    extract the labels.
pnpm custom:link
pnpm generate:models
pnpm i18n:extract && npx biome format --write custom_modules/*/src/i18n   # then translate the empty entries

# 3. Build: the demo and the E2E servers pick up every built module in custom_modules/ by themselves and install
#    it (an installation lists it in its src/modules.ts). A module not built stops the server, saying so.
pnpm build
npx shutro-erp apps install visitor   # in an installation
```

Installing a module gives nobody access: give people its roles in *Settings › Roles & permissions*.

## Before it is done

- `pnpm check:modules` — the module standard (RFC 0023): search, lists and forms for every model, a chatter, a
  print template and a named event for every document, an import template for every master and document, help on
  every state and selection, an overview and demo data for the app, Bangla for every label.
- `pnpm lint`, `pnpm typecheck`.
- `npx vitest run custom_modules/<name>` — the tests on a real PostgreSQL: the steps in their turn, the refusals
  with their reasons, and **someone without the role refused by the server**.
- The screens in light and dark mode, in English and Bangla, at desktop and phone widths.
