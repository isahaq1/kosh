/**
 * Demo data of the procurement chain (RFC 0032 §3.4, RFC 0030 §3.1): vendor prices with a price break and a
 * preferred vendor; Rahim's purchase requests — one approved and made into requests for quotation, one approved and
 * asked of three vendors whose quotations, technical comparison and comparative statement end in two orders, one
 * waiting for approval —; a blanket agreement with an order drawing on it and a framework contract; a service
 * order with its work accepted; vendor requests approved, waiting and drafted; an RFQ sent and awaiting answers.
 */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { decide, requestsOf } from '@kosh/permissions';
import type { Env } from './.kosh/bindings.js';

const KARIM = { login: 'karim', name: 'Karim Chowdhury', groups: ['purchase.user'] } as const;
const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['purchase.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['purchase.requester'] } as const;

type ApprovalEnv = Parameters<typeof decide>[0];
type Item = { readonly product: string; readonly quantity: string };

/** The product's id and unit, by name. */
async function productOf(env: Env, name: string): Promise<{ id: number; uom: number | null }> {
  const id = await idByName(env, 'product.product', name);
  const [p] = await env
    .model('product.product')
    .browse([id as never])
    .load({ uom: true });
  return { id, uom: (p?.uom?.id as number | undefined) ?? null };
}

const partner = (env: Env, name: string) => idByName(env, 'res.partner', name);

/** Every pending approval of a record decided by Dina, level after level. */
async function approveAll(context: DemoContext, model: string, id: number, comment: string) {
  await context.as(DINA, async (raw) => {
    const env = raw as ApprovalEnv;
    for (const r of await requestsOf(env, model, id))
      if (r.state === 'pending') await decide(env, r.id, 'approve', comment);
  });
}

export async function procurementDemo(context: DemoContext): Promise<string> {
  // Vendor prices: who sells what, from which quantity, how fast; Padma Cement preferred for cement.
  const prices = await context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const rows = [
      {
        vendor: 'Padma Cement',
        product: 'Cement bag 50 kg',
        price: '475',
        minQuantity: '0',
        leadDays: 3,
        preferred: true,
        vendorCode: 'PC-OPC-50',
      },
      {
        vendor: 'Padma Cement',
        product: 'Cement bag 50 kg',
        price: '462',
        minQuantity: '500',
        leadDays: 5,
        preferred: true,
        vendorCode: 'PC-OPC-50',
      },
      {
        vendor: 'Bengal Steel Ltd',
        product: 'Rebar 12 mm',
        price: '78',
        minQuantity: '0',
        leadDays: 5,
        preferred: false,
        vendorCode: 'BSL-B500-12',
      },
      {
        vendor: 'Meghna Electronics',
        product: 'Copper cable 2.5 mm²',
        price: '60',
        minQuantity: '0',
        leadDays: 4,
        preferred: false,
        vendorCode: 'ME-CU-2.5',
      },
      {
        vendor: 'Rajshahi Textiles',
        product: 'Copper cable 2.5 mm²',
        price: '62',
        minQuantity: '0',
        leadDays: 2,
        preferred: false,
        vendorCode: null,
      },
      {
        vendor: 'Meghna Electronics',
        product: 'LED panel 40 W',
        price: '1750',
        minQuantity: '0',
        leadDays: 7,
        preferred: false,
        vendorCode: 'ME-LED-40',
      },
    ];
    for (const r of rows)
      await env.model('product.vendor.price').create([
        {
          vendor: await partner(env, r.vendor),
          product: (await productOf(env, r.product)).id,
          price: r.price,
          minQuantity: r.minQuantity,
          leadDays: r.leadDays,
          preferred: r.preferred,
          vendorCode: r.vendorCode,
          dateFrom: context.date(-90),
          dateTo: context.date(275),
        } as never,
      ]);
    return rows.length;
  });

  // Rahim's purchase requests.
  const request = async (values: {
    purpose: string;
    priority: string;
    neededIn: number;
    vendor?: string;
    items: readonly Item[];
  }): Promise<number> => {
    // Names are looked up by the buyer: a requester reads neither contacts nor the catalogue's list.
    const { products, vendor } = await context.as(KARIM, async (raw) => {
      const env = raw as Env;
      const found = [];
      for (const i of values.items) found.push(await productOf(env, i.product));
      return {
        products: found,
        vendor: values.vendor === undefined ? null : await partner(env, values.vendor),
      };
    });
    return context.as(RAHIM, async (raw) => {
      const env = raw as Env;
      const lines = [];
      for (const [i, item] of values.items.entries()) {
        const p = products[i] as { id: number; uom: number | null };
        lines.push({
          product: p.id,
          uom: p.uom,
          name: item.product,
          quantity: item.quantity,
          dateRequired: context.date(values.neededIn),
        });
      }
      const made = await env.model('purchase.request').create([
        {
          purpose: values.purpose,
          priority: values.priority,
          dateRequired: context.date(values.neededIn),
          vendor,
          lines: { create: lines },
        } as never,
      ]);
      await env.model('purchase.request').browse(made.ids).submit();
      return made.ids[0] as number;
    });
  };

  // 1. Approved, assigned to Karim, made into RFQs: cement from Padma Cement, rebar from Bengal Steel (vendor prices).
  const warehouse = await request({
    purpose: 'Cement and rebar for the Gazipur warehouse extension',
    priority: 'high',
    neededIn: 21,
    vendor: 'Padma Cement',
    items: [
      { product: 'Cement bag 50 kg', quantity: '300' },
      { product: 'Rebar 12 mm', quantity: '1500' },
    ],
  });
  await approveAll(context, 'purchase.request', warehouse, 'Needed before the monsoon');
  // 2. Approved and asked of several vendors.
  const fitOut = await request({
    purpose: 'Cabling and lighting for the Chattogram office fit-out',
    priority: 'normal',
    neededIn: 30,
    items: [
      { product: 'Copper cable 2.5 mm²', quantity: '1200' },
      { product: 'LED panel 40 W', quantity: '40' },
    ],
  });
  await approveAll(context, 'purchase.request', fitOut, 'Within the fit-out budget');
  // 3. Still waiting for Dina.
  const beams =
    (await context.as(KARIM, async (raw) =>
      maybeIdByName(raw, 'product.product', 'Steel beam IPE 200'),
    )) === null
      ? null
      : await request({
          purpose: 'Steel beams for the mezzanine floor in Tongi',
          priority: 'urgent',
          neededIn: 10,
          items: [{ product: 'Steel beam IPE 200', quantity: '24' }],
        });

  const tenderId = await context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const karim = env.userId;
    // The buyer takes both approved requests.
    for (const id of [warehouse, fitOut]) {
      const lines = await env
        .model('purchase.request.line')
        .search({ where: { request: id as never } });
      await lines.write({ buyers: { set: [karim] } } as never);
    }
    await env
      .model('purchase.request')
      .browse([warehouse as never])
      .rfq();
    await env
      .model('purchase.request')
      .browse([fitOut as never])
      .tender();
    await env.flush();
    const [tender] = await (
      await env.model('purchase.tender').search({ where: { request: fitOut as never }, limit: 1 })
    ).load({});
    if (tender === undefined) throw new Error('Demo data: no RFQ from the fit-out request.');
    const vendors = [
      await partner(env, 'Meghna Electronics'),
      await partner(env, 'Dhaka Power Services'),
      await partner(env, 'Rajshahi Textiles'),
    ];
    await env
      .model('purchase.tender')
      .browse([tender.id])
      .write({
        vendors: { set: vendors },
        deadline: context.date(5),
        dateDelivery: context.date(25),
        technical: true,
        paymentTerms: '30 days after delivery',
        note: 'Cable to BDS IEC 60227; LED panels with a 3-year warranty. Delivered to Agrabad, Chattogram.',
      } as never);
    await env.model('purchase.tender').browse([tender.id]).send();
    await env.flush();
    return tender.id as number;
  });

  // The quotations, typed by the buyer for the vendors: Meghna and Dhaka Power submit, Rajshahi saves a draft.
  await context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const quotes: Record<
      string,
      { cable: string; led: string; submit: boolean; days: number; advance: string }
    > = {
      'Meghna Electronics': { cable: '60', led: '1780', submit: true, days: 18, advance: '10' },
      'Dhaka Power Services': { cable: '63', led: '1720', submit: true, days: 22, advance: '0' },
      'Rajshahi Textiles': { cable: '61', led: '1850', submit: false, days: 28, advance: '20' },
    };
    const responses = await (
      await env.model('purchase.tender.response').search({ where: { tender: tenderId as never } })
    ).load({ vendor: true, lines: { product: true } });
    for (const r of responses) {
      const q = quotes[r.vendor.name];
      if (q === undefined) continue;
      for (const l of r.lines)
        await env
          .model('purchase.tender.response.line')
          .browse([l.id])
          .write({ priceUnit: l.product.name === 'LED panel 40 W' ? q.led : q.cable } as never);
      await env
        .model('purchase.tender.response')
        .browse([r.id])
        .write({
          dateDelivery: context.date(q.days),
          advancePercent: q.advance,
          remark: q.submit
            ? 'Prices hold for 30 days.'
            : 'Waiting for our supplier’s confirmation.',
        } as never);
      const one = env.model('purchase.tender.response').browse([r.id]);
      if (q.submit) await one.submit();
      else await one.quote();
    }
  });

  // The technical comparison: Karim scores, Dina approves, Karim confirms (the ranks go onto the responses).
  const technical = await context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const made = await env
      .model('purchase.technical.comparison')
      .create([
        { tender: tenderId, kind: 'simple', remarks: 'Both meet the cable standard.' } as never,
      ]);
    const tc = env.model('purchase.technical.comparison').browse(made.ids);
    await tc.fill();
    await env.flush();
    const [c] = await tc.load({ lines: { response: { vendor: true } } });
    for (const l of c?.lines ?? []) {
      const meghna = l.response.vendor.name === 'Meghna Electronics';
      await env
        .model('purchase.technical.comparison.line')
        .browse([l.id])
        .write({
          score: meghna ? '86' : '78',
          note: meghna ? 'Warranty 3 years, local stock' : 'Warranty 2 years, imported panels',
        } as never);
    }
    await tc.submit();
    return made.ids[0] as number;
  });
  await context.as(DINA, async (raw) => {
    await (raw as Env)
      .model('purchase.technical.comparison')
      .browse([technical as never])
      .approve();
  });
  await context.as(KARIM, async (raw) => {
    await (raw as Env)
      .model('purchase.technical.comparison')
      .browse([technical as never])
      .confirm();
  });

  // The comparative statement: cable negotiated down with Meghna, LED panels from Dhaka Power — two vendors.
  const comparison = await context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const made = await env.model('purchase.comparison').create([
      {
        tender: tenderId,
        multiVendor: true,
        expiryDate: context.date(30),
        note: 'Cable from Meghna after two rounds; LED panels from Dhaka Power, the lowest.',
      } as never,
    ]);
    const cs = env.model('purchase.comparison').browse(made.ids);
    await cs.fill();
    await env
      .model('purchase.tender')
      .browse([tenderId as never])
      .compare();
    await env.flush();
    const [c] = await cs.load({
      lines: { tenderLine: { product: true }, response: { vendor: true } },
    });
    for (const l of c?.lines ?? []) {
      const vendor = l.response.vendor.name;
      const product = l.tenderLine.product.name;
      if (vendor === 'Meghna Electronics' && product === 'Copper cable 2.5 mm²')
        await env
          .model('purchase.comparison.line')
          .browse([l.id])
          .write({ nego1: '58', nego2: '57', finalPrice: '57', selected: true } as never);
      if (vendor === 'Dhaka Power Services' && product === 'LED panel 40 W')
        await env
          .model('purchase.comparison.line')
          .browse([l.id])
          .write({ selected: true } as never);
    }
    await cs.submit();
    return made.ids[0] as number;
  });
  await approveAll(context, 'purchase.comparison', comparison, 'Lowest after negotiation');
  await context.as(KARIM, async (raw) => {
    await (raw as Env)
      .model('purchase.comparison')
      .browse([comparison as never])
      .confirm();
  });

  // Agreements, a service order with its work accepted, an RFQ still out with vendors.
  await context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const [company] = await env
      .model('res.company')
      .browse([env.companyRef])
      .load({ currency: true });
    if (company === undefined) throw new Error('Demo data: no company.');
    const currency = company.currency.id;
    const cement = await productOf(env, 'Cement bag 50 kg');
    const led = await productOf(env, 'LED panel 40 W');
    const padma = await partner(env, 'Padma Cement');
    const blanket = await env.model('purchase.agreement').create([
      {
        vendor: padma,
        kind: 'blanket',
        reference: 'PC/BO/2026-11',
        dateStart: context.date(-30),
        dateEnd: context.date(335),
        currency,
        note: 'Called off in lots of at least 100 bags; delivered to site within 3 days.',
        lines: {
          create: [
            {
              product: cement.id,
              uom: cement.uom,
              name: 'Cement bag 50 kg',
              quantity: '2000',
              priceUnit: '470',
            },
          ],
        },
      } as never,
    ]);
    await env.model('purchase.agreement').browse(blanket.ids).confirm();
    const framework = await env.model('purchase.agreement').create([
      {
        vendor: await partner(env, 'Meghna Electronics'),
        kind: 'contract',
        reference: 'ME/FC/2026',
        dateStart: context.date(-10),
        dateEnd: context.date(355),
        currency,
        note: 'Prices fixed for a year; quantities as ordered.',
        lines: {
          create: [{ product: led.id, uom: led.uom, name: 'LED panel 40 W', priceUnit: '1700' }],
        },
      } as never,
    ]);
    await env.model('purchase.agreement').browse(framework.ids).confirm();
    // A call-off on the blanket order: priced by it.
    const callOff = await env.model('purchase.order').create([
      {
        partner: padma,
        currency,
        agreement: blanket.ids[0],
        datePlanned: context.date(3),
        lines: {
          create: [
            {
              product: cement.id,
              name: 'Cement bag 50 kg',
              quantity: '150',
              datePlanned: context.date(3),
            },
          ],
        },
      } as never,
    ]);
    const order = env.model('purchase.order').browse(callOff.ids);
    await order.submit();
    await order.confirm();

    // Installation work by Dhaka Power Services: 40 hours ordered, 24 accepted so far.
    const hours = await productOf(env, 'Installation hours');
    const dps = await partner(env, 'Dhaka Power Services');
    const service = await env.model('purchase.order').create([
      {
        partner: dps,
        currency,
        poType: 'service',
        dateOrder: context.date(-12),
        lines: {
          create: [
            {
              product: hours.id,
              name: 'Electrical installation, Gazipur warehouse',
              quantity: '40',
              datePlanned: context.date(-5),
            },
          ],
        },
      } as never,
    ]);
    const so = env.model('purchase.order').browse(service.ids);
    await so.submit();
    await so.confirm();
    await env.flush();
    const wa = await env.model('purchase.work.acceptance').create([
      {
        order: service.ids[0],
        vendor: dps,
        currency,
        invoiceReference: 'DPS-INV-2611',
        dueDate: context.date(15),
        note: 'Wiring of bays 1–3 checked by the site engineer.',
      } as never,
    ]);
    const acceptance = env.model('purchase.work.acceptance').browse(wa.ids);
    await acceptance.fill();
    await env.flush();
    const lines = await env
      .model('purchase.work.acceptance.line')
      .search({ where: { acceptance: wa.ids[0] as never } });
    await lines.write({ quantity: '24' } as never);
    await acceptance.accept();

    // An RFQ out with two vendors, answers due within the week.
    const beam = await maybeIdByName(env, 'product.product', 'Steel beam IPE 200');
    const rebar = await productOf(env, 'Rebar 12 mm');
    const out = await env.model('purchase.tender').create([
      {
        topic: 'Structural steel for the Tongi mezzanine',
        deadline: context.date(6),
        dateDelivery: context.date(30),
        currency,
        paymentTerms: '50% advance, 50% on delivery',
        vendors: {
          set: [await partner(env, 'Bengal Steel Ltd'), await partner(env, 'Acme Trading')],
        },
        lines: {
          create: [
            ...(beam === null
              ? []
              : [{ product: beam, name: 'Steel beam IPE 200', quantity: '24' }]),
            { product: rebar.id, uom: rebar.uom, name: 'Rebar 12 mm', quantity: '3000' },
          ],
        },
      } as never,
    ]);
    await env.model('purchase.tender').browse(out.ids).send();
  });

  // Vendor requests: one approved (the contact is made), one waiting, one drafted.
  const vendorRequests = [
    {
      name: 'Meghna Engineering Works',
      kind: 'contractor',
      street: 'Plot 14, BSCIC Industrial Estate',
      city: 'Narayanganj',
      tradeLicense: 'TL-NG-2026-0412',
      proprietorName: 'Hasan Mahmud',
      proprietorMobile: '+880 1711 204512',
      email: 'works@meghnaeng.example',
      submit: true,
      approve: true,
    },
    {
      name: 'Karnaphuli Logistics',
      kind: 'service',
      street: 'Sadarghat Road',
      city: 'Chattogram',
      tradeLicense: 'TL-CTG-2026-1187',
      proprietorName: 'Shirin Akter',
      proprietorMobile: '+880 1819 330771',
      email: 'ops@karnaphuli.example',
      submit: true,
      approve: false,
    },
    {
      name: 'Sundarban Packaging',
      kind: 'vendor',
      street: 'Khan Jahan Ali Road',
      city: 'Khulna',
      tradeLicense: null,
      proprietorName: 'Abdul Kader',
      proprietorMobile: '+880 1912 448210',
      email: null,
      submit: false,
      approve: false,
    },
  ] as const;
  for (const v of vendorRequests) {
    const id = await context.as(RAHIM, async (raw) => {
      const env = raw as Env;
      const { submit: _submit, approve: _approve, ...values } = v;
      const made = await env
        .model('purchase.vendor.request')
        .create([{ ...values, country: 'BD' } as never]);
      if (v.submit) await env.model('purchase.vendor.request').browse(made.ids).submit();
      return made.ids[0] as number;
    });
    if (v.approve) await approveAll(context, 'purchase.vendor.request', id, 'Documents checked');
  }

  return (
    `${prices} vendor prices, ${beams === null ? 2 : 3} purchase requests (RFQs made, a comparative statement ` +
    'confirmed into 2 orders after a technical comparison, one waiting), 2 agreements, a work acceptance, ' +
    '3 vendor requests and an RFQ awaiting answers'
  );
}
