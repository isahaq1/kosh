/** A list's cards on a phone (RFC 0033 addendum A.2): what a card shows when the list says nothing more. */
import type { FieldNode } from '@kosh/views';
import { describe, expect, test } from 'vitest';
import type { ViewField } from '../src/api.js';
import { cardLayout } from '../src/views/ListCards.js';

const node = (field: string): FieldNode => ({ kind: 'field', id: field, field }) as FieldNode;
const field = (key: string, kind: string): ViewField => ({
  key,
  kind,
  label: key,
  required: false,
  readonly: false,
});

describe('cardLayout', () => {
  const fields = {
    name: field('name', 'char'),
    partner: field('partner', 'many2one'),
    dateOrder: field('dateOrder', 'datetime'),
    salesperson: field('salesperson', 'many2one'),
    reference: field('reference', 'char'),
    amountTotal: field('amountTotal', 'monetary'),
    state: field('state', 'selection'),
  };

  test("the name, the transitions' state, the first monetary column and three facts", () => {
    const columns = [
      'name',
      'partner',
      'dateOrder',
      'state',
      'amountTotal',
      'salesperson',
      'reference',
    ].map(node);
    const layout = cardLayout(columns, fields, ['state']);
    expect(layout.title?.field).toBe('name');
    expect(layout.status?.field).toBe('state');
    expect(layout.amount?.field).toBe('amountTotal');
    expect(layout.facts.map((f) => f.field)).toEqual(['partner', 'dateOrder', 'salesperson']);
  });

  test('without a name, a state or an amount: the display name and facts only', () => {
    const layout = cardLayout(['partner', 'reference'].map(node), fields, []);
    expect(layout).toMatchObject({ title: null, status: null, amount: null });
    expect(layout.facts.map((f) => f.field)).toEqual(['partner', 'reference']);
  });

  test('a column named state is the status even without transitions; unreadable columns are left out', () => {
    const layout = cardLayout(['secret', 'state', 'partner'].map(node), fields, []);
    expect(layout.status?.field).toBe('state');
    expect(layout.facts.map((f) => f.field)).toEqual(['partner']);
  });

  test("what the list's card names comes first; a field the person may not read is left out", () => {
    const columns = ['name', 'reference', 'partner', 'secret', 'state', 'amountTotal'].map(node);
    const layout = cardLayout(columns, fields, ['state'], {
      title: 'reference',
      facts: ['partner', 'secret'],
      amount: 'amountTotal',
    });
    expect(layout.title?.field).toBe('reference');
    expect(layout.facts.map((f) => f.field)).toEqual(['partner']);
    expect(layout.status?.field).toBe('state');
    expect(layout.amount?.field).toBe('amountTotal');
  });
});
