/**
 * The X and Z reports at the register (RFC 0040 §7): a session's sales and returns, each payment method, the cash
 * put in and taken out, what the drawer should hold — shown, and printed on the receipt roll.
 */
import type { TFunction } from 'i18next';
import type { ReactElement } from 'react';

/** `GET /api/v1/counter/sessions/:id/report` (the server's `SessionFigures`). */
export interface Figures {
  readonly kind: 'X' | 'Z';
  readonly name: string;
  readonly shop: string;
  readonly cashier: string;
  readonly openedAt: string | null;
  readonly closedAt: string | null;
  readonly openingCash: string;
  readonly sales: { readonly count: number; readonly total: string };
  readonly returns: { readonly count: number; readonly total: string };
  readonly byMethod: readonly {
    readonly method: number;
    readonly name: string;
    readonly kind: string;
    readonly sales: string;
    readonly returns: string;
    readonly net: string;
  }[];
  readonly cashIn: string;
  readonly cashOut: string;
  readonly expectedCash: string;
  readonly closingCash: string | null;
  readonly closingDifference: string | null;
  readonly overrides: number;
  readonly first: string | null;
  readonly last: string | null;
}

type T = TFunction<'pos'>;
interface Format {
  decimal(value: string): string;
  datetime(value: string): string;
}

/** The report as rows of label and value, the same on screen and on paper. */
function rowsOf(f: Figures, t: T, format: Format): [string, string][] {
  const rows: [string, string][] = [
    [t('reportShop'), f.shop],
    [t('reportCashier'), f.cashier],
    [t('reportOpened'), f.openedAt === null ? '' : format.datetime(f.openedAt)],
  ];
  if (f.closedAt !== null) rows.push([t('reportClosed'), format.datetime(f.closedAt)]);
  rows.push(
    [t('reportSales', { count: f.sales.count }), format.decimal(f.sales.total)],
    [t('reportReturns', { count: f.returns.count }), format.decimal(f.returns.total)],
  );
  if (f.first !== null) rows.push([t('reportSaleNumbers'), `${f.first} – ${f.last ?? ''}`]);
  for (const m of f.byMethod)
    rows.push([
      m.name,
      Number(m.returns) > 0
        ? `${format.decimal(m.sales)} − ${format.decimal(m.returns)} = ${format.decimal(m.net)}`
        : format.decimal(m.net),
    ]);
  rows.push(
    [t('openingCash'), format.decimal(f.openingCash)],
    [t('reportCashIn'), format.decimal(f.cashIn)],
    [t('reportCashOut'), format.decimal(f.cashOut)],
    [t('reportExpected'), format.decimal(f.expectedCash)],
  );
  if (f.closingCash !== null) rows.push([t('reportCounted'), format.decimal(f.closingCash)]);
  if (f.closingDifference !== null)
    rows.push([t('reportDifference'), format.decimal(f.closingDifference)]);
  if (f.overrides > 0) rows.push([t('reportOverrides'), String(f.overrides)]);
  return rows;
}

export function ReportView({
  figures,
  t,
  format,
}: {
  figures: Figures;
  t: T;
  format: Format;
}): ReactElement {
  return (
    <dl
      aria-label={t(figures.kind === 'X' ? 'xReport' : 'zReport')}
      className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm"
    >
      {rowsOf(figures, t, format).map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-end tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Prints the report on the register's printer, 80 mm wide, through a hidden frame. */
export function printFigures(figures: Figures, t: T, format: Format): void {
  const title = `${t(figures.kind === 'X' ? 'xReport' : 'zReport')} ${figures.name}`;
  const rows = rowsOf(figures, t, format)
    .map(([l, v]) => `<tr><td>${escapeHtml(l)}</td><td class="v">${escapeHtml(v)}</td></tr>`)
    .join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
@page { size: 80mm auto; margin: 3mm; } body { font: 9pt system-ui, sans-serif; width: 74mm; margin: 0; }
h1 { font-size: 12pt; text-align: center; margin: 0 0 2mm; } table { width: 100%; border-collapse: collapse; }
td { padding: 0.8mm 0; border-bottom: 1px dashed #999; vertical-align: top; } .v { text-align: right; white-space: nowrap; }
</style></head><body><h1>${escapeHtml(title)}</h1><table>${rows}</table></body></html>`;
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.srcdoc = html;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } finally {
      setTimeout(() => frame.remove(), 60_000);
    }
  };
  document.body.appendChild(frame);
}
