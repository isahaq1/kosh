/**
 * Documents (RFC 0005 §5): a template is a **layout** (JSON blocks bound to fields and x2many lines, editable in the
 * designer), compiled to HTML with CSS paged media and printed to PDF by Playwright's Chromium. The record is read
 * as the caller (rules and field security), values are formatted for the document's language, and every render is
 * audited. Modules ship default templates in their manifests; administrators edit copies as data.
 */

import { ATTACHMENT_IMAGE, decodeEntities, htmlToText, sanitizeHtml } from '@kosh/server';
import { type Env, orm } from '@kosh/server/orm';
import type { BarcodeSymbology, Block, Layout } from '@kosh/views';
import BarcodeGenerator from 'isahaq-barcode';
import { amountInWords } from './words.js';

export type { Block, Layout };

/** How values are shown: the document's formatter. */
export interface DocumentFormat {
  readonly locale: string;
  readonly tz: string;
}

type Row = Record<string, unknown>;

const esc = (text: unknown): string =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

/** Formats a value for print: Money, decimals, dates, booleans, related records (their display name). */
export function formatValue(
  value: unknown,
  kind: string | undefined,
  format: DocumentFormat,
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? '✓' : '—';
  // Rich text as words, a line per block: in a table cell, a heading or a text block (a field prints it formatted).
  if (kind === 'html' && typeof value === 'string') return htmlToText(value);
  if (value instanceof Date)
    return new Intl.DateTimeFormat(format.locale, {
      dateStyle: 'medium',
      timeStyle: kind === 'date' ? undefined : 'short',
      timeZone: format.tz,
    }).format(value);
  if (typeof value === 'object') {
    const json =
      typeof (value as { toJSON?: unknown }).toJSON === 'function'
        ? (value as { toJSON(): unknown }).toJSON()
        : value;
    if (typeof json === 'object' && json !== null && 'amount' in json && 'currency' in json) {
      const { amount, currency } = json as { amount: string; currency: string };
      return `${decimal(amount, format.locale)} ${currency}`;
    }
    if (typeof json === 'object' && json !== null && 'displayName' in json)
      return String((json as { displayName: unknown }).displayName);
    return String(json);
  }
  if (kind === 'date' && typeof value === 'string')
    return new Intl.DateTimeFormat(format.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(`${value.slice(0, 10)}T00:00:00Z`),
    );
  if (kind === 'datetime' && typeof value === 'string')
    return new Intl.DateTimeFormat(format.locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: format.tz,
    }).format(new Date(value));
  if (
    (kind === 'decimal' || kind === 'monetary' || kind === 'float') &&
    (typeof value === 'string' || typeof value === 'number')
  )
    return decimal(String(value), format.locale);
  if (typeof value === 'number') return new Intl.NumberFormat(format.locale).format(value);
  return String(value);
}

/** The number in a decimal string, a number or a Money-like value, else `null`. */
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
  if (typeof value === 'object' && value !== null) {
    const json =
      typeof (value as { toJSON?: unknown }).toJSON === 'function'
        ? (value as { toJSON(): unknown }).toJSON()
        : value;
    if (typeof json === 'object' && json !== null && 'amount' in json)
      return Number((json as { amount: unknown }).amount);
  }
  return null;
}

function decimal(text: string, locale: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (m === null) return text;
  const [, sign, whole = '0', frac = ''] = m;
  const grouped = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(BigInt(whole));
  const sep =
    new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ??
    '.';
  return `${sign}${grouped}${frac === '' ? '' : `${sep}${frac}`}`;
}

/** Field metadata for labels and kinds (model → key → { label, kind, target }). */
export type DocumentFields = ReadonlyMap<
  string,
  ReadonlyMap<
    string,
    {
      readonly label: string;
      readonly kind: string;
      readonly target: string | null;
      readonly options?: readonly (readonly [string, string])[] | null;
    }
  >
>;

/** The data a template renders: the record (with related records resolved to rows), its model, the company. */
export interface DocumentData {
  readonly model: string;
  readonly record: Row;
  /** For list documents: the records. */
  readonly records?: readonly Row[];
  readonly company: Row;
  readonly user: Row;
  readonly now: Date;
  readonly locale?: string;
  readonly tz?: string;
  /** Rich text's images: attachment id → `data:` address, read as the user beforehand. */
  readonly images?: ReadonlyMap<number, string>;
}

const ATTACHMENT_SOURCE = new RegExp(ATTACHMENT_IMAGE.source.slice(1, -1), 'g');

/** The attachments shown as images in the rich text of loaded records (and their related rows). */
export function attachmentImagesIn(rows: readonly unknown[]): number[] {
  const found = new Set<number>();
  const seen = new Set<unknown>();
  const walk = (value: unknown, depth: number): void => {
    if (depth > 4 || value === null || seen.has(value)) return;
    if (typeof value === 'string') {
      if (value.includes('<img'))
        for (const m of value.matchAll(ATTACHMENT_SOURCE)) found.add(Number(m[1]));
      return;
    }
    if (typeof value !== 'object') return;
    seen.add(value);
    for (const v of Array.isArray(value) ? value : Object.values(value)) walk(v, depth + 1);
  };
  for (const row of rows) walk(row, 0);
  return [...found];
}

/**
 * Rich text on paper: rebuilt from the allow-list, each image of an attachment embedded from `images`, any other
 * image printed as its description — the printing browser fetches nothing — and links without a target.
 */
export function printableHtml(html: string, images: ReadonlyMap<number, string>): string {
  return sanitizeHtml(html)
    .replace(/<img ([^>]*)>/g, (_, attributes: string) => {
      const src = decodeEntities(/src="([^"]*)"/.exec(attributes)?.[1] ?? '');
      const id = ATTACHMENT_IMAGE.exec(src)?.[1];
      const data = id === undefined ? undefined : images.get(Number(id));
      if (data !== undefined) return `<img ${attributes.replace(/src="[^"]*"/, `src="${data}"`)}>`;
      const alt = /alt="([^"]*)"/.exec(attributes)?.[1];
      return alt === undefined || alt === '' ? '' : `<span class="image-left-out">[${alt}]</span>`;
    })
    .replace(/ target="_blank"/g, '');
}

/** A field on a document: rich text formatted under its label, anything else as its value beside it. */
function fieldHtml(label: string, r: Resolved, format: DocumentFormat, data: DocumentData): string {
  if (r.kind === 'html' && typeof r.value === 'string' && r.value !== '')
    return `<div class="field rich-field"><span class="label">${esc(label)}</span><div class="value rich">${printableHtml(r.value, data.images ?? new Map())}</div></div>`;
  return `<div class="field"><span class="label">${esc(label)}</span><span class="value">${esc(formatValue(r.value, r.kind, format))}</span></div>`;
}

interface Resolved {
  readonly value: unknown;
  readonly kind: string | undefined;
  readonly label: string;
}

/** A selection value as its label. */
function optionLabel(
  value: unknown,
  options: readonly (readonly [string, string])[] | null | undefined,
): unknown {
  if (options === null || options === undefined || typeof value !== 'string') return value;
  return options.find(([v]) => v === value)?.[1] ?? value;
}

/** Follows a path on the record (`partner.name`, `company.currency.name`). Related records are preloaded rows. */
function resolve(data: DocumentData, fields: DocumentFields, path: string): Resolved {
  const parts = path.split('.');
  let current: unknown =
    parts[0] === 'company'
      ? data.company
      : parts[0] === 'user'
        ? data.user
        : parts[0] === 'now'
          ? data.now
          : data.record;
  let model: string | undefined =
    parts[0] === 'company' ? 'res.company' : parts[0] === 'user' ? 'res.users' : data.model;
  if (parts[0] === 'now') return { value: data.now, kind: 'datetime', label: 'Date' };
  if (parts[0] === 'company' || parts[0] === 'user') parts.shift();
  let kind: string | undefined;
  let label = path;
  let options: readonly (readonly [string, string])[] | null | undefined;
  for (const key of parts) {
    if (typeof current !== 'object' || current === null) return { value: null, kind, label };
    const info:
      | {
          readonly label: string;
          readonly kind: string;
          readonly target: string | null;
          readonly options?: readonly (readonly [string, string])[] | null;
        }
      | undefined = model === undefined ? undefined : fields.get(model)?.get(key);
    kind = info?.kind;
    options = info?.options;
    label = info?.label ?? key;
    model = info?.target ?? undefined;
    current = (current as Row)[key];
  }
  return { value: optionLabel(current, options), kind, label };
}

/** `{{path}}`, or `{{path|words}}`: an amount in words, in the document's language (RFC 0016). */
function text(data: DocumentData, fields: DocumentFields, template: string): string {
  return fill(data, fields, esc(template), esc);
}

/**
 * A template's placeholders filled as plain text (RFC 0029 §3.3: an email's subject and body), formatted as in
 * documents; nothing escaped.
 */
export function fillText(data: DocumentData, fields: DocumentFields, template: string): string {
  return fill(data, fields, template, (v) => String(v ?? ''));
}

function fill(
  data: DocumentData,
  fields: DocumentFields,
  template: string,
  esc: (text: unknown) => string,
): string {
  return template.replace(
    /\{\{\s*([\w.]+)\s*(?:\|\s*(\w+)\s*)?\}\}/g,
    (_, path: string, filter?: string) => {
      if (path === 'page' || path === 'pages') return `<span class="${path}"></span>`;
      const r = resolve(data, fields, path);
      if (filter === 'words') {
        const json =
          r.value !== null && typeof r.value === 'object' && 'toJSON' in r.value
            ? (r.value as { toJSON(): unknown }).toJSON()
            : r.value;
        if (json === null || typeof json !== 'object' || !('amount' in json)) return '';
        const money = json as { amount: string; currency: string };
        return esc(amountInWords(String(money.amount), money.currency, data.locale ?? 'en'));
      }
      return esc(
        formatValue(r.value, r.kind, { locale: data.locale ?? 'en-US', tz: data.tz ?? 'UTC' }),
      );
    },
  );
}

/** The package's drawing with what a screen reader says of it; its size comes from the page (the viewBox stays). */
function labelled(svg: string, label: string): string {
  return svg.replace(
    '<svg ',
    `<svg role="img" aria-label="${label}" shape-rendering="crispEdges" `,
  );
}

/**
 * A QR code as SVG, drawn by `isahaq-barcode` (synchronous, so rendering stays synchronous): a module is two units
 * of the drawing, and the quiet zone the standard's four modules. Medium error correction: a printed ticket
 * survives a crease.
 */
export function qrSvg(content: string): string {
  return labelled(
    BarcodeGenerator.svgSync(content, 'qrcode', {
      width: 1,
      quietZone: 8,
      bwipOptions: { eclevel: 'M' },
    }),
    'QR code',
  );
}

const RETAIL = [
  ['ean13', /^\d{13}$/],
  ['ean8', /^\d{8}$/],
  ['upca', /^\d{12}$/],
] as const;

/**
 * The symbology a value is drawn in. `auto`: a retail number with its check digit right is drawn as what it is
 * (EAN-13, EAN-8, UPC-A), anything else as Code 128. A value the asked symbology cannot hold — letters in an
 * EAN, a wrong check digit — is drawn as Code 128 rather than not at all; `null` when even that cannot hold it.
 */
export function barcodeSymbology(
  content: string,
  asked: BarcodeSymbology = 'auto',
): Exclude<BarcodeSymbology, 'auto'> | null {
  if (content === '') return null;
  const holds = (type: string) => BarcodeGenerator.validate(content, type).valid;
  if (asked === 'auto') {
    for (const [type, shape] of RETAIL) if (shape.test(content) && holds(type)) return type;
  } else if (holds(asked)) return asked;
  return holds('code128') ? 'code128' : null;
}

/**
 * A barcode as SVG, drawn by `isahaq-barcode`; `null` for a value no symbology here can hold. `height` is the
 * bars' height against a narrow bar of 2 units — the page gives the width, the drawing keeps its proportions.
 */
export function barcodeSvg(
  content: string,
  options: { symbology?: BarcodeSymbology; height?: number; text?: boolean } = {},
): string | null {
  const type = barcodeSymbology(content, options.symbology);
  if (type === null) return null;
  try {
    return labelled(
      BarcodeGenerator.svgSync(content, type, {
        width: 2,
        height: options.height ?? 60,
        displayValue: options.text !== false,
        fontSize: 16,
      }),
      'Barcode',
    );
  } catch {
    return null;
  }
}

function blockHtml(
  block: Block,
  data: DocumentData,
  fields: DocumentFields,
  format: DocumentFormat,
): string {
  switch (block.kind) {
    case 'heading': {
      const level = block.level ?? 1;
      return `<h${level}>${text(data, fields, block.text)}</h${level}>`;
    }
    case 'text': {
      // A text that is one rich-text field, as templates write a description: printed with its formatting.
      const only = /^\s*\{\{\s*([\w.]+)\s*\}\}\s*$/.exec(block.text)?.[1];
      if (only !== undefined) {
        const r = resolve(data, fields, only);
        if (r.kind === 'html' && typeof r.value === 'string')
          return r.value === ''
            ? ''
            : `<div class="rich">${printableHtml(r.value, data.images ?? new Map())}</div>`;
      }
      return `<p>${text(data, fields, block.text).replaceAll('\n', '<br>')}</p>`;
    }
    case 'field': {
      const r = resolve(data, fields, block.bind);
      return fieldHtml(block.label ?? r.label, r, format, data);
    }
    case 'fields':
      return `<div class="fields cols-${block.columns ?? 2}">${block.items
        .map((item) => {
          const r = resolve(data, fields, item.bind);
          return fieldHtml(item.label ?? r.label, r, format, data);
        })
        .join('')}</div>`;
    case 'table': {
      const rows =
        block.bind === '$records'
          ? (data.records ?? [])
          : ((data.record[block.bind] as Row[] | undefined) ?? []);
      const target =
        block.bind === '$records'
          ? data.model
          : (fields.get(data.model)?.get(block.bind)?.target ?? data.model);
      const sums = new Map<number, number>();
      const body = rows
        .map(
          (row) =>
            `<tr>${block.columns
              .map((col, i) => {
                const r = resolve({ ...data, model: target, record: row }, fields, col.bind);
                if (col.sum === true) {
                  const n = numberOf(r.value);
                  if (n !== null) sums.set(i, (sums.get(i) ?? 0) + n);
                }
                return `<td class="${col.align ?? (['decimal', 'monetary', 'integer', 'float'].includes(r.kind ?? '') ? 'end' : 'start')}">${esc(formatValue(r.value, r.kind, format))}</td>`;
              })
              .join('')}</tr>`,
        )
        .join('');
      const head = block.columns
        .map(
          (col) =>
            `<th class="${col.align ?? 'start'}">${esc(col.label ?? fields.get(target)?.get(col.bind.split('.')[0] as string)?.label ?? col.bind)}</th>`,
        )
        .join('');
      const foot =
        sums.size === 0
          ? ''
          : `<tfoot><tr>${block.columns.map((_, i) => (sums.has(i) ? `<td class="end"><strong>${esc(decimal((sums.get(i) ?? 0).toFixed(2), format.locale))}</strong></td>` : '<td></td>')).join('')}</tr></tfoot>`;
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
    }
    case 'divider':
      return '<hr>';
    case 'pageBreak':
      return '<div class="page-break"></div>';
    case 'qr': {
      const value = resolve(data, fields, block.bind).value;
      const content = value === null || value === undefined ? '' : String(value);
      if (content === '') return '';
      const label =
        block.label === undefined ? '' : `<div class="qr-label">${esc(block.label)}</div>`;
      return `<div class="qr" style="width:${block.size ?? 32}mm">${qrSvg(content)}${label}</div>`;
    }
    case 'barcode': {
      const value = resolve(data, fields, block.bind).value;
      const content = value === null || value === undefined ? '' : String(value).trim();
      // The bars' height in the drawing's own units, from millimetres: the drawing is scaled to `size`.
      const svg = barcodeSvg(content, {
        ...(block.symbology === undefined ? {} : { symbology: block.symbology }),
        height: Math.round((block.height ?? 14) * 4),
        ...(block.text === undefined ? {} : { text: block.text }),
      });
      if (svg === null) return '';
      const label =
        block.label === undefined ? '' : `<div class="qr-label">${esc(block.label)}</div>`;
      return `<div class="qr barcode" style="width:${block.size ?? 50}mm">${svg}${label}</div>`;
    }
    case 'signature':
      return `<div class="signatures">${block.labels.map((l) => `<div class="signature"><div class="line"></div><div>${esc(l)}</div></div>`).join('')}</div>`;
    case 'columns':
      return `<div class="columns"><div>${block.left.map((b) => blockHtml(b, data, fields, format)).join('')}</div><div>${block.right.map((b) => blockHtml(b, data, fields, format)).join('')}</div></div>`;
  }
}

const CSS = `
@page { size: var(--paper); margin: 18mm 16mm 20mm 16mm; }
:root { font-family: Inter, 'Noto Sans Bengali', 'Noto Sans Arabic', system-ui, sans-serif; font-size: 10.5pt; color: #111; }
body { margin: 0; }
header, footer { position: fixed; left: 0; right: 0; font-size: 9pt; color: #555; }
header { top: -12mm; } footer { bottom: -14mm; display: flex; justify-content: space-between; }
h1 { font-size: 20pt; margin: 0 0 6mm; } h2 { font-size: 14pt; margin: 6mm 0 3mm; } h3 { font-size: 11.5pt; margin: 4mm 0 2mm; }
p { margin: 0 0 3mm; line-height: 1.45; }
.field { display: grid; grid-template-columns: 38% 1fr; gap: 3mm; padding: 1.2mm 0; border-bottom: 1px solid #eee; }
.field .label { color: #555; } .fields { display: grid; gap: 0 8mm; margin-bottom: 4mm; }
.fields.cols-2 { grid-template-columns: 1fr 1fr; } .fields.cols-3 { grid-template-columns: 1fr 1fr 1fr; }
table { width: 100%; border-collapse: collapse; margin: 3mm 0 5mm; }
th, td { padding: 1.8mm 2mm; border-bottom: 1px solid #ddd; vertical-align: top; }
th { background: #f3f4f6; font-weight: 600; } .end { text-align: end; } .start { text-align: start; }
tfoot td { border-top: 2px solid #111; border-bottom: none; }
hr { border: 0; border-top: 1px solid #ccc; margin: 5mm 0; }
.page-break { break-after: page; }
.columns { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; }
.signatures { display: grid; grid-auto-flow: column; gap: 12mm; margin-top: 18mm; text-align: center; font-size: 9.5pt; }
.signature .line { border-top: 1px solid #111; margin-bottom: 2mm; }
.qr { margin: 2mm 0; } .qr svg { width: 100%; height: auto; display: block; }
.qr-label { font-size: 8.5pt; color: #555; text-align: center; margin-top: 1mm; }
tr, .field { break-inside: avoid; }
.rich { margin: 0 0 3mm; } .fields .rich-field { grid-column: 1 / -1; }
.field.rich-field { display: block; break-inside: auto; }
.rich-field .label { display: block; margin-bottom: 1.5mm; }
.rich p:last-child { margin-bottom: 0; } .rich ul, .rich ol { margin: 0 0 3mm; padding-inline-start: 6mm; }
.rich blockquote { margin: 0 0 3mm; padding-inline-start: 3mm; border-inline-start: 2px solid #ccc; color: #444; }
.rich pre { white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 9pt; background: #f6f6f6; padding: 2mm; }
.rich table { margin: 1mm 0 3mm; } .rich td, .rich th { border: 1px solid #ddd; }
.rich img { max-width: 100%; height: auto; } .rich a { color: inherit; }
.image-left-out { color: #777; font-style: italic; }
`;

/** What a receipt on an 80 mm roll changes: small type, everything in one column, no fixed header or footer. */
const RECEIPT_CSS = `
:root { font-size: 8.5pt; } body { width: 74mm; }
h1 { font-size: 12pt; margin: 0 0 2mm; text-align: center; } h2 { font-size: 10pt; margin: 2mm 0 1mm; }
p { margin: 0 0 1.5mm; } .fields, .fields.cols-2, .fields.cols-3, .columns { grid-template-columns: 1fr; gap: 0; }
.field { grid-template-columns: 45% 1fr; padding: 0.5mm 0; border-bottom: 0; }
th, td { padding: 0.8mm 0.5mm; border-bottom: 1px dashed #999; } th { background: none; }
header, footer { position: static; } .signatures { margin-top: 6mm; }
`;

const LABEL_CSS = `
:root { font-size: 10pt; } body { width: 92mm; }
h1 { font-size: 14pt; margin: 0 0 2mm; } h2 { font-size: 12pt; margin: 2mm 0 1mm; }
p { margin: 0 0 1.5mm; } .fields, .fields.cols-2, .fields.cols-3 { grid-template-columns: 1fr; gap: 0; }
.field { grid-template-columns: 32% 1fr; padding: 0.6mm 0; }
header, footer { position: static; } .qr { margin: 2mm 0; }
`;

/** The HTML of a document (a complete page, also used for the designer's preview). */
export function renderHtml(
  layout: Layout,
  data: DocumentData,
  fields: DocumentFields,
  format: DocumentFormat,
  options: { readonly dir?: 'ltr' | 'rtl'; readonly lang?: string } = {},
): string {
  const paper = `${layout.paper ?? 'A4'} ${layout.orientation ?? 'portrait'}`;
  const body = layout.blocks.map((b) => blockHtml(b, data, fields, format)).join('\n');
  // A thermal roll: 80 mm wide, small type, narrow margins, no running header or footer.
  const css =
    layout.paper === 'Receipt80'
      ? `${CSS.replace('@page { size: var(--paper); margin: 18mm 16mm 20mm 16mm; }', '@page { size: 80mm auto; margin: 3mm; }')}${RECEIPT_CSS}`
      : layout.paper === 'Label100x150'
        ? `${CSS.replace('@page { size: var(--paper); margin: 18mm 16mm 20mm 16mm; }', '@page { size: 100mm 150mm; margin: 4mm; }')}${LABEL_CSS}`
        : CSS.replace('var(--paper)', paper);
  return `<!doctype html><html lang="${esc(options.lang ?? 'en')}" dir="${options.dir ?? 'ltr'}"><head><meta charset="utf-8"><title>${esc(data.record['displayName'] ?? data.model)}</title><style>${css}</style></head><body>${
    layout.header === undefined ? '' : `<header>${text(data, fields, layout.header)}</header>`
  }<main>${body}</main>${layout.footer === undefined ? '' : `<footer><span>${text(data, fields, layout.footer)}</span></footer>`}</body></html>`;
}

type Browser = {
  newPage(): Promise<{
    route(url: string, handler: (route: { abort(): Promise<void> }) => unknown): Promise<unknown>;
    setContent(html: string, o?: unknown): Promise<void>;
    pdf(o: unknown): Promise<Buffer>;
    close(): Promise<void>;
  }>;
  close(): Promise<void>;
  isConnected(): boolean;
};
let browser: Promise<Browser> | undefined;

/** Prints HTML to PDF with Playwright's Chromium (one shared browser per process, launched on first use). */
export async function renderPdf(html: string, layout: Layout): Promise<Buffer> {
  browser ??= import('playwright-core').then(
    (pw) => pw.chromium.launch({ headless: true }) as Promise<Browser>,
  );
  let instance = await browser;
  if (!instance.isConnected()) {
    browser = import('playwright-core').then(
      (pw) => pw.chromium.launch({ headless: true }) as Promise<Browser>,
    );
    instance = await browser;
  }
  const page = await instance.newPage();
  try {
    // A document is self-contained: the printing browser never reaches the network (no address in a document's
    // text can make the server fetch it).
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load' });
    // A roll is cut where the receipt ends: one page, 80 mm wide, as tall as what it prints.
    if (layout.paper === 'Receipt80') {
      const pixels = await (
        page as unknown as { evaluate(expression: string): Promise<number> }
      ).evaluate('Math.ceil(document.body.getBoundingClientRect().bottom)');
      return await page.pdf({
        width: '80mm',
        height: `${Math.ceil((pixels * 25.4) / 96) + 8}mm`,
        printBackground: true,
        margin: { top: '3mm', bottom: '3mm', left: '3mm', right: '3mm' },
      });
    }
    // A parcel label: 100 × 150 mm a page, no running footer.
    if (layout.paper === 'Label100x150')
      return await page.pdf({
        width: '100mm',
        height: '150mm',
        printBackground: true,
        margin: { top: '4mm', bottom: '4mm', left: '4mm', right: '4mm' },
      });
    const footer =
      layout.footer === undefined
        ? undefined
        : `<div style="font-size:8pt;color:#555;width:100%;padding:0 16mm;display:flex;justify-content:flex-end"><span class="pageNumber"></span>/<span class="totalPages"></span></div>`;
    return await page.pdf({
      format: (layout.paper ?? 'A4') as 'A4' | 'Letter' | 'Legal',
      landscape: layout.orientation === 'landscape',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: footer !== undefined,
      headerTemplate: '<span></span>',
      footerTemplate: footer ?? '<span></span>',
    });
  } finally {
    await page.close();
  }
}

/** Closes the shared browser (on server shutdown). */
export async function closeDocuments(): Promise<void> {
  const b = await browser?.catch(() => undefined);
  browser = undefined;
  await b?.close();
}

/** Loads a record with its related rows for the paths a layout binds, as the caller. */
export async function loadDocumentData(
  env: Env,
  model: string,
  ids: readonly number[],
  layout: Layout,
  fields: DocumentFields,
): Promise<{ records: Row[]; company: Row; user: Row }> {
  const paths = new Set<string>();
  const collect = (blocks: readonly Block[], prefix = ''): void => {
    for (const b of blocks) {
      if (b.kind === 'field' || b.kind === 'qr' || b.kind === 'barcode') paths.add(prefix + b.bind);
      else if (b.kind === 'fields') for (const i of b.items) paths.add(prefix + i.bind);
      else if (b.kind === 'table') {
        if (b.bind !== '$records') paths.add(b.bind);
        for (const c of b.columns)
          paths.add(b.bind === '$records' ? c.bind : `${b.bind}.${c.bind}`);
      } else if (b.kind === 'columns') {
        collect(b.left, prefix);
        collect(b.right, prefix);
      } else if (b.kind === 'heading' || b.kind === 'text')
        for (const m of b.text.matchAll(/\{\{\s*([\w.]+)\s*(?:\|\s*\w+\s*)?\}\}/g))
          paths.add(m[1] as string);
    }
  };
  collect(layout.blocks);
  for (const t of [layout.header, layout.footer])
    if (t !== undefined)
      for (const m of t.matchAll(/\{\{\s*([\w.]+)\s*(?:\|\s*\w+\s*)?\}\}/g))
        paths.add(m[1] as string);

  type Rows = {
    readonly length: number;
    load(spec: unknown): Promise<Rows>;
    read(keys: readonly string[]): Row[];
  };
  const ref = (name: string) =>
    env.model(name as never) as unknown as {
      browse(ids: readonly number[]): Rows;
      search(q: unknown): Promise<Rows>;
    };
  /** Loads `keys` on `rows` of `name`, recursing into relation paths. */
  const hydrate = async (
    name: string,
    rows: Row[],
    keys: Map<string, Set<string>>,
  ): Promise<void> => {
    const meta = fields.get(name);
    for (const [key, rest] of keys) {
      const info = meta?.get(key);
      if (info?.target === null || info === undefined || rest.size === 0) continue;
      const target = info.target;
      const idsOf = rows.flatMap((r) =>
        Array.isArray(r[key])
          ? (r[key] as number[])
          : typeof r[key] === 'number'
            ? [r[key] as number]
            : [],
      );
      if (idsOf.length === 0) continue;
      const sub = groupPaths([...rest]);
      const scalar = [...sub.keys()];
      const loaded = await ref(target)
        .browse([...new Set(idsOf)])
        .load(['displayName', ...scalar.filter((k) => k !== 'displayName')]);
      const related = loaded.read(['displayName', ...scalar]);
      await hydrate(target, related, sub);
      const byId = new Map(related.map((r) => [r['id'] as number, r]));
      for (const r of rows)
        r[key] = Array.isArray(r[key])
          ? (r[key] as number[]).map((i) => byId.get(i) ?? { id: i })
          : typeof r[key] === 'number'
            ? (byId.get(r[key] as number) ?? { id: r[key] })
            : null;
    }
  };
  const groupPaths = (list: string[]): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    for (const p of list) {
      const [head = '', ...tail] = p.split('.');
      const set = out.get(head) ?? new Set<string>();
      if (tail.length > 0) set.add(tail.join('.'));
      out.set(head, set);
    }
    return out;
  };
  const own = groupPaths(
    [...paths].filter((p) => !p.startsWith('company.') && !p.startsWith('user.') && p !== 'now'),
  );
  const scalarKeys = ['displayName', ...own.keys()].filter(
    (k) => fields.get(model)?.has(k) === true || k === 'displayName',
  );
  const x2many = [...own.keys()].filter((k) =>
    ['one2many', 'many2many'].includes(fields.get(model)?.get(k)?.kind ?? ''),
  );
  let set = await ref(model)
    .browse(ids)
    .load(scalarKeys.filter((k) => !x2many.includes(k)));
  if (x2many.length > 0) set = await set.load(Object.fromEntries(x2many.map((k) => [k, true])));
  const records = set.read(scalarKeys);
  await hydrate(model, records, own);
  const companyPaths = groupPaths(
    [...paths].filter((p) => p.startsWith('company.')).map((p) => p.slice(8)),
  );
  const [company] = (
    await ref('res.company')
      .browse([env.companyId])
      .load(['name', ...[...companyPaths.keys()].filter((k) => fields.get('res.company')?.has(k))])
  ).read(['name', ...companyPaths.keys()].filter((k) => fields.get('res.company')?.has(k)));
  await hydrate('res.company', [company ?? {}], companyPaths);
  // Printed by the system (a candidate's offer letter, with nobody signed in): no user is named.
  const [user] =
    env.uid === orm.SYSTEM_UID
      ? []
      : (await ref('res.users').browse([env.uid]).load(['name'])).read(['name']);
  return { records, company: company ?? {}, user: user ?? {} };
}
