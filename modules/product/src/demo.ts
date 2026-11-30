/** Demo data of Products (RFC 0008 §5.8): construction goods, electronics and services, with Bangladesh VAT. */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['product.manager'] } as const;

const CATEGORIES = ['Construction', 'Electronics', 'Services'] as const;

const PRODUCTS = [
  {
    name: 'Steel beam IPE 200',
    category: 'Construction',
    uom: 'Units',
    list: '85000',
    cost: '70000',
  },
  { name: 'Rebar 12 mm', category: 'Construction', uom: 'kg', list: '95', cost: '80' },
  { name: 'Cement bag 50 kg', category: 'Construction', uom: 'Units', list: '550', cost: '480' },
  { name: 'LED panel 40 W', category: 'Electronics', uom: 'Units', list: '2400', cost: '1800' },
  { name: 'Copper cable 2.5 mm²', category: 'Electronics', uom: 'm', list: '85', cost: '62' },
  {
    name: 'Diesel generator 250 kVA',
    category: 'Electronics',
    uom: 'Units',
    list: '1450000',
    cost: '1200000',
  },
  {
    name: 'Installation hours',
    category: 'Services',
    uom: 'Hours',
    list: '1500',
    cost: '900',
    kind: 'service',
  },
  {
    name: 'Site audit',
    category: 'Services',
    uom: 'Days',
    list: '25000',
    cost: '12000',
    kind: 'service',
  },
  {
    name: 'Consulting day',
    category: 'Services',
    uom: 'Days',
    list: '40000',
    cost: '20000',
    kind: 'service',
  },
] as const;

export async function productDemo(context: DemoContext): Promise<string> {
  return context.as(DINA, async (raw) => {
    const env = raw as Env;
    const categories = await env
      .model('product.category')
      .create(CATEGORIES.map((name) => ({ name })));
    const category = new Map(CATEGORIES.map((name, i) => [name, categories.ids[i] as number]));
    // Purchases of construction goods are approved by Dina (Purchase's approvals by product category).
    await env
      .model('product.category')
      .browse([orm.asId(category.get('Construction') as number, 'product.category')])
      .write({ approvalUsers: { set: [env.userId] } } as never);
    // The VAT comes with the country's localization (l10n_bd); without one, products have no taxes.
    const vatSale = await maybeIdByName(env, 'account.tax', 'VAT 15%');
    const vatPurchase = await maybeIdByName(env, 'account.tax', 'VAT 15% (purchases)');
    const uoms = new Map<string, number>();
    for (const name of new Set(PRODUCTS.map((p) => p.uom)))
      uoms.set(name, await idByName(env, 'uom.uom', name));
    await env.model('product.product').create(
      PRODUCTS.map((p) => ({
        name: p.name,
        kind: ('kind' in p ? p.kind : 'goods') as 'goods' | 'service',
        category: orm.asId(category.get(p.category) as number, 'product.category'),
        uom: orm.asId(uoms.get(p.uom) as number, 'uom.uom'),
        listPrice: p.list,
        standardPrice: p.cost,
        taxes: { set: vatSale === null ? [] : [orm.asId(vatSale, 'account.tax')] },
        purchaseTaxes: { set: vatPurchase === null ? [] : [orm.asId(vatPurchase, 'account.tax')] },
      })),
    );
    // Product groups: the families a company reports and buys by, one inside another.
    const [materials] = (
      await env.model('product.group').create([{ name: 'Building materials', code: 'BM' } as never])
    ).ids;
    const [binding] = (
      await env
        .model('product.group')
        .create([{ name: 'Binding materials', code: 'BM-BIND', parent: materials } as never])
    ).ids;
    const cement = await maybeIdByName(env, 'product.product', 'Cement bag 50 kg');
    if (cement !== null)
      await env
        .model('product.product')
        .browse([cement])
        .write({ group: binding } as never);
    // Variants: a helmet in three sizes and two colours, the large blue one not made.
    const attributes = await env.model('product.attribute').create([
      {
        name: 'Size',
        display: 'radio',
        values: {
          create: [
            { name: 'Small', sequence: 1 },
            { name: 'Medium', sequence: 2 },
            { name: 'Large', sequence: 3, extraPrice: '50' },
          ],
        },
      },
      {
        name: 'Colour',
        display: 'swatch',
        values: {
          create: [
            { name: 'White', color: '#FFFFFF', sequence: 1 },
            { name: 'Blue', color: '#1D4ED8', sequence: 2 },
          ],
        },
      },
    ] as never);
    const valuesOf = async (attribute: number) =>
      new Map(
        [
          ...(await (
            await env.model('product.attribute.value').search({ where: { attribute } as never })
          ).load(['name'])),
        ].map((v) => [String(v.name), v.id as number]),
      );
    const [sizeId, colourId] = attributes.ids as readonly number[];
    const sizes = await valuesOf(sizeId as number);
    const colours = await valuesOf(colourId as number);
    const helmet = await env.model('product.template').create([
      {
        name: 'Safety helmet',
        kind: 'goods',
        category: orm.asId(category.get('Construction') as number, 'product.category'),
        uom: orm.asId(uoms.get('Units') ?? (await idByName(env, 'uom.uom', 'Units')), 'uom.uom'),
        listPrice: '650',
        standardPrice: '420',
        taxes: { set: vatSale === null ? [] : [orm.asId(vatSale, 'account.tax')] },
        purchaseTaxes: { set: vatPurchase === null ? [] : [orm.asId(vatPurchase, 'account.tax')] },
        lines: {
          create: [
            { attribute: sizeId, sequence: 1, values: { set: [...sizes.values()] } },
            { attribute: colourId, sequence: 2, values: { set: [...colours.values()] } },
          ],
        },
        exclusions: {
          create: [
            {
              values: { set: [sizes.get('Large'), colours.get('Blue')] },
              note: 'Not made in large blue.',
            },
          ],
        },
      } as never,
    ]);
    await env.model('product.template').browse(helmet.ids).generate();
    // A price list for trade customers: by category, by quantity, by product.
    await env.model('product.pricelist').create([
      {
        name: 'Wholesale',
        note: 'Contractors and resellers buying by the truckload.',
        rules: {
          create: [
            {
              sequence: 1,
              appliesTo: 'product',
              ...(cement === null ? {} : { product: cement }),
              minQuantity: '100',
              compute: 'fixed',
              fixedPrice: '515',
            },
            {
              sequence: 5,
              appliesTo: 'category',
              category: orm.asId(category.get('Construction') as number, 'product.category'),
              minQuantity: '10',
              compute: 'discount',
              discount: '5',
            },
            { sequence: 10, appliesTo: 'all', compute: 'discount', discount: '2' },
          ],
        },
      } as never,
    ]);
    return `${CATEGORIES.length} categories and ${PRODUCTS.length} products; product groups, a helmet in five variants, a wholesale price list`;
  });
}
