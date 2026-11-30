/**
 * Sign's demo data: a service agreement template — a two-page PDF drawn here, a signature, a date and a consent
 * box for the customer, a signature and a title for the company — and a request made from it for Acme Trading,
 * sent: the customer signs first, then the company.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { storageFromEnv } from '@kosh/storage';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { Env } from './.kosh/bindings.js';
import { requestFrom, setTemplatePdf } from './sign.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['sign.manager'] } as const;

/** The agreement, as the company would upload it. */
async function agreementPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const write = (page: ReturnType<PDFDocument['addPage']>, lines: string[]) => {
    let y = 780;
    for (const line of lines) {
      page.drawText(line, { x: 56, y, size: line.startsWith('#') ? 16 : 11, font });
      y -= line.startsWith('#') ? 28 : 18;
    }
  };
  write(pdf.addPage(), [
    '# Annual maintenance agreement',
    'Between Padma Traders Ltd, Motijheel, Dhaka ("the Company")',
    'and the Customer named below.',
    '',
    '1. The Company services the Customer\u2019s generators and air conditioners every quarter.',
    '2. Breakdowns are attended within 8 working hours in Dhaka city.',
    '3. Parts are charged at the price list less 10%; labour is included.',
    '4. The fee is paid quarterly in advance, by bank transfer.',
    '',
    'The Customer agrees to these terms:',
  ]);
  write(pdf.addPage(), ['# Signed for the Company', '', 'Name and title:']);
  return pdf.save();
}

export async function signDemo(ctx: DemoContext): Promise<string> {
  // A template's PDF is kept as an attachment: without a file store there is nothing to sign.
  if (storageFromEnv() === null) return 'Sign: no file store configured, no template made';
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const box = (x: string, y: string, width: string, height: string) => ({ x, y, width, height });
    const [template] = (
      await env.model('sign.template').create([
        {
          name: 'Annual maintenance agreement',
          fields: {
            create: [
              {
                role: 'Customer',
                kind: 'checkbox',
                label: 'I agree',
                page: 1,
                ...box('0.08', '0.62', '0.04', '0.03'),
              },
              {
                role: 'Customer',
                kind: 'signature',
                page: 1,
                ...box('0.08', '0.72', '0.32', '0.08'),
              },
              { role: 'Customer', kind: 'date', page: 1, ...box('0.5', '0.76', '0.2', '0.04') },
              {
                role: 'Company',
                kind: 'signature',
                page: 2,
                ...box('0.08', '0.3', '0.32', '0.08'),
              },
              {
                role: 'Company',
                kind: 'text',
                label: 'Title',
                page: 2,
                ...box('0.5', '0.3', '0.3', '0.04'),
              },
            ],
          },
        } as never,
      ])
    ).ids;
    if (template === undefined) return 'Sign: nothing made';
    await setTemplatePdf(env, template, {
      name: 'maintenance-agreement.pdf',
      data: await agreementPdf(),
    });
    const [acme] = (
      await env.model('res.partner').search({ where: { name: 'Acme Trading' } as never, limit: 1 })
    ).ids;
    const request = await requestFrom(env, {
      template,
      name: 'Acme Trading — maintenance agreement 2026',
      ...(acme === undefined ? {} : { model: 'res.partner', id: acme }),
      ordered: true,
      message: 'Please read and sign the agreement; it takes a minute.',
      signers: [
        {
          role: 'Customer',
          name: 'Kamrul Hasan',
          email: 'kamrul@acme.example',
          ...(acme === undefined ? {} : { partner: acme }),
        },
        { role: 'Company', name: 'Dina Rahman', email: 'dina@padma.example' },
      ],
    });
    await env
      .model('sign.request')
      .browse([request as never])
      .send();
    return 'Sign: a maintenance agreement template from a PDF, and a request to Acme Trading sent for signature';
  });
}
