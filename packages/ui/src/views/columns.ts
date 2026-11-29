/**
 * How wide a table's columns start (lists and the lines of a form): a width by what the column holds — a tick
 * narrow, an amount or a date middling, a name or a description wide. The table takes the whole space and its
 * columns grow from these in proportion, so they fit the screen without scrolling; a column resized by hand keeps
 * its width, and the table scrolls once the columns are wider than the screen.
 */
import type { FieldNode } from '@kosh/views';
import type { ViewField } from '../api.js';

/** The narrowest a column starts, and how far a resize may go. */
export const MIN_COLUMN = 64;
export const MAX_COLUMN = 960;

const BY_WIDGET: Readonly<Record<string, number>> = {
  boolean: 72,
  priority: 96,
  rating: 112,
  progress: 120,
  percentage: 96,
  color: 80,
  image: 80,
  avatar: 96,
  badge: 120,
  statusbar: 136,
  daysLeft: 112,
  email: 200,
  phone: 144,
  url: 200,
  tags: 200,
};

const BY_KIND: Readonly<Record<string, number>> = {
  boolean: 72,
  integer: 96,
  bigint: 112,
  float: 112,
  decimal: 128,
  monetary: 136,
  money: 136,
  quantity: 112,
  date: 120,
  datetime: 168,
  selection: 128,
  state: 128,
  many2one: 184,
  many2many: 200,
  one2many: 120,
  char: 176,
  text: 240,
  html: 240,
  json: 160,
};

/** The width a column starts at, in pixels; the first column (the record's name, as a rule) a little wider. */
export function columnBasis(
  node: Pick<FieldNode, 'widget'>,
  field: Pick<ViewField, 'kind'> | undefined,
  first = false,
): number {
  const basis =
    (node.widget === undefined ? undefined : BY_WIDGET[node.widget]) ??
    (field === undefined ? undefined : BY_KIND[field.kind]) ??
    160;
  return first && basis >= 160 ? basis + 48 : basis;
}
