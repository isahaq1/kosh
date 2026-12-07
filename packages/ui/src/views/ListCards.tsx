/**
 * A list on a phone (RFC 0033 addendum): below 640 px each record is a card — its title, up to three facts, the
 * status as a chip and the amount —, tinted by the row's tone, with who else has it open. A tap opens the record; a
 * long press starts selecting, and while something is selected a tap adds or removes a card. Dragged sideways, a
 * card uncovers the action of that side and runs it when let go past a third of its width; every action is also
 * in the card's More menu, for the keyboard and screen readers.
 */
import type { FieldNode, ListCard } from '@kosh/views';
import { Archive, Check, MoreHorizontal, Trash2 } from 'lucide-react';
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ViewField } from '../api.js';
import { PresenceDots } from '../components/Presence.js';
import {
  Button,
  badgeVariants,
  Checkbox,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
} from '../components/primitives.js';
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

/** What a swipe uncovers, in its tone. */
const UNDER = {
  danger: 'bg-danger text-danger-foreground',
  warning: 'bg-warning text-foreground',
  success: 'bg-success text-primary-foreground',
  info: 'bg-primary text-primary-foreground',
  neutral: 'bg-muted text-foreground',
} as const;

/** Narrower than this, lists are cards. */
const PHONE = '(max-width: 639px)';
/** How long a finger stays down to start selecting. */
const LONG_PRESS_MS = 500;
/** How far a finger moves before the card follows it sideways (below that it is a tap). */
const SLOP = 10;
/** The share of the card's width a swipe passes to run its action. */
const RUN_AT = 1 / 3;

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

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface CardLayout {
  /** The column whose value names the card; none: the record's display name. */
  readonly title: FieldNode | null;
  readonly facts: readonly FieldNode[];
  readonly status: FieldNode | null;
  readonly amount: FieldNode | null;
}

/**
 * What a card shows (A.2): what the list's `card` names, and otherwise the record's name, the state field — the one
 * the model's transitions move, else a column named `state` —, the first monetary column, and the first three other
 * columns as facts. A named field the person may not read is left out.
 */
export function cardLayout(
  columns: readonly FieldNode[],
  fields: Readonly<Record<string, ViewField>>,
  transitionFields: readonly string[],
  card: ListCard = {},
): CardLayout {
  const readable = (c: FieldNode) => fields[c.field] !== undefined;
  const named = (key: string | undefined): FieldNode | null | undefined =>
    key === undefined ? undefined : (columns.find((c) => c.field === key && readable(c)) ?? null);
  const title = named(card.title) ?? columns.find((c) => c.field === 'name') ?? null;
  const status =
    named(card.status) ??
    columns.find((c) => transitionFields.includes(c.field) && readable(c)) ??
    columns.find((c) => c.field === 'state' && readable(c)) ??
    null;
  const amount =
    named(card.amount) ?? columns.find((c) => fields[c.field]?.kind === 'monetary') ?? null;
  const facts =
    card.facts === undefined
      ? columns
          .filter((c) => c !== title && c !== status && c !== amount && readable(c))
          .slice(0, 3)
      : card.facts
          .map((key) => named(key))
          .filter((c): c is FieldNode => c !== null && c !== undefined)
          .slice(0, 3);
  return { title, facts, status, amount };
}

/** An action a card offers on one side (and in its More menu). */
export interface CardAction {
  readonly key: string;
  readonly label: string;
  readonly tone: CardTone;
  readonly icon: 'archive' | 'delete' | 'transition';
  /** Whether this record may have it (its state, the person's rights). */
  readonly allowed: (row: Row) => boolean;
  readonly run: (id: number) => void;
}

const ICONS: Record<CardAction['icon'], ReactNode> = {
  archive: <Archive className="size-4" aria-hidden />,
  delete: <Trash2 className="size-4" aria-hidden />,
  transition: <Check className="size-4" aria-hidden />,
};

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

interface Selection {
  readonly selected: ReadonlySet<number>;
  readonly onToggle: (id: number, range: boolean) => void;
}

function Card({
  row,
  layout,
  fields,
  present,
  tone,
  selection,
  start,
  end,
  onOpen,
}: {
  readonly row: Row;
  readonly layout: CardLayout;
  readonly fields: Readonly<Record<string, ViewField>>;
  readonly present: readonly PresenceUser[];
  readonly tone: CardTone | undefined;
  readonly selection: Selection | undefined;
  readonly start: CardAction | undefined;
  readonly end: CardAction | undefined;
  readonly onOpen: (id: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  const id = row.id;
  const name = String(
    (layout.title === null ? undefined : row[layout.title.field]) ?? row['displayName'] ?? id,
  );
  const selecting = selection !== undefined && selection.selected.size > 0;
  const isSelected = selection?.selected.has(id) === true;
  const statusField = layout.status === null ? undefined : fields[layout.status.field];
  const statusValue = layout.status === null ? undefined : row[layout.status.field];
  const statusLabel =
    statusField?.options?.find((o) => o.value === statusValue)?.label ??
    (statusValue == null || statusValue === false ? null : String(statusValue));
  const amountField = layout.amount === null ? undefined : fields[layout.amount.field];
  // Swipes are for one record at a time: not while selecting.
  const startAction = !selecting && start?.allowed(row) === true ? start : undefined;
  const endAction = !selecting && end?.allowed(row) === true ? end : undefined;
  const actions = [startAction, endAction].filter((a): a is CardAction => a !== undefined);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A long press or a swipe happened: the click that follows the finger lifting does nothing more.
  const swallow = useRef(false);
  const origin = useRef<{ x: number; y: number; width: number } | null>(null);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const cancelPress = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  // The action a drag uncovers: dragging toward the end uncovers the start side.
  const sideOf = (offset: number): CardAction | undefined =>
    offset === 0 ? undefined : offset > 0 !== rtl ? startAction : endAction;
  const uncovered = sideOf(dx);
  const width = origin.current?.width ?? 1;
  const passed = Math.abs(dx) >= width * RUN_AT;
  const release = () => {
    const action = sideOf(dx);
    const run = action !== undefined && Math.abs(dx) >= width * RUN_AT;
    origin.current = null;
    setDragging(false);
    setDx(0);
    if (run) action.run(id);
  };
  const still = reducedMotion();

  return (
    <li
      aria-label={name}
      data-card={id}
      className="relative overflow-hidden rounded-lg"
      // A swipe in progress: the action is named for screen readers too.
      {...(uncovered === undefined ? {} : { 'data-swipe': uncovered.key })}
    >
      {uncovered === undefined ? null : (
        <div
          aria-hidden
          className={cn(
            'absolute inset-0 flex items-center gap-2 px-4 text-sm font-medium',
            UNDER[uncovered.tone],
            dx > 0 !== rtl ? 'justify-start' : 'justify-end',
            !passed && 'opacity-70',
          )}
        >
          {ICONS[uncovered.icon]}
          {uncovered.label}
        </div>
      )}
      <div
        className={cn(
          'relative rounded-lg border border-s-4 bg-surface shadow-xs',
          EDGES[tone ?? 'neutral'],
          tone === undefined && 'border-s-transparent',
          isSelected && 'bg-accent/60 ring-2 ring-primary',
          !dragging && !still && 'transition-transform duration-200',
        )}
        style={still || dx === 0 ? undefined : { transform: `translateX(${dx}px)` }}
      >
        <button
          type="button"
          aria-pressed={selecting ? isSelected : undefined}
          // Up and down still scroll the list; sideways is the card's.
          className="block w-full touch-pan-y select-none px-3 py-2.5 text-start focus-visible:outline-2 focus-visible:outline-primary"
          onClick={() => {
            if (swallow.current) {
              swallow.current = false;
              return;
            }
            if (selecting) selection?.onToggle(id, false);
            else onOpen(id);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            swallow.current = false;
            origin.current = {
              x: e.clientX,
              y: e.clientY,
              width: e.currentTarget.getBoundingClientRect().width,
            };
            cancelPress();
            if (selection !== undefined)
              timer.current = setTimeout(() => {
                timer.current = null;
                swallow.current = true;
                origin.current = null;
                selection.onToggle(id, false);
              }, LONG_PRESS_MS);
          }}
          onPointerMove={(e) => {
            const from = origin.current;
            if (from === null) return;
            const moved = e.clientX - from.x;
            if (!dragging) {
              if (Math.abs(e.clientY - from.y) > SLOP) {
                // Scrolling the list, not a press or a swipe.
                cancelPress();
                origin.current = null;
                return;
              }
              if (Math.abs(moved) <= SLOP || actions.length === 0) return;
              cancelPress();
              setDragging(true);
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }
            swallow.current = true;
            // Only toward a side that has an action, never past the card's width.
            const side = sideOf(moved);
            setDx(side === undefined ? 0 : Math.max(-from.width, Math.min(from.width, moved)));
          }}
          onPointerUp={() => {
            cancelPress();
            if (dragging) release();
            else origin.current = null;
          }}
          onPointerCancel={() => {
            cancelPress();
            origin.current = null;
            setDragging(false);
            setDx(0);
          }}
          // The phone's own menu on a long press would cover the selection.
          onContextMenu={(e) => {
            if (selection !== undefined) e.preventDefault();
          }}
        >
          <span className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                {present.length > 0 ? <PresenceDots users={present} /> : null}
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
            <span className="flex shrink-0 flex-col items-end gap-1 pe-7">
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
        ) : actions.length === 0 ? null : (
          // A swipe is never the only way (A.4).
          <span className="absolute end-1 top-1">
            <Menu>
              <MenuTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label={t('views.cardActions', { name })}
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                {actions.map((a) => (
                  <MenuItem key={a.key} onSelect={() => a.run(id)}>
                    {ICONS[a.icon]}
                    {a.label}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          </span>
        )}
      </div>
    </li>
  );
}

export function ListCards({
  rows,
  columns,
  fields,
  transitionFields,
  card,
  start,
  end,
  present,
  rowTone,
  selection,
  onOpen,
}: {
  readonly rows: readonly Row[];
  readonly columns: readonly FieldNode[];
  readonly fields: Readonly<Record<string, ViewField>>;
  readonly transitionFields: readonly string[];
  /** What the list's `card` names. */
  readonly card?: ListCard | undefined;
  /** The swipe actions of each side (the reading direction's start and end). */
  readonly start?: CardAction | undefined;
  readonly end?: CardAction | undefined;
  readonly present: ReadonlyMap<number, readonly PresenceUser[]>;
  /** A row's tone (its decorations), if any. */
  readonly rowTone: (row: Row) => CardTone | undefined;
  readonly selection?: Selection | undefined;
  readonly onOpen: (id: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  const layout = cardLayout(columns, fields, transitionFields, card);
  return (
    <ul className="grid gap-2 p-2" aria-label={t('views.cards')}>
      {rows.map((row) => (
        <Card
          key={row.id}
          row={row}
          layout={layout}
          fields={fields}
          present={present.get(row.id) ?? []}
          tone={rowTone(row)}
          selection={selection}
          start={start}
          end={end}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}
