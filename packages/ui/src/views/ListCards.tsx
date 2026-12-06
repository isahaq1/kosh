/**
 * A list on a phone (RFC 0033 addendum A.1): below 640 px each record is a card — its title, up to three facts, the
 * status as a chip and the amount —, tinted by the row's tone, with who else has it open. A tap opens the record; a
 * long press starts selecting, and while something is selected a tap adds or removes a card.
 */
import type { FieldNode } from '@kosh/views';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ViewField } from '../api.js';
import { PresenceDots } from '../components/Presence.js';
import { badgeVariants, Checkbox } from '../components/primitives.js';
import { useKosh } from '../context.js';
import { cn } from '../lib/cn.js';
import type { PresenceUser } from '../realtime.js';
import { toneOf } from './widgets.js';

type Row = Readonly<Record<string, unknown>> & { readonly id: number };

/** A row's tone as the card's start edge. */
const EDGES = {
  danger: 'border-s-danger',
  warning: 'border-s-warning',
  success: 'border-s-success',
  info: 'border-s-primary',
  neutral: 'border-s-muted-foreground',
} as const;
export type CardTone = keyof typeof EDGES;

/** Narrower than this, lists are cards. */
const PHONE = '(max-width: 639px)';
/** How long a finger stays down to start selecting. */
const LONG_PRESS_MS = 500;

/** Whether the screen is a phone's width, followed as it changes (turned, resized). */
export function useNarrow(): boolean {
  const query = (): boolean =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(PHONE).matches;
  const [narrow, setNarrow] = useState(query);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(PHONE);
    const changed = () => setNarrow(media.matches);
    changed();
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return narrow;
}

export interface CardLayout {
  /** The column whose value names the card; none: the record's display name. */
  readonly title: FieldNode | null;
  readonly facts: readonly FieldNode[];
  readonly status: FieldNode | null;
  readonly amount: FieldNode | null;
}

/**
 * What a card shows when the list says nothing more (A.2): the record's name, the state field — the one the
 * model's transitions move, else a column named `state` —, the first monetary column, and the first three other
 * columns as facts.
 */
export function cardLayout(
  columns: readonly FieldNode[],
  fields: Readonly<Record<string, ViewField>>,
  transitionFields: readonly string[],
): CardLayout {
  const title = columns.find((c) => c.field === 'name') ?? null;
  const status =
    columns.find((c) => transitionFields.includes(c.field) && fields[c.field] !== undefined) ??
    columns.find((c) => c.field === 'state' && fields[c.field] !== undefined) ??
    null;
  const amount = columns.find((c) => fields[c.field]?.kind === 'monetary') ?? null;
  const facts = columns
    .filter((c) => c !== title && c !== status && c !== amount && fields[c.field] !== undefined)
    .slice(0, 3);
  return { title, facts, status, amount };
}

function Value({
  node,
  field,
  row,
}: {
  readonly node: FieldNode;
  readonly field: ViewField;
  readonly row: Row;
}): ReactElement {
  const { registry } = useKosh();
  const Widget = registry.widget(node, field);
  return (
    <Widget
      id={`card-${row.id}-${node.id}`}
      node={node}
      field={field}
      value={row[node.field]}
      record={row}
      readonly
    />
  );
}

export function ListCards({
  rows,
  columns,
  fields,
  transitionFields,
  present,
  rowTone,
  selection,
  onOpen,
}: {
  readonly rows: readonly Row[];
  readonly columns: readonly FieldNode[];
  readonly fields: Readonly<Record<string, ViewField>>;
  readonly transitionFields: readonly string[];
  readonly present: ReadonlyMap<number, readonly PresenceUser[]>;
  /** A row's tone (its decorations), if any. */
  readonly rowTone: (row: Row) => CardTone | undefined;
  readonly selection?:
    | {
        readonly selected: ReadonlySet<number>;
        readonly onToggle: (id: number, range: boolean) => void;
      }
    | undefined;
  readonly onOpen: (id: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  const layout = cardLayout(columns, fields, transitionFields);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A long press selected the card: the click that follows the finger lifting does not open it.
  const pressed = useRef<number | null>(null);
  const selecting = selection !== undefined && selection.selected.size > 0;
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  // A press still timing when the list goes away.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <ul className="grid gap-2 p-2" aria-label={t('views.cards')}>
      {rows.map((row) => {
        const id = row.id;
        const name = String(
          (layout.title === null ? undefined : row[layout.title.field]) ?? row['displayName'] ?? id,
        );
        const isSelected = selection?.selected.has(id) === true;
        const statusField = layout.status === null ? undefined : fields[layout.status.field];
        const statusValue = layout.status === null ? undefined : row[layout.status.field];
        const statusLabel =
          statusField?.options?.find((o) => o.value === statusValue)?.label ??
          (statusValue == null || statusValue === false ? null : String(statusValue));
        const amountField = layout.amount === null ? undefined : fields[layout.amount.field];
        const activate = () => {
          if (pressed.current === id) {
            pressed.current = null;
            return;
          }
          if (selecting) selection?.onToggle(id, false);
          else onOpen(id);
        };
        return (
          <li
            key={id}
            aria-label={name}
            data-card={id}
            className={cn(
              'relative rounded-lg border border-s-4 bg-surface shadow-xs',
              EDGES[rowTone(row) ?? 'neutral'],
              rowTone(row) === undefined && 'border-s-transparent',
              isSelected && 'bg-accent/60 ring-2 ring-primary',
            )}
          >
            <button
              type="button"
              aria-pressed={selecting ? isSelected : undefined}
              className="block w-full touch-manipulation select-none px-3 py-2.5 text-start focus-visible:outline-2 focus-visible:outline-primary"
              onClick={activate}
              onPointerDown={(e) => {
                if (selection === undefined || e.button !== 0) return;
                cancel();
                timer.current = setTimeout(() => {
                  timer.current = null;
                  pressed.current = id;
                  selection.onToggle(id, false);
                }, LONG_PRESS_MS);
              }}
              onPointerUp={cancel}
              onPointerLeave={cancel}
              onPointerCancel={cancel}
              // The phone's own menu on a long press would cover the selection.
              onContextMenu={(e) => {
                if (selection !== undefined) e.preventDefault();
              }}
            >
              <span className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    {present.has(id) ? <PresenceDots users={present.get(id) ?? []} /> : null}
                    <span className="truncate font-medium">{name}</span>
                  </span>
                  {layout.facts.length === 0 ? null : (
                    <dl className="mt-1 grid gap-0.5 text-xs">
                      {layout.facts.map((node) => {
                        const field = fields[node.field] as ViewField;
                        return (
                          <span key={node.id} className="flex min-w-0 gap-1.5">
                            <dt className="shrink-0 text-muted-foreground">
                              {node.label ?? field.label}
                            </dt>
                            <dd className="min-w-0 truncate">
                              <Value node={node} field={field} row={row} />
                            </dd>
                          </span>
                        );
                      })}
                    </dl>
                  )}
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {statusLabel === null ? null : (
                    <span
                      className={cn(
                        badgeVariants({ tone: toneOf(String(statusValue ?? '')) }),
                        'gap-1.5',
                      )}
                    >
                      <span className="size-1.5 rounded-full bg-current" aria-hidden />
                      {statusLabel}
                    </span>
                  )}
                  {layout.amount === null || amountField === undefined ? null : (
                    <span className="text-sm font-semibold tabular-nums">
                      <Value node={layout.amount} field={amountField} row={row} />
                    </span>
                  )}
                </span>
              </span>
            </button>
            {selecting ? (
              <span className="absolute end-2 bottom-2">
                <Checkbox
                  aria-label={t('views.selectRow', { name })}
                  checked={isSelected}
                  onCheckedChange={() => selection?.onToggle(id, false)}
                />
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
