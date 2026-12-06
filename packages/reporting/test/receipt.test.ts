/**
 * A receipt on an 80 mm thermal roll (RFC 0040 §4): the page is 80 mm wide and as tall as what it prints, in
 * small type, one column, without the running header and footer of A4 documents.
 */
import { afterAll, expect, test } from 'vitest';
import { closeDocuments, type DocumentFields, renderHtml, renderPdf } from '../src/index.js';

const fields: DocumentFields = new Map([
  [
    'pos.order',
    new Map([
      ['name', { label: 'Receipt', kind: 'char', target: null }],
      ['total', { label: 'Total', kind: 'char', target: null }],
    ]),
  ],
]);
const data = {
  model: 'pos.order',
  record: { name: 'R/2026/0001', total: '1,250.00' },
  company: { name: 'Padma Traders' },
  user: { name: 'Dina' },
  now: new Date('2026-11-30T10:00:00Z'),
};
const FORMAT = { locale: 'en', tz: 'Asia/Dhaka' };
const blocks = [
  { kind: 'heading' as const, id: 'title', text: 'Receipt' },
  { kind: 'fields' as const, id: 'facts', items: [{ bind: 'name' }, { bind: 'total' }] },
];

afterAll(async () => {
  await closeDocuments();
});

test('the receipt page is a roll 80 mm wide; an A4 document keeps its page', () => {
  const roll = renderHtml({ paper: 'Receipt80', blocks }, data, fields, FORMAT);
  expect(roll).toContain('@page { size: 80mm auto; margin: 3mm; }');
  expect(roll).toContain('width: 74mm');
  expect(roll).toContain('R/2026/0001');
  const a4 = renderHtml({ blocks }, data, fields, FORMAT);
  expect(a4).toContain('A4 portrait');
  expect(a4).not.toContain('80mm');
});

test('the receipt PDF is one page 80 mm wide, shorter than an A4 page', async () => {
  const layout = { paper: 'Receipt80' as const, blocks };
  const pdf = await renderPdf(renderHtml(layout, data, fields, FORMAT), layout);
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  const text = pdf.toString('latin1');
  const box = /MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
  expect(box).not.toBeNull();
  // 80 mm is 226.77 points; an A4 page is 841.89 points tall.
  expect(Number(box?.[1])).toBeCloseTo(226.77, 0);
  expect(Number(box?.[2])).toBeLessThan(500);
  expect(text.match(/\/Type\s*\/Page\b/g)?.length).toBe(1);
}, 60_000);

test('a parcel label is a page 100 × 150 mm (RFC 0041 item 11)', async () => {
  const layout = { paper: 'Label100x150' as const, blocks };
  const html = renderHtml(layout, data, fields, FORMAT);
  expect(html).toContain('@page { size: 100mm 150mm; margin: 4mm; }');
  const pdf = await renderPdf(html, layout);
  const box = /MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(pdf.toString('latin1'));
  // 100 mm is 283.46 points, 150 mm 425.2 (Chromium rounds to whole points).
  expect(Math.abs(Number(box?.[1]) - 283.46)).toBeLessThan(1.5);
  expect(Math.abs(Number(box?.[2]) - 425.2)).toBeLessThan(1.5);
}, 60_000);
