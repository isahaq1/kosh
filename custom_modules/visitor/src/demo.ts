/**
 * Visitor management's demo data: a supplier inside now, a candidate waiting for their interviewer, a courier
 * expected later today, and a visitor kept out.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const MITU = { login: 'mitu', name: 'Mitu Sarkar', groups: ['visitor.manager'] } as const;

export async function visitorDemo(ctx: DemoContext): Promise<string> {
  await ctx.as(MITU, async (raw) => {
    const env = raw as Env;
    const host = env.userId;
    const [supplier, candidate, courier] = (
      await env.model('visitor.visitor').create([
        {
          name: 'Kamal Hossain',
          organization: 'Meghna Packaging Ltd',
          phone: '+8801711000101',
          idType: 'nid',
          idNumber: '1990123456789',
        },
        { name: 'Nusrat Jahan', phone: '+8801811000102', idType: 'nid', idNumber: '1997987654321' },
        { name: 'Rafiq Courier', organization: 'Sundarban Courier', idType: 'driving' },
        {
          name: 'Habib Rahman',
          idType: 'nid',
          idNumber: '1985555000111',
          blocked: true,
          blockedReason: 'Left with a laptop that was not his on an earlier visit.',
        },
      ] as never)
    ).ids;
    if (supplier === undefined || candidate === undefined || courier === undefined) return;
    const [inside, interview, delivery] = (
      await env.model('visitor.visit').create([
        {
          visitor: supplier,
          host,
          purpose: 'meeting',
          purposeNote: 'Carton prices for next quarter',
        },
        { visitor: candidate, host, purpose: 'interview', purposeNote: 'Accounts officer' },
        { visitor: courier, host, purpose: 'delivery', vehicle: 'Dhaka Metro-Na 12-3456' },
      ] as never)
    ).ids;
    const visits = env.model('visitor.visit');
    for (const id of [inside, interview, delivery])
      if (id !== undefined) await visits.browse([id]).request();
    if (inside !== undefined) {
      await visits.browse([inside]).approve();
      await visits.browse([inside]).write({ badge: 'V-07', carrying: 'Samples' } as never);
      await visits.browse([inside]).arrive();
    }
    if (delivery !== undefined) await visits.browse([delivery]).approve();
  });
  return 'Visitors: a supplier inside, a candidate waiting for the host, a courier expected, a visitor blocked';
}
