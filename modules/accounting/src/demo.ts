/**
 * Demo data of Accounting (RFC 0008 §5.8): the Bangladesh chart when none is installed, posted customer invoices
 * and vendor bills with VAT, one invoice paid in full and one in part, so the aging, the trial balance and the
 * reconciliation page have something to show.
 */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { installChart, installedChart } from './chart.js';
import { followUp } from './followups.js';
import { registerPayment } from './payments.js';
import { importStatement } from './statements.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['account.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['account.user'] } as const;

type Line = { readonly product: string; readonly quantity: string; readonly price: string };
const INVOICES: readonly {
  readonly partner: string;
  readonly daysAgo: number;
  readonly ref: string;
  readonly lines: readonly Line[];
  readonly pay?: 'full' | 'half';
}[] = [
  {
    partner: 'Bengal Steel Ltd',
    daysAgo: 55,
    ref: 'BS-PO-2190',
    lines: [{ product: 'Steel beam IPE 200', quantity: '10', price: '85000' }],
    pay: 'half',
  },
  {
    partner: 'Acme Trading',
    daysAgo: 35,
    ref: 'Cement, March',
    lines: [{ product: 'Cement bag 50 kg', quantity: '300', price: '540' }],
    pay: 'full',
  },
  {
    partner: 'Meghna Electronics',
    daysAgo: 9,
    ref: 'Panels, hall B',
    lines: [
      { product: 'LED panel 40 W', quantity: '25', price: '2400' },
      { product: 'Installation hours', quantity: '8', price: '1500' },
    ],
  },
];
const BILLS: readonly { partner: string; daysAgo: number; ref: string; lines: readonly Line[] }[] =
  [
    {
      partner: 'Padma Cement',
      daysAgo: 28,
      ref: 'PC/2026/0417',
      lines: [{ product: 'Cement bag 50 kg', quantity: '150', price: '480' }],
    },
    {
      partner: 'Rajshahi Textiles',
      daysAgo: 6,
      ref: 'RT-1188',
      lines: [{ product: 'Copper cable 2.5 mm²', quantity: '500', price: '62' }],
    },
  ];

async function document(
  env: Env,
  context: DemoContext,
  kind: 'out_invoice' | 'in_invoice',
  journal: number,
  currency: number,
  doc: { partner: string; daysAgo: number; ref: string; lines: readonly Line[] },
): Promise<number> {
  const vat = await maybeIdByName(
    env,
    'account.tax',
    kind === 'out_invoice' ? 'VAT 15%' : 'VAT 15% (purchases)',
  );
  const lines = [];
  for (const l of doc.lines)
    lines.push({
      lineKind: 'product' as const,
      product: orm.asId(await idByName(env, 'product.product', l.product), 'product.product'),
      name: l.product,
      quantity: l.quantity,
      priceUnit: l.price,
      taxes: { set: vat === null ? [] : [orm.asId(vat, 'account.tax')] },
    });
  const created = await env.model('account.move').create([
    {
      kind,
      journal: orm.asId(journal, 'account.journal'),
      partner: orm.asId(await idByName(env, 'res.partner', doc.partner), 'res.partner'),
      currency: orm.asId(currency, 'res.currency'),
      date: context.date(-doc.daysAgo),
      ref: doc.ref,
      lines: { create: lines },
    },
  ]);
  await env.model('account.move').browse(created.ids).post();
  return created.ids[0] as number;
}

/**
 * The rest of the books, so every screen of Accounting has something in it: the company's bank account printed on
 * invoices, a dollar rate, an export fiscal position (VAT removed, sales to their own account), a rule that writes
 * bank charges off, a bank statement imported and reconciled — the customer's payment matched, the charge written
 * off by the rule —, and a payment reminder to the customer who is late.
 */
async function booksInDepth(env: Env, context: DemoContext, bank: number): Promise<void> {
  await env.model('res.bank.account').create([
    {
      bank: 'Sonali Bank PLC',
      branch: 'Motijheel Corporate',
      number: '0002-3301-0045',
      holder: 'Padma Traders',
      routing: '200274139',
      swift: 'BSONBDDH',
    } as never,
  ]);
  // The dollar, made by the system in this same transaction when no app made it yet.
  const usd = await env.asSuperuser({ reason: 'demo: the dollar' }, async (su) => {
    const found = await su.model('res.currency').search({ where: { name: 'USD' }, limit: 1 });
    const id = (found.ids[0] ??
      (await su.model('res.currency').create([{ name: 'USD' } as never])).ids[0]) as number;
    await su.flush();
    return id;
  });
  await env.model('res.currency.rate').create([
    { currency: usd, date: context.date(-30), rate: '0.008190' },
    { currency: usd, date: context.date(0), rate: '0.008180' },
  ] as never);
  const accounts = async (type: string) =>
    [
      ...(await (
        await env.model('account.account').search({ where: { type } as never, order: ['code'] })
      ).load(['code', 'name'])),
    ].map((a) => ({ id: a.id as number, name: String(a.name) }));
  const income = await accounts('income');
  const expenses = await accounts('expense');
  const vat = await maybeIdByName(env, 'account.tax', 'VAT 15%');
  const sales = income[0];
  const exportSales = income[1] ?? (await accounts('income_other'))[0];
  await env.model('account.fiscal.position').create([
    {
      name: 'Export (zero-rated)',
      autoApply: true,
      countries: 'IN,US,GB,DE,CN,AE',
      note: 'Zero-rated export: VAT 0% under the VAT and SD Act 2012, schedule 1.',
      ...(vat === null ? {} : { taxes: { create: [{ taxSrc: vat }] } }),
      ...(sales === undefined || exportSales === undefined || sales.id === exportSales.id
        ? {}
        : { accounts: { create: [{ accountSrc: sales.id, accountDest: exportSales.id }] } }),
    } as never,
  ]);
  const charges = expenses.find((a) => /bank|charge/i.test(a.name)) ?? expenses[0];
  if (charges !== undefined)
    await env.model('account.reconcile.rule').create([
      {
        name: 'Bank charges',
        journals: { set: [bank] },
        labelContains: 'charge',
        direction: 'out',
        amountMax: '2000',
        outcome: 'write_off',
        writeOffAccount: charges.id,
        writeOffLabel: 'Bank charges',
      } as never,
    ]);
  // The statement: what the bank says happened — the payments the demo registered, a charge, a deposit to place.
  const paid = [
    ...(await (
      await env
        .model('account.payment')
        .search({ where: { journal: bank } as never, order: ['date'] })
    ).load(['date', 'amount', 'memo'])),
  ];
  await importStatement(env, {
    journal: bank,
    name: 'Sonali Bank, this month',
    rows: [
      ...paid.map((p) => ({
        date: String(p.date).slice(0, 10),
        label: `Deposit — ${String(p.memo ?? 'customer payment')}`,
        amount: String((p.amount as { amount?: unknown })?.amount ?? p.amount),
        reference: String(p.memo ?? ''),
      })),
      {
        date: context.date(-3),
        label: 'Monthly service charge',
        amount: '-575.00',
        reference: 'SC-11',
      },
      { date: context.date(-1), label: 'Cash deposit, branch counter', amount: '18000.00' },
    ],
  });
  // The customer who is late reaches their follow-up level. Sending the reminder needs email or texts set up,
  // which a demo has not: the level stays to be sent from Accounting › Follow-ups.
  const late = await maybeIdByName(env, 'res.partner', 'Bengal Steel Ltd');
  if (late !== null)
    try {
      await followUp(env, late, { force: true });
    } catch {
      // No mail or texts configured: nothing sent.
    }
}

export async function accountingDemo(context: DemoContext): Promise<string> {
  const chart = await context.system('chart of accounts', async (raw) => {
    const env = raw as Env;
    // A localization (l10n_bd) installs its chart with the app; without one, the generic chart.
    if ((await installedChart(env)) !== null) return 'the installed chart';
    await installChart(env, 'generic');
    return 'the generic chart';
  });
  const journal = async (env: Env, code: string): Promise<number> => {
    const found = await env.model('account.journal').search({ where: { code }, limit: 1 });
    const id = found.ids[0];
    if (id === undefined) throw new Error(`Demo data: no journal ${code}.`);
    return id;
  };
  const currencyOf = async (env: Env): Promise<number> => {
    const [company] = await env
      .model('res.company')
      .browse([env.companyRef])
      .load({ currency: true });
    if (company === undefined) throw new Error('Demo data: no company.');
    return company.currency.id;
  };
  await context.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const inv = await journal(env, 'INV');
    const bank = await journal(env, 'BNK');
    const currency = await currencyOf(env);
    for (const doc of INVOICES) {
      const id = await document(env, context, 'out_invoice', inv, currency, doc);
      if (doc.pay === undefined) continue;
      const [move] = await env
        .model('account.move')
        .browse([orm.asId(id, 'account.move')])
        .load(['amountTotal']);
      const total = move?.amountTotal?.amount ?? orm.toDecimal(0);
      await registerPayment(env, {
        moves: [id],
        journal: bank,
        date: context.date(-doc.daysAgo + 12),
        amount: doc.pay === 'half' ? total.div(2).toFixed(2) : total.toFixed(2),
        memo: `${doc.ref} ${doc.pay === 'half' ? 'first half' : 'paid'}`,
      });
    }
  });
  await context.as(DINA, async (raw) => {
    const env = raw as Env;
    const bill = await journal(env, 'BILL');
    const currency = await currencyOf(env);
    for (const doc of BILLS) await document(env, context, 'in_invoice', bill, currency, doc);
    await booksInDepth(env, context, await journal(env, 'BNK'));
  });
  return `${chart}, ${INVOICES.length} invoices (2 paid in full or in part) and ${BILLS.length} bills, posted; a bank statement reconciled, a reconciliation rule, an export fiscal position, a payment reminder`;
}
