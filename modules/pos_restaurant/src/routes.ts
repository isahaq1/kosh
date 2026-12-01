/**
 * The Restaurant's routes (RFC 0038 step 9): tables and their tabs, lines by course sent to the kitchen once, the
 * kitchen's screen. Tabs and lines are written here, as the system, after the checks that make them the
 * restaurant's: a tab is opened in the person's own open session at the table's shop; a line sent to the kitchen is
 * changed or taken off only with a manager's approval for a void (the till's approvals, used once).
 *
 * - `GET  /api/v1/counter/floors?shop=`                 floors, tables and each table's open tab
 * - `POST /api/v1/counter/tabs`                         `{ table, guests }`: a tab opened
 * - `GET  /api/v1/counter/tabs/:id`                     the tab with its lines
 * - `POST /api/v1/counter/tabs/:id/lines`               `{ product, quantity?, course?, note? }`: a line added
 * - `PATCH  /api/v1/counter/tabs/:id/lines/:line`       `{ quantity?, course?, note?, approval? }`
 * - `DELETE /api/v1/counter/tabs/:id/lines/:line`       `?approval=`: taken off
 * - `POST /api/v1/counter/tabs/:id/send`                `{ course? }`: the new lines (of that course) to the kitchen
 * - `POST /api/v1/counter/tabs/:id/lines/:line/served`  a ready line at the table
 * - `POST /api/v1/counter/tabs/:id/cancel`              `{ reason, approval? }`
 * - `POST /api/v1/counter/tabs/:id/move`                `{ table }`: the tab to a free table of the shop
 * - `POST /api/v1/counter/tabs/:id/merge`               `{ into }`: its lines and guests into another open tab
 * - `GET  /api/v1/counter/kitchen?shop=`                what the kitchen has to make, oldest first
 * - `POST /api/v1/counter/kitchen/lines/:line/ready`    the kitchen says it is ready
 */
import { pricesFor } from '@kosh/product';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { type Id, orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const idOf = (value: unknown, what: string): number => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid id', `${what} is a positive integer.`);
  return id;
};
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
/** How long a manager's approval waits to be used (as at the till). */
const APPROVAL_MS = 15 * 60_000;
const missing = (what: string) =>
  new HttpProblem(404, 'missing-record', 'Not found', `No such ${what}.`);

const inGroup = (env: Env, ...groups: string[]): boolean =>
  env.administrator || groups.some((g) => env.groups.has(g));

/** The person's own open session at a shop: tabs are opened and worked in it. */
async function sessionAt(env: Env, shop: number): Promise<number> {
  const [s] = await env.model('pos.session').search({
    where: { shop: shop as Id<'pos.shop'>, cashier: env.userId as never, state: 'open' },
    limit: 1,
  });
  if (s === undefined)
    throw new HttpProblem(
      409,
      'no-session',
      'No open session',
      'Open a session at the register of this shop first.',
    );
  return s.id as number;
}

/** A tab as the person may read it, with its table's shop. */
async function tabOf(env: Env, id: number) {
  const [tab] = await env
    .model('pos.tab')
    .search({ where: { id: id as Id<'pos.tab'> }, limit: 1 })
    .then((found) => found.load({ table: { floor: true }, waiter: true, lines: true }));
  if (tab === undefined) throw missing('tab');
  return tab;
}

const lineOut = (l: {
  id: unknown;
  name: string;
  quantity: { toString(): string };
  priceUnit: { toString(): string };
  course: number;
  note: string | null;
  state: string;
  sentAt: Date | null;
  readyAt: Date | null;
  product: { id: unknown };
  order: { id: unknown } | null;
}) => ({
  id: l.id as number,
  product: l.product.id as number,
  name: l.name,
  quantity: l.quantity.toString(),
  priceUnit: l.priceUnit.toString(),
  course: l.course,
  note: l.note ?? '',
  state: l.state,
  sentAt: l.sentAt?.toISOString() ?? null,
  readyAt: l.readyAt?.toISOString() ?? null,
  paid: l.order !== null,
});

/**
 * A manager's approval to change or take off a line already sent (`void`, the till's), for the person's session:
 * used once, within 15 minutes. Managers themselves need none.
 */
async function approvalFor(env: Env, session: number, approval: unknown): Promise<void> {
  let manager = false;
  try {
    manager = env.access.has('pos.override');
  } catch {
    manager = false;
  }
  if (manager && (approval === undefined || approval === null || approval === '')) return;
  if (approval === undefined || approval === null || approval === '')
    throw new HttpProblem(
      403,
      'approval-needed',
      'A manager’s PIN is needed',
      'This line is in the kitchen already: changing it needs a manager’s approval.',
    );
  const id = idOf(approval, 'approval');
  await env.asSuperuser({ reason: 'a manager’s approval at a table' }, async (su) => {
    const [a] = await (
      await su.model('pos.approval').search({ where: { id: id as never }, limit: 1 })
    ).load({ session: true });
    if (
      a === undefined ||
      (a.session as { id: unknown }).id !== session ||
      a.action !== 'void' ||
      a.used ||
      Date.now() - (a.at as Date).getTime() > APPROVAL_MS
    )
      throw new HttpProblem(
        403,
        'approval-invalid',
        'Approval not valid',
        'The manager’s approval is used, too old, or for something else: ask again.',
      );
    await su
      .model('pos.approval')
      .browse([a.id])
      .write({ used: true } as never);
    await su.flush();
  });
}

export function registerRestaurantRoutes(context: ModuleContext): void {
  const { app } = context;

  app.get('/api/v1/counter/floors', async (request) => {
    const shop = idOf((request.query as { shop?: unknown }).shop, 'shop');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      const floors = await (
        await env.model('pos.floor').search({ where: { shop: shop as Id<'pos.shop'> } })
      ).load({ tables: true });
      const tables = [...floors].flatMap((f) => [...f.tables].map((t) => t.id as number));
      const open =
        tables.length === 0
          ? []
          : await (
              await env.model('pos.tab').search({
                where: { table: { in: tables }, state: 'open' } as never,
              })
            ).load({ waiter: true, lines: true });
      const byTable = new Map(open.map((t) => [(t.table as { id: unknown }).id as number, t]));
      return {
        floors: floors.map((f) => ({
          id: f.id,
          name: f.name,
          tables: [...f.tables]
            .filter((t) => t.active !== false)
            .map((t) => {
              const tab = byTable.get(t.id as number);
              const lines = tab === undefined ? [] : [...tab.lines];
              return {
                id: t.id,
                name: t.name,
                seats: t.seats,
                planX: t.planX,
                planY: t.planY,
                tab:
                  tab === undefined
                    ? null
                    : {
                        id: tab.id,
                        name: tab.name,
                        guests: tab.guests,
                        waiter: tab.waiter.name,
                        total: tab.total?.toString() ?? '0',
                        toSend: lines.filter((l) => l.state === 'new').length,
                        cooking: lines.filter((l) => l.state === 'sent').length,
                        ready: lines.filter((l) => l.state === 'ready').length,
                        openedAt: tab.openedAt.toISOString(),
                      },
              };
            }),
        })),
      };
    });
  });

  app.post('/api/v1/counter/tabs', async (request, reply) => {
    const body = (request.body ?? {}) as { table?: unknown; guests?: unknown };
    const table = idOf(body.table, 'table');
    const guests = body.guests === undefined ? 1 : Number(body.guests);
    if (!Number.isInteger(guests) || guests < 1 || guests > 200)
      throw new HttpProblem(400, 'invalid-guests', 'How many guests', 'From 1 to 200 guests.');
    const made = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const [t] = await env
          .model('pos.table')
          .search({ where: { id: table as Id<'pos.table'> }, limit: 1 })
          .then((found) => found.load({ floor: true }));
        if (t === undefined) throw missing('table');
        const session = await sessionAt(env, (t.floor.shop as { id: unknown }).id as number);
        // One open tab a table (the database refuses a second one too, as the last word).
        const [taken] = await env
          .model('pos.tab')
          .search({ where: { table: table as never, state: 'open' } as never, limit: 1 });
        if (taken !== undefined)
          throw new HttpProblem(
            422,
            'table-taken',
            'Table taken',
            'This table has an open tab already.',
          );
        const id = await env.asSuperuser({ reason: 'a tab opened at a table' }, async (su) => {
          const created = await su
            .model('pos.tab')
            .create([
              { table, session, guests, waiter: env.userId, company: env.companyId } as never,
            ]);
          await su.flush();
          return created.ids[0] as number;
        });
        const tab = await tabOf(env, id);
        return { id: tab.id, name: tab.name };
      },
      { write: true },
    );
    return reply.status(201).send({ tab: made });
  });

  app.get('/api/v1/counter/tabs/:id', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'tab');
    return request.env(async (raw) => {
      const tab = await tabOf(raw as unknown as Env, id);
      return {
        id: tab.id,
        name: tab.name,
        state: tab.state,
        guests: tab.guests,
        table: { id: tab.table.id, name: tab.table.name },
        waiter: tab.waiter.name,
        total: tab.total?.toString() ?? '0',
        openedAt: tab.openedAt.toISOString(),
        lines: [...tab.lines].map((l) => lineOut(l as never)),
      };
    });
  });

  /** An open tab the person may work on: in their own open session at the table's shop. */
  const openTab = async (env: Env, id: number) => {
    const tab = await tabOf(env, id);
    if (tab.state !== 'open')
      throw new HttpProblem(409, 'tab-closed', 'Tab closed', 'This tab is paid or cancelled.');
    const session = await sessionAt(env, (tab.table.floor.shop as { id: unknown }).id as number);
    return { tab, session };
  };

  app.post('/api/v1/counter/tabs/:id/lines', async (request, reply) => {
    const id = idOf((request.params as { id?: unknown }).id, 'tab');
    const body = (request.body ?? {}) as {
      product?: unknown;
      quantity?: unknown;
      course?: unknown;
      note?: unknown;
    };
    const product = idOf(body.product, 'product');
    const quantity = text(body.quantity) || '1';
    if (!/^\d{1,6}(\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0)
      throw new HttpProblem(400, 'invalid-quantity', 'Invalid quantity', 'A quantity above zero.');
    const course = body.course === undefined ? 1 : Number(body.course);
    if (!Number.isInteger(course) || course < 1 || course > 9)
      throw new HttpProblem(400, 'invalid-course', 'Invalid course', 'Courses go from 1 to 9.');
    const note = text(body.note).slice(0, 200);
    const line = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab } = await openTab(env, id);
        const [p] = await env
          .model('product.product')
          .search({ where: { id: product as never, saleOk: true } as never, limit: 1 });
        if (p === undefined) throw missing('product on sale');
        // The shop's price, as the register would charge it.
        const [shop] = await env
          .model('pos.shop')
          .browse([(tab.table.floor.shop as { id: unknown }).id as Id<'pos.shop'>])
          .load({ pricelist: true });
        const list = (shop?.pricelist?.id as number | undefined) ?? null;
        const price =
          (await pricesFor(env as never, list, [product], quantity, env.today())).get(product)
            ?.price ?? p.listPrice;
        return env.asSuperuser({ reason: 'a line added at a table' }, async (su) => {
          const created = await su.model('pos.tab.line').create([
            {
              tab: tab.id,
              product,
              name: p.name,
              quantity: orm.toDecimal(quantity),
              priceUnit: price,
              course,
              ...(note === '' ? {} : { note }),
            } as never,
          ]);
          await su.flush();
          const [l] = await su.model('pos.tab.line').browse(created.ids);
          return l === undefined ? null : lineOut(l as never);
        });
      },
      { write: true },
    );
    return reply.status(201).send({ line });
  });

  const lineOfTab = async (env: Env, tab: { id: unknown }, lineId: number) => {
    const [l] = await env
      .model('pos.tab.line')
      .search({ where: { id: lineId as never, tab: tab.id as never } as never, limit: 1 });
    if (l === undefined) throw missing('line of this tab');
    return l;
  };

  app.patch('/api/v1/counter/tabs/:id/lines/:line', async (request) => {
    const params = request.params as { id?: unknown; line?: unknown };
    const id = idOf(params.id, 'tab');
    const lineId = idOf(params.line, 'line');
    const body = (request.body ?? {}) as {
      quantity?: unknown;
      course?: unknown;
      note?: unknown;
      approval?: unknown;
    };
    const values: Record<string, unknown> = {};
    if (body.quantity !== undefined) {
      const q = text(String(body.quantity));
      if (!/^\d{1,6}(\.\d{1,3})?$/.test(q) || Number(q) <= 0)
        throw new HttpProblem(
          400,
          'invalid-quantity',
          'Invalid quantity',
          'A quantity above zero.',
        );
      values['quantity'] = orm.toDecimal(q);
    }
    if (body.course !== undefined) {
      const c = Number(body.course);
      if (!Number.isInteger(c) || c < 1 || c > 9)
        throw new HttpProblem(400, 'invalid-course', 'Invalid course', 'Courses go from 1 to 9.');
      values['course'] = c;
    }
    if (body.note !== undefined) values['note'] = text(body.note).slice(0, 200);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab, session } = await openTab(env, id);
        const l = await lineOfTab(env, tab, lineId);
        if (l.state !== 'new') await approvalFor(env, session, body.approval);
        return env.asSuperuser({ reason: 'a line changed at a table' }, async (su) => {
          await su
            .model('pos.tab.line')
            .browse([l.id])
            .write(values as never);
          await su.flush();
          const [after] = await su.model('pos.tab.line').browse([l.id]);
          return { line: after === undefined ? null : lineOut(after as never) };
        });
      },
      { write: true },
    );
  });

  app.delete('/api/v1/counter/tabs/:id/lines/:line', async (request) => {
    const params = request.params as { id?: unknown; line?: unknown };
    const id = idOf(params.id, 'tab');
    const lineId = idOf(params.line, 'line');
    const approval = (request.query as { approval?: unknown }).approval;
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab, session } = await openTab(env, id);
        const l = await lineOfTab(env, tab, lineId);
        if (l.state !== 'new') await approvalFor(env, session, approval);
        await env.asSuperuser({ reason: 'a line taken off at a table' }, async (su) => {
          await su.model('pos.tab.line').browse([l.id]).unlink();
          await su.flush();
        });
        return { removed: lineId };
      },
      { write: true },
    );
  });

  // To the kitchen: the new lines (of one course, or all), once — a line sent is never sent again.
  app.post('/api/v1/counter/tabs/:id/send', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'tab');
    const course = (request.body as { course?: unknown } | null)?.course;
    if (course !== undefined && !(Number.isInteger(Number(course)) && Number(course) >= 1))
      throw new HttpProblem(400, 'invalid-course', 'Invalid course', 'Courses go from 1 to 9.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab } = await openTab(env, id);
        const toSend = [...tab.lines]
          .filter((l) => l.state === 'new' && (course === undefined || l.course === Number(course)))
          .map((l) => l.id);
        if (toSend.length === 0) return { sent: 0 };
        await env.asSuperuser({ reason: 'a course sent to the kitchen' }, async (su) => {
          await su
            .model('pos.tab.line')
            .browse(toSend)
            .write({ state: 'sent', sentAt: new Date() } as never);
          await su.flush();
        });
        await env.emit('pos.tab.sent', {
          id: tab.id,
          course: course === undefined ? null : Number(course),
          lines: toSend.length,
        });
        return { sent: toSend.length };
      },
      { write: true },
    );
  });

  app.post('/api/v1/counter/tabs/:id/lines/:line/served', async (request) => {
    const params = request.params as { id?: unknown; line?: unknown };
    const id = idOf(params.id, 'tab');
    const lineId = idOf(params.line, 'line');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab } = await openTab(env, id);
        const l = await lineOfTab(env, tab, lineId);
        if (l.state !== 'ready' && l.state !== 'sent')
          throw new HttpProblem(409, 'not-cooked', 'Not from the kitchen', 'Send the line first.');
        await env.asSuperuser({ reason: 'a dish served' }, async (su) => {
          await su
            .model('pos.tab.line')
            .browse([l.id])
            .write({ state: 'served' } as never);
          await su.flush();
        });
        return { served: lineId };
      },
      { write: true },
    );
  });

  app.post('/api/v1/counter/tabs/:id/cancel', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'tab');
    const body = (request.body ?? {}) as { reason?: unknown; approval?: unknown };
    const reason = text(body.reason);
    if (reason === '' || reason.length > 200)
      throw new HttpProblem(
        400,
        'reason-needed',
        'Reason needed',
        'Say why, in 1 to 200 characters.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab, session } = await openTab(env, id);
        if ([...tab.lines].some((l) => l.order !== null))
          throw new HttpProblem(
            409,
            'tab-part-paid',
            'Part of it is paid',
            'Lines of this tab are paid at the register: it is paid, not cancelled.',
          );
        // Nothing reached the kitchen: the waiter cancels; otherwise a manager.
        if ([...tab.lines].some((l) => l.state !== 'new'))
          await approvalFor(env, session, body.approval);
        await env.asSuperuser({ reason: 'a tab cancelled' }, async (su) => {
          await su
            .model('pos.tab')
            .browse([tab.id])
            .write({ state: 'cancelled', cancelReason: reason } as never);
          await su.flush();
        });
        await env.emit('pos.tab.cancelled', { id: tab.id });
        return { cancelled: id };
      },
      { write: true },
    );
  });

  // A tab moved to a free table of the same shop (the guests changed tables).
  app.post('/api/v1/counter/tabs/:id/move', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'tab');
    const table = idOf((request.body as { table?: unknown } | null)?.table, 'table');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab } = await openTab(env, id);
        const [target] = await env
          .model('pos.table')
          .search({ where: { id: table as Id<'pos.table'> }, limit: 1 })
          .then((found) => found.load({ floor: true }));
        if (target === undefined) throw missing('table');
        if (
          (target.floor.shop as { id: unknown }).id !== (tab.table.floor.shop as { id: unknown }).id
        )
          throw new HttpProblem(
            422,
            'other-shop',
            'Another shop',
            'Move a tab to a table of its own shop.',
          );
        const [taken] = await env
          .model('pos.tab')
          .search({ where: { table: table as never, state: 'open' } as never, limit: 1 });
        if (taken !== undefined)
          throw new HttpProblem(
            422,
            'table-taken',
            'Table taken',
            'That table has an open tab: merge the tabs instead.',
          );
        await env.asSuperuser({ reason: 'a tab moved to another table' }, async (su) => {
          await su
            .model('pos.tab')
            .browse([tab.id])
            .write({ table } as never);
          await su.flush();
        });
        return { moved: id, table };
      },
      { write: true },
    );
  });

  // Two tables become one party: the tab's lines and guests go into the other open tab of the shop, and it closes.
  app.post('/api/v1/counter/tabs/:id/merge', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'tab');
    const into = idOf((request.body as { into?: unknown } | null)?.into, 'tab');
    if (into === id)
      throw new HttpProblem(422, 'same-tab', 'The same tab', 'Merge a tab into another one.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { tab } = await openTab(env, id);
        const { tab: target } = await openTab(env, into);
        if (
          (target.table.floor.shop as { id: unknown }).id !==
          (tab.table.floor.shop as { id: unknown }).id
        )
          throw new HttpProblem(422, 'other-shop', 'Another shop', 'Merge tabs of the same shop.');
        await env.asSuperuser({ reason: 'two tabs merged' }, async (su) => {
          const lines = [...tab.lines].map((l) => l.id);
          if (lines.length > 0)
            await su
              .model('pos.tab.line')
              .browse(lines)
              .write({ tab: target.id } as never);
          await su
            .model('pos.tab')
            .browse([target.id])
            .write({ guests: Math.min(200, target.guests + tab.guests) } as never);
          await su
            .model('pos.tab')
            .browse([tab.id])
            .write({ state: 'cancelled', cancelReason: `Merged into ${target.name}` } as never);
          await su.flush();
        });
        return { merged: id, into };
      },
      { write: true },
    );
  });

  // The kitchen: what was sent and is not ready yet, then what is ready and not served, oldest first.
  app.get('/api/v1/counter/kitchen', async (request) => {
    const shop = idOf((request.query as { shop?: unknown }).shop, 'shop');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      if (!inGroup(env, 'pos.cashier', 'pos_restaurant.kitchen'))
        throw new HttpProblem(403, 'forbidden', 'Forbidden', 'For the kitchen and the Counter.');
      const tabs = await (
        await env.model('pos.tab').search({ where: { state: 'open' } as never })
      ).load({ table: { floor: true }, lines: true });
      const tickets = tabs
        .filter((t) => (t.table.floor.shop as { id: unknown }).id === shop)
        .map((t) => ({
          tab: t.id,
          name: t.name,
          table: t.table.name,
          guests: t.guests,
          lines: [...t.lines]
            .filter((l) => l.state === 'sent' || l.state === 'ready')
            .map((l) => lineOut(l as never)),
        }))
        .filter((t) => t.lines.length > 0);
      const oldest = (t: (typeof tickets)[number]) =>
        Math.min(
          ...t.lines.map((l) =>
            l.sentAt === null ? Number.POSITIVE_INFINITY : Date.parse(l.sentAt),
          ),
        );
      tickets.sort((a, b) => oldest(a) - oldest(b));
      return { tickets, now: new Date().toISOString() };
    });
  });

  app.post('/api/v1/counter/kitchen/lines/:line/ready', async (request) => {
    const lineId = idOf((request.params as { line?: unknown }).line, 'line');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!inGroup(env, 'pos.cashier', 'pos_restaurant.kitchen'))
          throw new HttpProblem(403, 'forbidden', 'Forbidden', 'For the kitchen and the Counter.');
        const [l] = await env
          .model('pos.tab.line')
          .search({ where: { id: lineId as never }, limit: 1 })
          .then((found) => found.load({ tab: true }));
        if (l === undefined) throw missing('line');
        if (l.state !== 'sent')
          throw new HttpProblem(
            409,
            'not-in-kitchen',
            'Not in the kitchen',
            'This line is not being made.',
          );
        if (l.tab.state !== 'open')
          throw new HttpProblem(409, 'tab-closed', 'Tab closed', 'This tab is paid or cancelled.');
        await env.asSuperuser({ reason: 'a dish ready in the kitchen' }, async (su) => {
          await su
            .model('pos.tab.line')
            .browse([l.id])
            .write({ state: 'ready', readyAt: new Date() } as never);
          await su.flush();
        });
        return { ready: lineId };
      },
      { write: true },
    );
  });
}
