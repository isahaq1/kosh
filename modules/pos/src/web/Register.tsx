/**
 * The register (RFC 0021, Counter): a page for a tablet or a phone. The shop's products as tiles with pictures,
 * search and a barcode box (a scanner types into it; Enter adds the match), the cart, the payment screen with
 * several methods and the change, the receipt to print, the session opened with its cash and closed with its
 * count. Totals here are the register's own arithmetic for the cashier's eye; the server computes the sale.
 */
import {
  Alert,
  Button,
  Dialog,
  Input,
  Label,
  NetworkError,
  type PageProps,
  Spinner,
  useKosh,
} from '@kosh/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo, type ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { codeMatches, readScaleBarcode, type ScaleLayout } from '../barcodes.js';
import { BridgeDialog, bridgeProblem, type RollLine, useBridge } from './Bridge.js';
import { keptCatalogue, loadCatalogue } from './catalogue.js';
import { type Figures, printFigures, ReportView } from './Report.js';

interface Shop {
  readonly id: number;
  readonly name: string;
  readonly pricesIncludeTax: boolean;
  /** Products rung up without a barcode, one tap or key away (RFC 0040). */
  readonly quickKeys?: readonly number[];
  /** How the shop's scale prints its labels (RFC 0040 §2). */
  readonly scale?: ScaleLayout;
  /** The line discount a cashier gives without a manager, in percent (RFC 0040 §6). */
  readonly cashierDiscount?: string;
  /** The notes tapped to count the cash handed over, largest first. */
  readonly cashNotes?: readonly string[];
  /** After a sale: a Print button (`ask`), printed by itself (`always`), or not at all (`off`). */
  readonly receiptPrinting?: 'ask' | 'always' | 'off';
  readonly methods: readonly {
    readonly id: number;
    readonly name: string;
    readonly kind: string;
    /** Paid on a provider's page the customer opens from a QR code: not typed in by the cashier. */
    readonly provider?: boolean;
    /** How: a code to scan, a request sent to the customer's phone, or the card terminal. */
    readonly way?: 'qr' | 'phone' | 'terminal';
  }[];
}
/** A payment asked of a provider for the sale being rung up, by method. */
interface Asked {
  readonly reference: string;
  readonly url: string;
  /** The code to scan; none when the request went to the customer's phone or to the terminal. */
  readonly qr: string | null;
  readonly way: 'qr' | 'phone' | 'terminal';
  /** The phone the request went to. */
  readonly to: string;
  readonly amount: string;
  readonly state: string;
  readonly error: string | null;
}
interface Session {
  readonly id: number;
  readonly name: string;
  readonly state: string;
  readonly openingCash: string;
  readonly expectedCash: string | null;
  readonly closingCash: string | null;
  readonly closingDifference: string | null;
  readonly orderCount: number;
  readonly total: string;
}
interface Product {
  readonly id: number;
  readonly name: string;
  readonly code: string | null;
  readonly barcode: string | null;
  readonly price: string;
  readonly category: string | null;
  /** The product's unit (kg, pc). */
  readonly uom?: string | null;
  readonly image: number | null;
  /** The family of a variant and the values that tell it apart (RFC 0030 §3.4). */
  readonly template: { readonly id: number; readonly name: string } | null;
  readonly values: readonly string[];
  readonly taxes: readonly {
    readonly amountType: string;
    readonly rate: string;
    readonly fixedAmount: string;
  }[];
}
/** A tile: a product, or a family of variants chosen from a dialog. */
type Tile =
  | { readonly kind: 'product'; readonly product: Product }
  | {
      readonly kind: 'family';
      readonly id: number;
      readonly name: string;
      readonly image: number | null;
      readonly from: string;
      readonly variants: readonly Product[];
    };
/** A sale put on hold (RFC 0040 §6), waiting for a register of the shop. */
interface Held {
  readonly id: number;
  readonly label: string;
  readonly partner: number | null;
  readonly partnerName: string | null;
  readonly lines: readonly { readonly product: number; readonly quantity: string }[];
  readonly total: string;
  readonly heldBy: string | null;
  readonly heldAt: string | null;
}
/** A sale held while the network was down: kept on the device until the server takes it. */
interface DeviceHeld {
  readonly local: string;
  readonly label: string;
  readonly partner: number | null;
  readonly partnerName: string | null;
  readonly lines: readonly { readonly product: number; readonly quantity: string }[];
  readonly total: string;
  readonly heldAt: string;
}
/** What the customer display shows (RFC 0040 §5): written by the register, read by `CustomerDisplay`. */
export interface Shows {
  readonly at: number;
  readonly stage: 'idle' | 'sale' | 'paying' | 'done';
  readonly lines: readonly {
    readonly name: string;
    readonly quantity: number;
    readonly amount: string;
  }[];
  readonly savings: string;
  readonly total: string;
  readonly paid?: string;
  readonly change?: string;
  /** A code to pay by, while a provider waits for the customer. */
  readonly qr?: string | null;
}
/** The channel a register and a display window on the same device talk on, at once and without the network. */
export const displayChannel = (session: number): string => `kosh-counter-display-${session}`;
interface CartLine {
  readonly product: Product;
  quantity: number;
  /** A price other than the catalogue's, a discount in percent — allowed by a manager or by the cashier's limit. */
  readonly price?: number;
  readonly discount?: number;
  readonly approval?: number;
  readonly reason?: string;
}
/** A line's unit price after its own price and discount. */
const unitOf = (line: CartLine): number =>
  (line.price ?? Number(line.product.price)) * (1 - (line.discount ?? 0) / 100);
/** What the server is told of a line: the product, the quantity and, when changed, the price and who allowed it. */
const lineOut = (l: CartLine) => ({
  product: l.product.id,
  quantity: String(l.quantity),
  ...(l.price === undefined ? {} : { priceUnit: l.price.toFixed(2) }),
  ...(l.discount === undefined || l.discount === 0 ? {} : { discount: String(l.discount) }),
  ...(l.approval === undefined ? {} : { approval: l.approval }),
  ...(l.reason === undefined ? {} : { reason: l.reason }),
});
/** The customer named on the sale being rung up; `note` is what an app says about them (a loyalty card). */
interface Customer {
  readonly partner: number;
  readonly name: string;
  readonly note: string | null;
  /** They have a price list of their own: the till shows the catalogue at their prices. */
  readonly ownPrices: boolean;
}
/** What the server says the sale would come to, with what other apps take off it and the inputs they offer. */
interface Quote {
  readonly subtotal: string;
  readonly total: string;
  readonly extras: {
    readonly fields: readonly {
      readonly key: string;
      readonly label: string;
      readonly kind: 'text' | 'number';
      readonly hint: string | null;
      readonly max: number | null;
    }[];
    readonly lines: readonly {
      readonly kind: string;
      readonly name: string;
      readonly amount: string;
    }[];
    readonly problems: readonly { readonly field: string; readonly say: string }[];
  };
}
interface Sale {
  readonly id: number;
  readonly name: string;
  readonly total: string;
  readonly amountTax: string;
  readonly amountPaid: string;
  readonly change: string;
  /** A return (a negative sale), not a sale. */
  readonly refund?: boolean;
  readonly payments?: readonly { readonly method: number; readonly amount: string }[];
  readonly lines?: readonly {
    readonly product: number;
    readonly name: string;
    readonly quantity: string;
    /** What earlier returns of the sale took back. */
    readonly returned?: string;
  }[];
}

const money = (n: number): string => n.toFixed(2);

/** The line's amount as the customer pays it (taxes added when the shop's prices do not include them). */
function lineAmount(line: CartLine, pricesIncludeTax: boolean): number {
  const gross = unitOf(line) * line.quantity;
  if (pricesIncludeTax) return gross;
  const percent = line.product.taxes
    .filter((t) => t.amountType === 'percent')
    .reduce((sum, t) => sum + Number(t.rate), 0);
  const fixed = line.product.taxes
    .filter((t) => t.amountType === 'fixed')
    .reduce((sum, t) => sum + Number(t.fixedAmount) * line.quantity, 0);
  return gross + (gross * percent) / 100 + fixed;
}

/** The VAT inside (prices with tax) or added to (prices without) a line's amount. */
function lineTax(line: CartLine, pricesIncludeTax: boolean): number {
  const amount = lineAmount(line, pricesIncludeTax);
  if (!pricesIncludeTax) return amount - unitOf(line) * line.quantity;
  const percent = line.product.taxes
    .filter((t) => t.amountType === 'percent')
    .reduce((sum, t) => sum + Number(t.rate), 0);
  const fixed = line.product.taxes
    .filter((t) => t.amountType === 'fixed')
    .reduce((sum, t) => sum + Number(t.fixedAmount) * line.quantity, 0);
  return amount - (amount - fixed) / (1 + percent / 100);
}

/** What a cart line may do; one object for the life of the register, so lines that did not change are not drawn again. */
interface CartActions {
  select(id: number): void;
  setQuantity(id: number, quantity: number): void;
  remove(id: number): void;
  backToScan(): void;
}

/**
 * A line of the sale. Memoized: a keystroke in the scan box or a scan draws again only the line that changed, so a
 * trolley of hundreds of lines stays as quick as an empty sale — every line stays in the page for screen readers and
 * the keyboard (no virtualization).
 */
const CartRow = memo(function CartRow({
  line: l,
  index,
  selected: isSelected,
  pricesIncludeTax,
  actions,
}: {
  readonly line: CartLine;
  readonly index: number;
  readonly selected: boolean;
  readonly pricesIncludeTax: boolean;
  readonly actions: CartActions;
}): ReactElement {
  const { t } = useTranslation('pos');
  const { format } = useKosh();
  return (
    <tr
      aria-selected={isSelected}
      onClick={() => actions.select(l.product.id)}
      className={`cursor-pointer border-t ${isSelected ? 'bg-accent/60' : 'hover:bg-muted/50'}`}
    >
      <td className="px-2 py-2 tabular-nums text-muted-foreground">{index + 1}</td>
      <td className="truncate px-2 py-2 text-base font-medium">{l.product.name}</td>
      <td className="px-1 py-1">
        <span className="inline-flex items-center gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('less', { name: l.product.name })}
            onClick={(e) => {
              e.stopPropagation();
              if (l.quantity <= 1) actions.remove(l.product.id);
              else actions.setQuantity(l.product.id, l.quantity - 1);
              actions.backToScan();
            }}
          >
            −
          </Button>
          <input
            id={`counter-qty-${l.product.id}`}
            aria-label={t('quantityOf', { name: l.product.name })}
            inputMode="decimal"
            className="w-14 rounded border bg-surface px-1 py-1 text-center text-base tabular-nums"
            value={String(l.quantity)}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const q = numberOf(e.target.value);
              if (Number.isFinite(q) && q >= 0) actions.setQuantity(l.product.id, q);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                actions.backToScan();
              }
            }}
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('more', { name: l.product.name })}
            onClick={(e) => {
              e.stopPropagation();
              actions.setQuantity(l.product.id, l.quantity + 1);
              actions.backToScan();
            }}
          >
            +
          </Button>
        </span>
      </td>
      <td className="hidden px-2 py-2 text-end tabular-nums text-muted-foreground sm:table-cell">
        {l.price === undefined && (l.discount ?? 0) === 0 ? (
          format.decimal(l.product.price)
        ) : (
          <span title={l.reason}>
            <s className="me-1 opacity-60">{format.decimal(l.product.price)}</s>
            <span className="text-foreground">{format.decimal(money(unitOf(l)))}</span>
            {(l.discount ?? 0) > 0 ? (
              <span className="ms-1 text-xs text-success">
                −{format.decimal(String(l.discount))}%
              </span>
            ) : null}
          </span>
        )}
      </td>
      <td className="px-2 py-2 text-end text-base font-semibold tabular-nums">
        {format.decimal(money(lineAmount(l, pricesIncludeTax)))}
      </td>
      <td className="px-1 py-1 text-end">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('removeLine', { name: l.product.name })}
          onClick={(e) => {
            e.stopPropagation();
            actions.remove(l.product.id);
            actions.backToScan();
          }}
        >
          ×
        </Button>
      </td>
    </tr>
  );
});

/** `3*` typed before an item: the quantity of the next item added (RFC 0040 §2). */
const MULTIPLY = /^(\d+(?:[.,]\d+)?)\*(.*)$/;
/** `*0.5` then Enter: the selected line's quantity. */
const SET_QUANTITY = /^\*(\d+(?:[.,]\d+)?)$/;
const numberOf = (text: string): number => Number(text.replace(',', '.'));

/**
 * The scan box takes the focus back a moment later (after a dialog closed, a line chosen) — never from another box
 * the cashier went to meanwhile, such as a refund's reason or the customer: what they type stays where they type it.
 */
function focusScan(search: { readonly current: HTMLInputElement | null }): void {
  setTimeout(() => {
    const typing = document.activeElement;
    if (
      typing instanceof HTMLElement &&
      typing !== search.current &&
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(typing.tagName) &&
      typing.closest('[role="dialog"]') === null
    )
      return;
    search.current?.focus();
  }, 60);
}

export function Register({ api }: PageProps): ReactElement {
  const { t } = useTranslation('pos');
  const { format, offline } = useKosh();
  const queryClient = useQueryClient();
  const [queued, setQueued] = useState(0);
  const shops = useQuery({
    queryKey: ['counter', 'shops'],
    queryFn: () => api.call<{ shops: Shop[] }>('GET', '/api/v1/counter/shops').then((r) => r.shops),
  });
  // The shop named by the address (a Restaurant tab paid here comes with its shop), else the one chosen.
  const [shopId, setShopId] = useState<number | null>(() => {
    const n = Number(new URLSearchParams(window.location.search).get('shop'));
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  });
  const shop =
    (shops.data ?? []).find((s) => s.id === shopId) ??
    (shops.data?.length === 1 ? shops.data[0] : undefined);
  const session = useQuery({
    queryKey: ['counter', 'session', shop?.id],
    queryFn: () =>
      api
        .call<{ session: Session | null }>('GET', `/api/v1/counter/session?shop=${shop?.id ?? 0}`)
        .then((r) => r.session),
    enabled: shop !== undefined,
  });
  // The customer of the sale being rung up: found by what they say — a phone number, an email, a card number.
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerMissing, setCustomerMissing] = useState(false);
  // Several contacts the cashier may mean: picked from a short list.
  const [customerChoices, setCustomerChoices] = useState<
    { partner: number; name: string; hint: string }[]
  >([]);
  // A customer with prices of their own sees them: the catalogue is asked for again at their price list.
  const pricedFor = customer?.ownPrices === true ? customer.partner : null;
  // The catalogue kept on the device (RFC 0040 §8): shown at once, then brought up to date with what changed.
  const kept = useQuery({
    queryKey: ['counter', 'catalogue-kept', shop?.id],
    queryFn: () => keptCatalogue(shop?.id ?? 0),
    enabled: shop !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const catalogue = useQuery({
    queryKey: ['counter', 'catalogue', shop?.id, pricedFor],
    queryFn: (): Promise<Product[]> => loadCatalogue(api, shop?.id ?? 0, pricedFor),
    enabled: shop !== undefined,
    // The tiles stay while the other prices load.
    placeholderData: keepPreviousData,
    // What changed since, every minute: a price changed in the back office reaches the till.
    refetchInterval: pricedFor === null ? 60_000 : false,
  });
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paying, setPaying] = useState(false);
  const [closing, setClosing] = useState(false);
  const [opening, setOpening] = useState('0');
  const [closingCash, setClosingCash] = useState('');
  const [reason, setReason] = useState('');
  const [payments, setPayments] = useState<Record<number, string>>({});
  // Payments asked of a provider for this sale: followed until the provider confirms them.
  const [askedOf, setAskedOf] = useState<Record<number, Asked>>({});
  // The customer's phone number, by method, for the methods whose request is sent to it.
  const [phoneOf, setPhoneOf] = useState<Record<number, string>>({});
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clientId = useRef<string>(crypto.randomUUID());
  const search = useRef<HTMLInputElement>(null);

  const products = catalogue.data ?? kept.data ?? [];
  // A scan is found by its barcode or code in one step, however large the shop.
  const byCode = useMemo(() => {
    const index = new Map<string, Product>();
    for (const p of products) {
      if (p.code) index.set(p.code.toLowerCase(), p);
      if (p.barcode) index.set(p.barcode.toLowerCase(), p);
    }
    return index;
  }, [products]);
  const [family, setFamily] = useState<Extract<Tile, { kind: 'family' }> | null>(null);
  // Without a search, variants of one template fold into a family tile; a search finds variants by name.
  const shown = useMemo((): Tile[] => {
    const q = query.trim().toLowerCase();
    if (q !== '')
      return products
        .filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.code ?? '').toLowerCase().includes(q) ||
            (p.barcode ?? '').toLowerCase() === q,
        )
        .slice(0, 200)
        .map((product) => ({ kind: 'product', product }));
    const tiles: Tile[] = [];
    const families = new Map<number, Extract<Tile, { kind: 'family' }>>();
    for (const p of products) {
      if (p.template === null) {
        tiles.push({ kind: 'product', product: p });
        continue;
      }
      const have = families.get(p.template.id);
      if (have === undefined) {
        const made: Extract<Tile, { kind: 'family' }> = {
          kind: 'family',
          id: p.template.id,
          name: p.template.name,
          image: p.image,
          from: p.price,
          variants: [p],
        };
        families.set(p.template.id, made);
        tiles.push(made);
      } else
        families.set(p.template.id, {
          ...have,
          image: have.image ?? p.image,
          from: Number(p.price) < Number(have.from) ? p.price : have.from,
          variants: [...have.variants, p],
        });
    }
    return tiles.map((t) => (t.kind === 'family' ? (families.get(t.id) ?? t) : t)).slice(0, 200);
  }, [products, query]);
  // What other apps take off the sale — promotions, points, a gift card (RFC 0034 §2.6) — is the server's to
  // work out: the till asks for a quote of what is in the cart, shows it, and asks for the same with the sale.
  // Without the network there is no quote: the sale is then what the till itself adds up.
  const [asked, setAsked] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const cartKey = cart
    .map(
      (l) =>
        `${l.product.id}:${l.quantity}:${l.price ?? ''}:${l.discount ?? ''}:${l.approval ?? ''}`,
    )
    .join(',');
  const sessionId = session.data?.id ?? null;
  const quote = useQuery({
    queryKey: ['counter', 'quote', sessionId, customer?.partner ?? null, cartKey, asked],
    queryFn: () =>
      api.call<Quote>('POST', '/api/v1/counter/quote', {
        session: sessionId,
        ...(customer === null ? {} : { partner: customer.partner }),
        lines: cart.map(lineOut),
        extras: asked,
      }),
    enabled: sessionId !== null && cart.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const extras = cart.length === 0 || quote.isError ? undefined : quote.data?.extras;
  const own = cart.reduce((sum, l) => sum + lineAmount(l, shop?.pricesIncludeTax ?? true), 0);
  const total =
    extras === undefined || quote.data === undefined ? own : Number(quote.data.total) || 0;
  // Points are a customer's: another customer, another question.
  const customerId = customer?.partner ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the customer changes
  useEffect(() => {
    setAsked({});
    setTyped({});
  }, [customerId]);
  const paid = Object.values(payments).reduce((sum, v) => sum + (Number(v) || 0), 0);
  const change = Math.max(0, paid - total);

  // The line the keys act on: the last item added, or the one chosen with the arrows.
  const [selected, setSelected] = useState<number | null>(null);
  // `3*` typed in the scan box: the quantity of the next item.
  const [multiplier, setMultiplier] = useState<number | null>(null);
  const [resultIndex, setResultIndex] = useState(0);
  const [browsing, setBrowsing] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  const customerBox = useRef<HTMLInputElement>(null);
  // After a dialog closed (it gives the focus back to what had it before): the scan box again.
  const backToScan = (): void => focusScan(search);
  // The same item scanned again adds to its line; the line becomes the selected one.
  const add = (p: Product, quantity = 1): void => {
    setCart((lines) => {
      const i = lines.findIndex((l) => l.product.id === p.id);
      if (i < 0) return [...lines, { product: p, quantity }];
      const next = [...lines];
      next[i] = { ...next[i], product: p, quantity: (next[i]?.quantity ?? 0) + quantity };
      return next;
    });
    setSelected(p.id);
  };
  const setQuantity = (id: number, quantity: number): void =>
    setCart((lines) =>
      lines
        .map((l) => (l.product.id === id ? { ...l, quantity } : l))
        .filter((l) => l.quantity > 0 || l.quantity === 0),
    );
  const removeLine = (id: number): void =>
    setCart((lines) => lines.filter((l) => l.product.id !== id));
  // The cart lines' actions, made once: they use only setters and refs.
  const cartActions = useMemo<CartActions>(
    () => ({
      select: (id) => {
        setSelected(id);
        focusScan(search);
      },
      setQuantity: (id, quantity) =>
        setCart((lines) => lines.map((l) => (l.product.id === id ? { ...l, quantity } : l))),
      remove: (id) => {
        setCart((lines) => lines.filter((l) => l.product.id !== id));
        setSelected((s) => (s === id ? null : s));
      },
      backToScan: () => focusScan(search),
    }),
    [],
  );
  // What the typed text matches, under the scan box (a scan's exact barcode never waits for this list).
  const results = query.trim() === '' ? [] : shown.slice(0, 8);
  // `3*` typed first: kept as the next item's quantity, the box keeps only what follows.
  const onSearchChange = (text: string): void => {
    const m = MULTIPLY.exec(text);
    if (m !== null && numberOf(m[1] ?? '') > 0) {
      setMultiplier(numberOf(m[1] ?? ''));
      setQuery(m[2] ?? '');
    } else setQuery(text);
    setResultIndex(0);
  };
  const lineAt = (offset: number): void => {
    if (cart.length === 0) return;
    const i = cart.findIndex((l) => l.product.id === selected);
    const next = Math.min(cart.length - 1, Math.max(0, (i < 0 ? cart.length : i) + offset));
    setSelected(cart[next]?.product.id ?? null);
  };
  const selectedLine = cart.find((l) => l.product.id === selected);
  // A scanner types the barcode and sends Enter: the exact match goes to the cart, the box clears. The keys of
  // the sale act on the selected line while the box is empty (RFC 0040 §3).
  const onSearchKey = (e: { key: string; preventDefault(): void }): void => {
    const q = query.trim();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length > 0)
        setResultIndex((i) =>
          Math.min(results.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))),
        );
      else lineAt(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (q === '' && selectedLine !== undefined && (e.key === '+' || e.key === '-')) {
      e.preventDefault();
      const next = selectedLine.quantity + (e.key === '+' ? 1 : -1);
      if (next <= 0) removeLine(selectedLine.product.id);
      else setQuantity(selectedLine.product.id, next);
      return;
    }
    if (q === '' && selectedLine !== undefined && e.key === 'Delete') {
      e.preventDefault();
      removeLine(selectedLine.product.id);
      setSelected(null);
      return;
    }
    if (e.key === 'Escape') {
      setQuery('');
      setMultiplier(null);
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const set = SET_QUANTITY.exec(q);
    if (set !== null && selectedLine !== undefined) {
      setQuantity(selectedLine.product.id, numberOf(set[1] ?? ''));
      setQuery('');
      return;
    }
    // A label from the shop's scale: the item by the number of its code, its weight (or its price) as the
    // quantity; a second bag of the same item adds its weight to the line.
    const label = shop?.scale === undefined ? null : readScaleBarcode(q, shop.scale);
    if (label !== null) {
      const item = products.find((p) => codeMatches(p.code, label.item));
      if (item === undefined) {
        setError(t('noScaleItem', { item: label.item }));
      } else {
        const quantity =
          label.kind === 'weight'
            ? label.value
            : Math.round((label.value / (Number(item.price) || 1)) * 1000) / 1000;
        add(item, quantity);
        setError(null);
      }
      setQuery('');
      setMultiplier(null);
      return;
    }
    const lower = q.toLowerCase();
    const exact = lower === '' ? undefined : byCode.get(lower);
    const picked = exact === undefined ? results[resultIndex] : undefined;
    const quantity = multiplier ?? 1;
    if (exact !== undefined) add(exact, quantity);
    else if (picked?.kind === 'product') add(picked.product, quantity);
    else if (picked?.kind === 'family') setFamily(picked);
    // Nothing on sale answers to it: the reference of a receipt, perhaps.
    else if (q.length >= 3) findSale.mutate(q);
    if (exact !== undefined || picked?.kind === 'product') {
      setQuery('');
      setMultiplier(null);
      setResultIndex(0);
    }
  };
  // The scan box has the focus as soon as there is a session to sell in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focused again when the session changes
  useEffect(() => {
    // After the page settles: the shell puts the focus on the page's title when it loads.
    // Never taken from a box the cashier went to meanwhile (the customer's, a quantity).
    const timer = setTimeout(() => {
      const typing = document.activeElement;
      if (
        typing instanceof HTMLElement &&
        typing !== search.current &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(typing.tagName)
      )
        return;
      search.current?.focus();
    }, 150);
    return () => clearTimeout(timer);
  }, [sessionId]);
  // The device bridge (RFC 0041 item 10, part 3b): the till's printer, drawer and scale, when paired.
  const bridge = useBridge();
  const [bridging, setBridging] = useState(false);
  // F1: the selected line's quantity read from the scale (F8 is the notifications' key).
  const weigh = (): void => {
    const line = selectedLine;
    if (line === undefined) return;
    bridge
      .weigh()
      .then((kg) => {
        setQuantity(line.product.id, kg);
        setNotice(t('weighed', { name: line.product.name, kg: format.decimal(kg.toFixed(3)) }));
        setError(null);
      })
      .catch((e: unknown) => setError(bridgeProblem(t, e)));
  };
  // The register's keys (RFC 0040 §3): F2 customer, F3 browse, F4 quantity of the selected line, F9 pay.
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keysRef.current = (e: KeyboardEvent) => {
    if (
      paying ||
      closing ||
      browsing ||
      family !== null ||
      checking ||
      recalling ||
      overriding ||
      cashMoving ||
      returning ||
      reporting ||
      settingPin ||
      bridging
    )
      return;
    if (e.key === 'F2') {
      e.preventDefault();
      customerBox.current?.focus();
    } else if (e.key === 'F3') {
      e.preventDefault();
      setBrowsing(true);
    } else if (e.key === 'F4' && selected !== null) {
      e.preventDefault();
      const box = document.getElementById(`counter-qty-${selected}`) as HTMLInputElement | null;
      box?.focus();
      box?.select();
    } else if (e.key === 'F9' && cart.length > 0) {
      e.preventDefault();
      // While the server prices the sale again, the payment opens once the new total is in.
      if (quote.isFetching) setPayNext(true);
      else setPaying(true);
    } else if (e.key === 'F5' && selected !== null) {
      e.preventDefault();
      openOverride();
    } else if (e.key === 'F10') {
      e.preventDefault();
      setPin('');
      setPinProblem(null);
      setCashMoving(true);
    } else if (e.key === 'F1' && selected !== null && bridge.devices?.scale) {
      e.preventDefault();
      weigh();
    } else if (e.key === 'F6') {
      e.preventDefault();
      setChecked(null);
      setChecking(true);
    } else if (e.key === 'F7' && e.shiftKey) {
      e.preventDefault();
      if (cart.length === 0) setRecalling(true);
    } else if (e.key === 'F7' && cart.length > 0 && !hold.isPending) {
      e.preventDefault();
      hold.mutate();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const open = useMutation({
    mutationFn: () =>
      api.call<{ session: Session }>('POST', '/api/v1/counter/sessions', {
        shop: shop?.id,
        openingCash: opening,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['counter', 'session'] }),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const priced = catalogue.data;
  useEffect(() => {
    if (priced === undefined) return;
    const byId = new Map(priced.map((p) => [p.id, p]));
    setCart((lines) =>
      lines.some((l) => (byId.get(l.product.id)?.price ?? l.product.price) !== l.product.price)
        ? lines.map((l) => ({ ...l, product: byId.get(l.product.id) ?? l.product }))
        : lines,
    );
  }, [priced]);
  const askPayment = useMutation({
    mutationFn: (method: number) =>
      api
        .call<{
          reference: string;
          url: string;
          qr: string | null;
          way?: 'qr' | 'phone' | 'terminal';
        }>('POST', '/api/v1/counter/payments', {
          session: session.data?.id,
          method,
          amount: payments[method] ?? '',
          ...((phoneOf[method] ?? '').trim() === '' ? {} : { phone: phoneOf[method] }),
        })
        .then((r) => ({ method, ...r })),
    onSuccess: (r) => {
      setError(null);
      setAskedOf((all) => ({
        ...all,
        [r.method]: {
          reference: r.reference,
          url: r.url,
          qr: r.qr,
          way: r.way ?? 'qr',
          to: (phoneOf[r.method] ?? '').trim(),
          amount: payments[r.method] ?? '',
          state: 'pending',
          error: null,
        },
      }));
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  // The provider's word, asked every two seconds while a payment is pending.
  const pending = Object.entries(askedOf).filter(([, a]) => a.state === 'pending');
  const waiting = pending.length > 0;
  const pendingKey = pending.map(([, a]) => a.reference).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the pending references, not their objects
  useEffect(() => {
    if (pendingKey === '' || session.data?.id === undefined) return;
    const sessionId = session.data.id;
    const timer = setInterval(() => {
      for (const [method, a] of pending)
        void api
          .call<{ state: string; error: string | null }>(
            'GET',
            `/api/v1/counter/payments/${encodeURIComponent(a.reference)}?session=${sessionId}`,
          )
          .then((r) => {
            if (r.state !== 'pending')
              setAskedOf((all) => ({
                ...all,
                [Number(method)]: { ...a, state: r.state, error: r.error },
              }));
          })
          .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [pendingKey, session.data?.id]);
  // A receipt scanned into the search box: its sale comes back, to print again or to refund.
  const findSale = useMutation({
    mutationFn: (name: string) =>
      api.call<{ order: Sale }>('GET', `/api/v1/counter/sales?name=${encodeURIComponent(name)}`),
    onSuccess: (r) => {
      setLastSale(r.order);
      setQuery('');
      setError(null);
    },
    onError: () => setError(t('noSale')),
  });
  const findCustomer = useMutation({
    mutationFn: (typed: string) =>
      api.call<{
        customer?: Customer;
        choices?: { partner: number; name: string; hint: string }[];
      }>('GET', `/api/v1/counter/customers?shop=${shop?.id ?? 0}&q=${encodeURIComponent(typed)}`),
    onSuccess: (r) => {
      setCustomerMissing(false);
      if (r.customer !== undefined) {
        setCustomer(r.customer);
        setCustomerQuery('');
        setCustomerChoices([]);
      } else setCustomerChoices(r.choices ?? []);
    },
    onError: () => {
      setCustomerChoices([]);
      setCustomerMissing(true);
    },
  });
  // A Restaurant tab to pay (`?tab=…&lines=…`): its lines fill the cart once, and the sale says what it pays for.
  const [origin, setOrigin] = useState<{
    kind: 'tab';
    tab: number;
    lines: number[];
    label: string;
  } | null>(null);
  const tabAsked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: filled once, when the catalogue and the session are there
  useEffect(() => {
    if (tabAsked.current || products.length === 0 || sessionId === null) return;
    const params = new URLSearchParams(window.location.search);
    const tab = Number(params.get('tab'));
    if (!Number.isSafeInteger(tab) || tab <= 0) return;
    tabAsked.current = true;
    const only = (params.get('lines') ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    void api
      .call<{
        id: number;
        table: { name: string };
        lines: {
          id: number;
          product: number;
          quantity: string;
          priceUnit: string;
          paid: boolean;
        }[];
      }>('GET', `/api/v1/counter/tabs/${tab}`)
      .then((t) => {
        const byId = new Map(products.map((p) => [p.id, p]));
        const toPay = t.lines.filter((l) => !l.paid && (only.length === 0 || only.includes(l.id)));
        const merged = new Map<number, CartLine>();
        for (const l of toPay) {
          const product = byId.get(l.product);
          if (product === undefined) continue;
          const had = merged.get(l.product);
          const price = Number(l.priceUnit);
          merged.set(l.product, {
            product,
            quantity: (had?.quantity ?? 0) + Number(l.quantity),
            // The price the tab was taken at, when it is not the till's today.
            ...(Math.abs(price - Number(product.price)) > 0.004 ? { price } : {}),
          });
        }
        setCart([...merged.values()]);
        setOrigin({
          kind: 'tab',
          tab: t.id,
          lines: toPay.map((l) => l.id),
          label: t.table.name,
        });
        // Paid at the table already (self-ordering with a provider): counted as that confirmed payment, which the
        // server proves again with the sale. Without that app the address answers nothing.
        void api
          .call<{ prepaid: { method: number; amount: string; reference: string }[] }>(
            'GET',
            `/api/v1/counter/tabs/${t.id}/prepaid`,
          )
          .then((r) => {
            for (const p of r.prepaid) {
              setPayments((all) => ({ ...all, [p.method]: p.amount }));
              setAskedOf((all) => ({
                ...all,
                [p.method]: {
                  reference: p.reference,
                  url: '',
                  qr: null,
                  way: 'qr',
                  to: '',
                  amount: p.amount,
                  state: 'done',
                  error: null,
                },
              }));
            }
          })
          .catch(() => undefined);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [products.length, sessionId]);
  const sell = useMutation({
    mutationFn: async (): Promise<{ order: Sale | null; queued: boolean }> => {
      const body = {
        session: session.data?.id,
        clientId: clientId.current,
        ...(origin === null
          ? {}
          : { origin: { kind: origin.kind, tab: origin.tab, lines: origin.lines } }),
        ...(customer === null ? {} : { partner: customer.partner }),
        lines: cart.map(lineOut),
        // What the server quoted is asked for again with the sale; without a quote, the sale is as shown.
        ...(extras === undefined ? {} : { extras: asked }),
        payments: Object.entries(payments)
          .filter(([, amount]) => Number(amount) > 0)
          .map(([method, amount]) => {
            const proof = askedOf[Number(method)];
            return {
              method: Number(method),
              amount,
              ...(proof === undefined ? {} : { reference: proof.reference }),
            };
          }),
      };
      try {
        const r = await api.call<{ order: Sale }>('POST', '/api/v1/counter/orders', body);
        return { order: r.order, queued: false };
      } catch (error) {
        // Offline: the sale waits on the device, sent in order when the network is back, accepted once by
        // its device reference (offline/queue.ts).
        if (!(error instanceof NetworkError) || offline === undefined) throw error;
        // Something was taken off it by the server: it cannot wait on the device, where nobody can check
        // that the points or the gift card are still there.
        if ((extras?.lines.length ?? 0) > 0) throw new Error(t('needsNetwork'));
        await offline.add({
          kind: 'request',
          method: 'POST',
          path: '/api/v1/counter/orders',
          model: 'pos.order',
          modelLabel: t('cart'),
          recordId: null,
          title: `${t('cart')} ${format.decimal(money(total))}`,
          // Kept as it was paid: nothing is taken off it when it is sent later.
          values: { ...body, extras: undefined },
          etag: null,
        });
        return { order: null, queued: true };
      }
    },
    onSuccess: (r) => {
      if (r.queued) setQueued((n) => n + 1);
      setLastSale(r.order);
      if (origin !== null) {
        setNotice(t('tabPaid', { table: origin.label }));
        setOrigin(null);
        window.history.replaceState(null, '', window.location.pathname);
      }
      const cash = r.order !== null && paidCash(r.order);
      if (r.order !== null && shop?.receiptPrinting === 'always')
        void printReceipt(r.order, true, cash);
      else if (cash) openDrawer();
      setCart([]);
      setAsked({});
      setTyped({});
      setCustomer(null);
      setCustomerQuery('');
      setCustomerMissing(false);
      setPayments({});
      setAskedOf({});
      setPaying(false);
      setError(null);
      clientId.current = crypto.randomUUID();
      void queryClient.invalidateQueries({ queryKey: ['counter', 'session'] });
      backToScan();
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const close = useMutation({
    mutationFn: () =>
      api.call<{ session: Session; report?: Figures }>(
        'POST',
        `/api/v1/counter/sessions/${session.data?.id}/close`,
        {
          closingCash,
          differenceReason: reason,
        },
      ),
    onSuccess: (r) => {
      setClosing(false);
      setLastSale(null);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['counter', 'session'] });
      setClosedInfo(r.session);
      setClosedReport(r.report ?? null);
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const [closedInfo, setClosedInfo] = useState<Session | null>(null);
  // The Z report of the session just closed (RFC 0040 §7).
  const [closedReport, setClosedReport] = useState<Figures | null>(null);
  // The X report: the open session's figures, asked for when shown.
  const [reporting, setReporting] = useState(false);
  const xReport = useQuery({
    queryKey: ['counter', 'report', session.data?.id],
    queryFn: () => api.call<Figures>('GET', `/api/v1/counter/sessions/${session.data?.id}/report`),
    enabled: reporting && session.data !== null && session.data !== undefined,
  });
  // Part of the last sale back: a quantity per line, the reason, paid back by the method chosen.
  const [returning, setReturning] = useState(false);
  const [backQty, setBackQty] = useState<Record<number, string>>({});
  const [backReason, setBackReason] = useState('');
  const [backMethod, setBackMethod] = useState<number | null>(null);
  const returnItems = useMutation({
    mutationFn: (id: number) =>
      api.call<{ order: Sale }>('POST', `/api/v1/counter/orders/${id}/refund`, {
        session: session.data?.id,
        reason: backReason.trim(),
        ...(backMethod === null ? {} : { method: backMethod }),
        lines: Object.entries(backQty)
          .filter(([, q]) => numberOf(q) > 0)
          .map(([product, q]) => ({ product: Number(product), quantity: String(numberOf(q)) })),
      }),
    onSuccess: (r) => {
      setLastSale(r.order);
      if (paidCash(r.order)) openDrawer();
      setReturning(false);
      setBackQty({});
      setBackReason('');
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['counter', 'session'] });
      backToScan();
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const [sendTo, setSendTo] = useState('');
  const [refundReason, setRefundReason] = useState('');
  // The whole last sale taken back, paid back in cash, with its reason.
  const refund = useMutation({
    mutationFn: (id: number) =>
      api.call<{ order: Sale }>('POST', `/api/v1/counter/orders/${id}/refund`, {
        session: session.data?.id,
        reason: refundReason.trim(),
      }),
    onSuccess: (r) => {
      setLastSale(r.order);
      if (paidCash(r.order)) openDrawer();
      setRefundReason('');
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['counter', 'session'] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const [sentNote, setSentNote] = useState<string | null>(null);
  // The receipt by email or text: an address with an @ is an email, anything else a phone number.
  const sendReceipt = useMutation({
    mutationFn: (id: number) =>
      api.call<{ sent: string[] }>('POST', `/api/v1/counter/orders/${id}/receipt`, {
        ...(sendTo.includes('@') ? { email: sendTo.trim() } : { phone: sendTo.trim() }),
      }),
    onSuccess: (r) => {
      setSentNote(t('sent', { how: r.sent.join(', ') }));
      setSendTo('');
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  // Whether a sale was paid, or paid back, in cash: the drawer opens for it.
  const paidCash = (sale: Sale): boolean =>
    (sale.payments ?? []).some(
      (p) =>
        Number(p.amount) !== 0 && shop?.methods.find((m) => m.id === p.method)?.kind === 'cash',
    );
  // The drawer opened through the bridge, when it has one; nothing otherwise.
  const openDrawer = (): void => {
    if (!bridge.devices?.drawer) return;
    bridge.openDrawer().catch((e: unknown) => setError(bridgeProblem(t, e)));
  };
  // On the till's roll through the device bridge when it has a printer (`kick`: the drawer opened with it, for
  // cash); otherwise — or when the shop prints a receipt of its own, such as a Mushak 6.3 receipt — the browser's.
  // `silent`: printed through a hidden frame on the register's printer — the browser's print dialog, or
  // none at all in kiosk printing — instead of a new tab (the shop's *Print the receipt: By itself*).
  const printReceipt = async (sale: Sale, silent = false, kick = false): Promise<void> => {
    if (bridge.devices?.printer) {
      try {
        const roll = await api.call<{ lines: RollLine[] }>(
          'GET',
          `/api/v1/counter/orders/${sale.id}/receipt-lines`,
        );
        await bridge.print(roll.lines, kick && Boolean(bridge.devices.drawer));
        return;
      } catch (e) {
        const status = (e as { problem?: { status?: number } }).problem?.status;
        if (status !== 409) setError(bridgeProblem(t, e));
      }
    }
    if (kick) openDrawer();
    try {
      // The shop's receipt (a Mushak 6.3 receipt where the shop issues them).
      const template = await api.call<{ id: number; name: string }>(
        'GET',
        `/api/v1/counter/orders/${sale.id}/receipt-template`,
      );
      const file = await api.download(`/api/v1/models/pos.order/documents/${template.id}`, {
        ids: [sale.id],
      });
      const url = URL.createObjectURL(file.blob);
      if (silent) {
        const frame = document.createElement('iframe');
        frame.title = t('printReceipt');
        frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
        frame.onload = () => {
          try {
            frame.contentWindow?.focus();
            frame.contentWindow?.print();
          } catch {
            window.open(url, '_blank', 'noopener');
          }
        };
        frame.src = url;
        document.body.appendChild(frame);
        setTimeout(() => {
          frame.remove();
          URL.revokeObjectURL(url);
        }, 60_000);
      } else {
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // A manager's PIN (RFC 0040 §6): whether the person at the register is a manager, and whether they set one.
  const pinState = useQuery({
    queryKey: ['counter', 'pin'],
    queryFn: () => api.call<{ manager: boolean; set: boolean }>('GET', '/api/v1/counter/pin'),
  });
  const isManager = pinState.data?.manager === true;
  const [settingPin, setSettingPin] = useState(false);
  const [newPin, setNewPin] = useState('');
  const savePin = useMutation({
    mutationFn: () => api.call('PUT', '/api/v1/counter/pin', { pin: newPin }),
    onSuccess: () => {
      setSettingPin(false);
      setNewPin('');
      setNotice(t('pinSaved'));
      void queryClient.invalidateQueries({ queryKey: ['counter', 'pin'] });
      backToScan();
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  // A manager's approval: the PIN typed, a problem said in words (wrong — with the tries left —, or paused).
  const [pin, setPin] = useState('');
  const [pinProblem, setPinProblem] = useState<string | null>(null);
  const askManager = async (
    action: 'override' | 'cash_out' | 'void',
    why: string,
  ): Promise<number | null> => {
    try {
      const r = await api.call<{ approval: { id: number; manager: string } }>(
        'POST',
        '/api/v1/counter/approvals',
        { session: sessionId, pin, action, reason: why },
      );
      setPin('');
      setPinProblem(null);
      return r.approval.id;
    } catch (e) {
      const problem = (e as { problem?: { status?: number; triesLeft?: number } }).problem;
      setPin('');
      setPinProblem(
        problem?.status === 429
          ? t('pinPaused')
          : problem?.status === 403 && problem.triesLeft !== undefined
            ? t('pinWrong', { count: problem.triesLeft })
            : e instanceof Error
              ? e.message
              : String(e),
      );
      return null;
    }
  };
  // F5: the selected line's price or discount, with the reason; beyond the cashier's limit, a manager's PIN.
  const [overriding, setOverriding] = useState(false);
  const [overridePrice, setOverridePrice] = useState('');
  const [overrideDiscount, setOverrideDiscount] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const overrideLine = cart.find((l) => l.product.id === selected);
  const openOverride = (): void => {
    if (overrideLine === undefined) return;
    setOverridePrice(String(overrideLine.price ?? Number(overrideLine.product.price)));
    setOverrideDiscount(String(overrideLine.discount ?? 0));
    setOverrideReason(overrideLine.reason ?? '');
    setPin('');
    setPinProblem(null);
    setOverriding(true);
  };
  const overrideNeedsPin = (() => {
    if (overrideLine === undefined || isManager) return false;
    const price = numberOf(overridePrice);
    const discount = numberOf(overrideDiscount || '0');
    return (
      (Number.isFinite(price) && Math.abs(price - Number(overrideLine.product.price)) > 0.004) ||
      discount > Number(shop?.cashierDiscount ?? 0)
    );
  })();
  const applyOverride = async (): Promise<void> => {
    if (overrideLine === undefined) return;
    const price = numberOf(overridePrice);
    const discount = numberOf(overrideDiscount || '0');
    if (!Number.isFinite(price) || price < 0 || !(discount >= 0 && discount <= 100)) {
      setPinProblem(t('overrideInvalid'));
      return;
    }
    const why = overrideReason.trim();
    const changedPrice = Math.abs(price - Number(overrideLine.product.price)) > 0.004;
    if ((changedPrice || discount > 0) && why === '') {
      setPinProblem(t('reasonNeeded'));
      return;
    }
    let approval: number | undefined;
    if (overrideNeedsPin) {
      const got = await askManager('override', why);
      if (got === null) return;
      approval = got;
    }
    setCart((lines) =>
      lines.map((l) => {
        if (l.product.id !== overrideLine.product.id) return l;
        const { price: _p, discount: _d, approval: _a, reason: _r, ...plain } = l;
        return {
          ...plain,
          ...(changedPrice ? { price } : {}),
          ...(discount > 0 ? { discount } : {}),
          ...(approval === undefined ? {} : { approval }),
          ...(changedPrice || discount > 0 ? { reason: why } : {}),
        };
      }),
    );
    setOverriding(false);
    backToScan();
  };
  // F10: cash in (a float) or out (a supplier paid) of the drawer, with the reason; out needs a manager.
  const [cashMoving, setCashMoving] = useState(false);
  const [cashKind, setCashKind] = useState<'in' | 'out'>('in');
  const [cashAmount, setCashAmount] = useState('');
  const [cashReason, setCashReason] = useState('');
  const moveCash = useMutation({
    mutationFn: async () => {
      let approval: number | undefined;
      if (cashKind === 'out' && !isManager) {
        const got = await askManager('cash_out', cashReason.trim());
        if (got === null) return null;
        approval = got;
      }
      return api.call<{ id: number }>('POST', `/api/v1/counter/sessions/${sessionId}/cash`, {
        kind: cashKind,
        amount: String(numberOf(cashAmount)),
        reason: cashReason.trim(),
        ...(approval === undefined ? {} : { approval }),
      });
    },
    onSuccess: (r) => {
      if (r === null) return;
      openDrawer();
      setNotice(
        t(cashKind === 'in' ? 'cashInNote' : 'cashOutNote', {
          amount: format.decimal(String(numberOf(cashAmount))),
        }),
      );
      setCashMoving(false);
      setCashAmount('');
      setCashReason('');
      void queryClient.invalidateQueries({ queryKey: ['counter', 'session'] });
      backToScan();
    },
    onError: (e) => setPinProblem(e instanceof Error ? e.message : String(e)),
  });

  // F9 pressed while the sale was being priced again: the payment opens with the new total.
  const [payNext, setPayNext] = useState(false);
  useEffect(() => {
    if (!payNext || quote.isFetching) return;
    setPayNext(false);
    if (cart.length > 0) setPaying(true);
  }, [payNext, quote.isFetching, cart.length]);
  // Held sales (RFC 0040 §6): F7 puts the sale aside for any register of the shop, Shift+F7 brings one back.
  const [recalling, setRecalling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const held = useQuery({
    queryKey: ['counter', 'held', shop?.id],
    queryFn: () =>
      api
        .call<{ held: Held[] }>('GET', `/api/v1/counter/held?shop=${shop?.id ?? 0}`)
        .then((r) => r.held),
    enabled: shop !== undefined && sessionId !== null,
    refetchInterval: 15_000,
  });
  const clearSale = (): void => {
    setCart([]);
    setCustomer(null);
    setAsked({});
    setTyped({});
    setSelected(null);
    setPayments({});
  };
  // Held without the network (RFC 0040 §6): kept on this device, recalled from it, and handed to the server the
  // next time the register is online — the sale is not lost because the line was down.
  const deviceKey = shop === undefined ? null : `kosh.counter.held.${shop.id}`;
  const [deviceHeld, setDeviceHeld] = useState<DeviceHeld[]>([]);
  useEffect(() => {
    try {
      setDeviceHeld(
        deviceKey === null
          ? []
          : (JSON.parse(localStorage.getItem(deviceKey) ?? '[]') as DeviceHeld[]),
      );
    } catch {
      setDeviceHeld([]);
    }
  }, [deviceKey]);
  const keepOnDevice = (next: DeviceHeld[]): void => {
    setDeviceHeld(next);
    try {
      if (deviceKey !== null) localStorage.setItem(deviceKey, JSON.stringify(next));
    } catch {
      // Without storage the sale stays held in this page until it is reloaded.
    }
  };
  const heldPayload = () => ({
    session: sessionId,
    label:
      customer?.name ?? t('heldLabel', { n: (held.data?.length ?? 0) + deviceHeld.length + 1 }),
    partner: customer?.partner ?? null,
    lines: cart.map((l) => ({ product: l.product.id, quantity: String(l.quantity) })),
    total: money(total),
  });
  const hold = useMutation({
    mutationFn: () => api.call<{ held: Held }>('POST', '/api/v1/counter/held', heldPayload()),
    onSuccess: (r) => {
      clearSale();
      setError(null);
      setNotice(t('heldNote', { label: r.held.label }));
      void queryClient.invalidateQueries({ queryKey: ['counter', 'held'] });
      backToScan();
    },
    onError: (e) => {
      if (!(e instanceof NetworkError)) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      const payload = heldPayload();
      keepOnDevice([
        ...deviceHeld,
        {
          local: crypto.randomUUID(),
          label: payload.label,
          partner: payload.partner,
          partnerName: customer?.name ?? null,
          lines: payload.lines,
          total: payload.total,
          heldAt: new Date().toISOString(),
        },
      ]);
      clearSale();
      setError(null);
      setNotice(t('heldOffline', { label: payload.label }));
      backToScan();
    },
  });
  // Online again: what was held on this device goes to the server, one by one, and leaves the device once there.
  const handing = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: handed over when the server answers again
  useEffect(() => {
    if (!held.isSuccess || held.isFetching || deviceHeld.length === 0 || sessionId === null) return;
    if (handing.current) return;
    handing.current = true;
    void (async () => {
      let left = deviceHeld;
      for (const d of deviceHeld) {
        try {
          await api.call('POST', '/api/v1/counter/held', {
            session: sessionId,
            label: d.label,
            partner: d.partner,
            lines: d.lines,
            total: d.total,
          });
          left = left.filter((x) => x.local !== d.local);
        } catch {
          break;
        }
      }
      keepOnDevice(left);
      handing.current = false;
      void queryClient.invalidateQueries({ queryKey: ['counter', 'held'] });
    })();
  }, [held.isSuccess, held.dataUpdatedAt, deviceHeld.length, sessionId]);
  // A held sale nobody came back for, voided with the reason and a manager's PIN (RFC 0040 §6).
  const [voiding, setVoiding] = useState<Held | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const voidHeld = useMutation({
    mutationFn: async (h: Held) => {
      let approval: number | undefined;
      if (!isManager) {
        const got = await askManager('void', voidReason.trim());
        if (got === null) return null;
        approval = got;
      }
      return api.call('POST', `/api/v1/counter/held/${h.id}/void`, {
        session: sessionId,
        reason: voidReason.trim(),
        ...(approval === undefined ? {} : { approval }),
      });
    },
    onSuccess: (r, h) => {
      if (r === null) return;
      setVoiding(null);
      setVoidReason('');
      setNotice(t('voidedNote', { label: h.label }));
      void queryClient.invalidateQueries({ queryKey: ['counter', 'held'] });
    },
    onError: (e) => setPinProblem(e instanceof Error ? e.message : String(e)),
  });
  // A sale held on this device brought back, without the server.
  const recallFromDevice = (d: DeviceHeld): void => {
    const byId = new Map(products.map((p) => [p.id, p]));
    const lines = d.lines.flatMap((l) => {
      const product = byId.get(l.product);
      return product === undefined ? [] : [{ product, quantity: Number(l.quantity) }];
    });
    setCart(lines);
    setSelected(lines.at(-1)?.product.id ?? null);
    if (d.partner !== null)
      setCustomer({
        partner: d.partner,
        name: d.partnerName ?? d.label,
        note: null,
        ownPrices: false,
      });
    keepOnDevice(deviceHeld.filter((x) => x.local !== d.local));
    setNotice(t('recalledNote', { label: d.label }));
    setRecalling(false);
    backToScan();
  };
  const recall = useMutation({
    mutationFn: (id: number) =>
      api.call<{ held: Held }>('POST', `/api/v1/counter/held/${id}/recall`),
    onSuccess: (r) => {
      const byId = new Map(products.map((p) => [p.id, p]));
      const lines = r.held.lines.flatMap((l) => {
        const product = byId.get(l.product);
        return product === undefined ? [] : [{ product, quantity: Number(l.quantity) }];
      });
      setCart(lines);
      setSelected(lines.at(-1)?.product.id ?? null);
      if (r.held.partner !== null)
        setCustomer({
          partner: r.held.partner,
          name: r.held.partnerName ?? r.held.label,
          note: null,
          ownPrices: false,
        });
      setError(lines.length < r.held.lines.length ? t('recalledMissing') : null);
      setNotice(t('recalledNote', { label: r.held.label }));
      setRecalling(false);
      void queryClient.invalidateQueries({ queryKey: ['counter', 'held'] });
      backToScan();
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : String(e));
      void queryClient.invalidateQueries({ queryKey: ['counter', 'held'] });
    },
  });
  // Price check (F6): an item scanned or typed shows its price; nothing joins the sale.
  const [checking, setChecking] = useState(false);
  const [checkQuery, setCheckQuery] = useState('');
  const [checked, setChecked] = useState<
    { readonly product: Product; readonly quantity: number } | 'none' | null
  >(null);
  const priceCheck = (typed: string): void => {
    const q = typed.trim();
    if (q === '') return;
    const label = shop?.scale === undefined ? null : readScaleBarcode(q, shop.scale);
    if (label !== null) {
      const item = products.find((p) => codeMatches(p.code, label.item));
      setChecked(
        item === undefined
          ? 'none'
          : {
              product: item,
              quantity:
                label.kind === 'weight'
                  ? label.value
                  : Math.round((label.value / (Number(item.price) || 1)) * 1000) / 1000,
            },
      );
    } else {
      const lower = q.toLowerCase();
      const item =
        products.find(
          (p) =>
            (p.barcode ?? '').toLowerCase() === lower || (p.code ?? '').toLowerCase() === lower,
        ) ?? products.find((p) => p.name.toLowerCase().includes(lower));
      setChecked(item === undefined ? 'none' : { product: item, quantity: 1 });
    }
    setCheckQuery('');
  };
  // What the shop has of the item checked, when Stockroom is there (`pos_stock`); nothing said otherwise.
  const checkedId = checked !== null && checked !== 'none' ? checked.product.id : null;
  const checkedStock = useQuery({
    queryKey: ['counter', 'stock', shop?.id, checkedId],
    queryFn: () =>
      api.call<{ onHand: string | null; warehouse: string | null }>(
        'GET',
        `/api/v1/counter/stock?shop=${shop?.id ?? 0}&product=${checkedId ?? 0}`,
      ),
    enabled: checking && checkedId !== null && shop !== undefined,
    retry: false,
    staleTime: 10_000,
  });
  // The customer display (RFC 0040 §5): on when this register opened one; what it shows goes at once to a window
  // on this device and, a moment later, to the server for a screen elsewhere.
  const displayKey = sessionId === null ? null : `kosh.counter.display.${sessionId}`;
  const [displayOn, setDisplayOn] = useState(false);
  useEffect(() => {
    try {
      setDisplayOn(displayKey !== null && localStorage.getItem(displayKey) === '1');
    } catch {
      setDisplayOn(false);
    }
  }, [displayKey]);
  const openDisplay = (): void => {
    if (sessionId === null) return;
    try {
      if (displayKey !== null) localStorage.setItem(displayKey, '1');
    } catch {
      // Without storage the display stays on until the page is reloaded.
    }
    setDisplayOn(true);
    window.open(
      `/counter/a/counter.action_display?session=${sessionId}`,
      'kosh-customer-display',
      'popup,width=1024,height=768',
    );
  };
  // The last thing shown: a display window opened later asks for it ("hello") and has it at once.
  const lastShows = useRef<Shows | null>(null);
  useEffect(() => {
    if (!displayOn || sessionId === null) return;
    try {
      const channel = new BroadcastChannel(displayChannel(sessionId));
      channel.onmessage = (e: MessageEvent<{ hello?: boolean }>) => {
        if (e.data?.hello === true && lastShows.current !== null)
          channel.postMessage(lastShows.current);
      };
      return () => channel.close();
    } catch {
      return undefined;
    }
  }, [displayOn, sessionId]);
  const waitingQr = Object.values(askedOf).find((a) => a.qr !== null && a.state === 'pending')?.qr;
  const showsKey = JSON.stringify([
    cartKey,
    money(total),
    extras?.lines.length ?? 0,
    paying,
    money(paid),
    lastSale?.id ?? null,
    waitingQr ?? null,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it shows is summed up by `showsKey`
  useEffect(() => {
    if (!displayOn || sessionId === null) return;
    const shows: Shows = {
      at: Date.now(),
      stage:
        cart.length > 0
          ? paying
            ? 'paying'
            : 'sale'
          : lastSale !== null && Number(lastSale.total) > 0
            ? 'done'
            : 'idle',
      lines: cart.map((l) => ({
        name: l.product.name,
        quantity: l.quantity,
        amount: money(lineAmount(l, shop?.pricesIncludeTax ?? true)),
      })),
      savings: money(
        extras === undefined
          ? 0
          : extras.lines.reduce((sum, l) => sum + Math.abs(Number(l.amount) || 0), 0),
      ),
      total: cart.length > 0 ? money(total) : (lastSale?.total ?? '0'),
      ...(paying ? { paid: money(paid), change: money(change), qr: waitingQr ?? null } : {}),
      ...(cart.length === 0 && lastSale !== null ? { change: lastSale.change } : {}),
    };
    lastShows.current = shows;
    try {
      const channel = new BroadcastChannel(displayChannel(sessionId));
      channel.postMessage(shows);
      channel.close();
    } catch {
      // No BroadcastChannel: the server's copy reaches the display.
    }
    const timer = setTimeout(() => {
      void api
        .call('PUT', `/api/v1/counter/sessions/${sessionId}/display`, { shows })
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [displayOn, sessionId, showsKey]);

  if (shops.isPending) return <Spinner label={t('loading')} />;
  if ((shops.data ?? []).length === 0) return <Alert tone="info">{t('noShops')}</Alert>;
  if (shop === undefined)
    return (
      <div className="grid gap-3">
        <h2 className="text-base font-semibold">{t('chooseShop')}</h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
          {(shops.data ?? []).map((s) => (
            <Button key={s.id} size="sm" variant="secondary" onClick={() => setShopId(s.id)}>
              {s.name}
            </Button>
          ))}
        </div>
      </div>
    );
  if (session.isPending) return <Spinner label={t('loading')} />;
  if (session.data === null || session.data === undefined)
    return (
      <div className="mx-auto grid max-w-sm gap-3">
        <h2 className="text-base font-semibold">{t('openSession', { shop: shop.name })}</h2>
        {closedInfo === null ? null : (
          <Alert tone="info">
            {t('closedSummary', {
              name: closedInfo.name,
              total: format.decimal(closedInfo.total),
              difference: format.decimal(closedInfo.closingDifference ?? '0'),
            })}
          </Alert>
        )}
        {closedReport === null ? null : (
          <section aria-label={t('zReport')} className="grid gap-2 rounded-lg border p-3">
            <h3 className="font-semibold">
              {t('zReport')} {closedReport.name}
            </h3>
            <ReportView figures={closedReport} t={t} format={format} />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => printFigures(closedReport, t, format)}
            >
              {t('printReport')}
            </Button>
          </section>
        )}
        <div className="grid gap-1">
          <Label htmlFor="counter-opening">{t('openingCash')}</Label>
          <Input
            id="counter-opening"
            inputMode="decimal"
            value={opening}
            onChange={(e) => setOpening(e.target.value)}
          />
        </div>
        {error === null ? null : <Alert>{error}</Alert>}
        <Button variant="primary" busy={open.isPending} onClick={() => open.mutate()}>
          {t('open')}
        </Button>
      </div>
    );

  const current = session.data;
  const pricesIncludeTax = shop.pricesIncludeTax;
  // The payment (RFC 0040 §4): notes tapped add up the cash handed over; Exact takes what is left in cash.
  const cashMethod = shop.methods.find((m) => m.kind === 'cash' && m.provider !== true);
  const notes = shop.cashNotes ?? [];
  const otherThan = (id: number) =>
    Object.entries(payments)
      .filter(([k]) => Number(k) !== id)
      .reduce((sum, [, v]) => sum + (Number(v) || 0), 0);
  // After a tap the cursor is back in the cash box, so Enter confirms instead of tapping again.
  const toCashBox = (): void => {
    if (cashMethod !== undefined)
      setTimeout(() => document.getElementById(`pay-${cashMethod.id}`)?.focus(), 0);
  };
  const addCash = (amount: number): void => {
    if (cashMethod === undefined) return;
    setPayments((all) => ({
      ...all,
      [cashMethod.id]: money((Number(all[cashMethod.id]) || 0) + amount),
    }));
    toCashBox();
  };
  const exactCash = (): void => {
    if (cashMethod === undefined) return;
    setPayments((all) => ({
      ...all,
      [cashMethod.id]: money(Math.max(0, total - otherThan(cashMethod.id))),
    }));
    toCashBox();
  };
  // C or M: the rest of the sale to the first card or mobile method.
  const restTo = (kind: string): void => {
    const method = shop.methods.find((m) => m.kind === kind);
    if (method === undefined) return;
    setPayments((all) => ({
      ...all,
      [method.id]: money(Math.max(0, total - otherThan(method.id))),
    }));
    setTimeout(() => document.getElementById(`pay-${method.id}`)?.focus(), 0);
  };
  const onPayKey = (e: { key: string; target: EventTarget; preventDefault(): void }): void => {
    // Amounts have no letters: E, C and M are keys even in the boxes; digits only outside them.
    const typing = (e.target as HTMLElement).tagName === 'INPUT';
    const index = Number(e.key) - 1;
    if (!typing && /^[1-9]$/.test(e.key) && index < notes.length) {
      e.preventDefault();
      addCash(Number(notes[index]));
    } else if (e.key === 'e' || e.key === 'E') {
      e.preventDefault();
      exactCash();
    } else if (e.key === 'c' || e.key === 'C') {
      e.preventDefault();
      restTo('card');
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      restTo('mobile');
    }
  };
  const items = cart.reduce((sum, l) => sum + l.quantity, 0);
  const savings =
    extras === undefined ? 0 : extras.lines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  const tax = cart.reduce((sum, l) => sum + lineTax(l, pricesIncludeTax), 0);
  const byId = new Map(products.map((p) => [p.id, p]));
  const quickKeys = (shop.quickKeys ?? [])
    .map((id) => byId.get(id))
    .filter((p): p is Product => p !== undefined);
  const categories = [
    ...new Set(products.map((p) => p.category).filter((c): c is string => c !== null)),
  ].sort();
  const browsed = shown.filter(
    (tile) =>
      category === null ||
      (tile.kind === 'product' ? tile.product.category : tile.variants[0]?.category) === category,
  );
  const tileOf = (tile: Tile, onPick: () => void) => {
    const p = tile.kind === 'product' ? tile.product : null;
    const fam = tile.kind === 'family' ? tile : null;
    const name = fam !== null ? fam.name : (p?.name ?? '');
    const image = fam !== null ? fam.image : (p?.image ?? null);
    const price =
      fam !== null
        ? t('variantsFrom', { price: format.decimal(fam.from) })
        : format.decimal(p?.price ?? '0');
    return (
      <li key={tile.kind === 'product' ? tile.product.id : `family-${tile.id}`}>
        <button
          type="button"
          className="grid w-full gap-1 rounded-lg border bg-surface p-2 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onPick}
        >
          {image === null ? (
            <span className="aspect-square w-full rounded bg-muted" aria-hidden />
          ) : (
            <img
              src={`/api/v1/attachments/${image}/download?inline=true&w=256`}
              alt=""
              className="aspect-square w-full rounded object-cover"
            />
          )}
          <span className="line-clamp-2 text-sm font-medium">{name}</span>
          <span className="tabular-nums text-xs text-muted-foreground">{price}</span>
          {fam !== null ? (
            <span className="text-xs text-muted-foreground">
              {t('variantCount', { count: fam.variants.length })}
            </span>
          ) : null}
        </button>
      </li>
    );
  };
  const pick = (tile: Tile): void => {
    if (tile.kind === 'family') setFamily(tile);
    else add(tile.product, multiplier ?? 1);
    setMultiplier(null);
    setQuery('');
    backToScan();
  };
  const key = (label: string) => (
    <kbd
      aria-hidden
      className="ms-2 rounded border border-current/30 px-1 font-mono text-[0.7rem] font-normal opacity-70"
    >
      {label}
    </kbd>
  );
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_23rem]">
      <section aria-label={t('cart')} className="grid min-w-0 content-start gap-3">
        {/* The scan box: a scanner types into it and sends Enter; it has the focus after every action. */}
        <div className="relative">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1">
              {multiplier === null ? null : (
                <span
                  aria-live="polite"
                  className="absolute inset-y-0 start-2 my-auto h-fit rounded bg-primary px-1.5 py-0.5 text-xs font-semibold text-primary-foreground tabular-nums"
                >
                  {t('times', { n: format.decimal(String(multiplier)) })}
                </span>
              )}
              <Input
                ref={search}
                aria-label={t('search')}
                placeholder={t('searchHint')}
                value={query}
                autoComplete="off"
                aria-controls="counter-results"
                aria-expanded={results.length > 0}
                role="combobox"
                aria-activedescendant={
                  results.length > 0 ? `counter-result-${resultIndex}` : undefined
                }
                onChange={(e) => onSearchChange(e.target.value)}
                onKeyDown={onSearchKey}
                className={`h-12 text-lg ${multiplier === null ? '' : 'ps-14'}`}
              />
            </div>
            <Button variant="secondary" onClick={() => setBrowsing(true)}>
              {t('browse')}
              {key('F3')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setChecked(null);
                setChecking(true);
              }}
            >
              {t('priceCheck')}
              {key('F6')}
            </Button>
          </div>
          {results.length === 0 ? null : (
            <ul
              id="counter-results"
              aria-label={t('matches')}
              className="absolute inset-x-0 top-full z-20 mt-1 grid gap-0.5 rounded-lg border bg-surface p-1 shadow-lg"
            >
              {results.map((tile, i) => {
                const name = tile.kind === 'product' ? tile.product.name : tile.name;
                const price =
                  tile.kind === 'product'
                    ? format.decimal(tile.product.price)
                    : t('variantsFrom', { price: format.decimal(tile.from) });
                return (
                  <li key={tile.kind === 'product' ? tile.product.id : `family-${tile.id}`}>
                    <button
                      id={`counter-result-${i}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(tile)}
                      className={`flex w-full items-baseline justify-between gap-3 rounded px-2 py-1.5 text-start text-sm hover:bg-muted ${i === resultIndex ? 'bg-muted' : ''}`}
                    >
                      <span className="truncate">{name}</span>
                      <span className="tabular-nums text-muted-foreground">{price}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* The sale: the screen of a supermarket's register. */}
        <div className="overflow-hidden rounded-lg border bg-surface">
          {cart.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">{t('emptyCart')}</p>
          ) : (
            <table className="w-full table-fixed text-sm">
              <caption className="sr-only">{t('cart')}</caption>
              <colgroup>
                <col className="w-10" />
                <col />
                <col className="w-36" />
                <col className="hidden w-24 sm:table-column" />
                <col className="w-28" />
                <col className="w-10" />
              </colgroup>
              <thead className="bg-muted text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-2 py-2 text-start">
                    #
                  </th>
                  <th scope="col" className="px-2 py-2 text-start">
                    {t('item')}
                  </th>
                  <th scope="col" className="px-2 py-2 text-center">
                    {t('qty')}
                  </th>
                  <th scope="col" className="hidden px-2 py-2 text-end sm:table-cell">
                    {t('price')}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end">
                    {t('amount')}
                  </th>
                  <th scope="col" className="px-2 py-2">
                    <span className="sr-only">{t('removeColumn')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {cart.map((l, index) => (
                  <CartRow
                    key={l.product.id}
                    line={l}
                    index={index}
                    selected={l.product.id === selected}
                    pricesIncludeTax={pricesIncludeTax}
                    actions={cartActions}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>

        {quickKeys.length === 0 ? null : (
          // biome-ignore lint/a11y/useSemanticElements: a named group of buttons, not a form's fieldset
          <div role="group" aria-label={t('quickKeys')} className="flex flex-wrap gap-2">
            {quickKeys.map((p) => (
              <Button
                key={p.id}
                variant="secondary"
                className="h-12 min-w-28"
                onClick={() => pick({ kind: 'product', product: p })}
              >
                <span className="grid text-start leading-tight">
                  <span className="font-medium">{p.name}</span>
                  <span className="text-xs tabular-nums opacity-70">{format.decimal(p.price)}</span>
                </span>
              </Button>
            ))}
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          {t('sessionLine', {
            name: current.name,
            count: current.orderCount,
            total: format.decimal(current.total),
          })}
          {' · '}
          <button
            type="button"
            className="underline-offset-2 hover:underline"
            onClick={() => setClosing(true)}
          >
            {t('closeSession')}
          </button>
        </p>

        <Dialog
          open={browsing}
          onOpenChange={(o) => {
            setBrowsing(o);
            if (!o) backToScan();
          }}
          title={t('browse')}
        >
          <div className="grid gap-3">
            {categories.length === 0 ? null : (
              // biome-ignore lint/a11y/useSemanticElements: a named group of filters, not a form's fieldset
              <div role="group" aria-label={t('categories')} className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  variant={category === null ? 'primary' : 'ghost'}
                  aria-pressed={category === null}
                  onClick={() => setCategory(null)}
                >
                  {t('allCategories')}
                </Button>
                {categories.map((c) => (
                  <Button
                    key={c}
                    size="sm"
                    variant={category === c ? 'primary' : 'ghost'}
                    aria-pressed={category === c}
                    onClick={() => setCategory(c)}
                  >
                    {c}
                  </Button>
                ))}
              </div>
            )}
            {catalogue.isPending ? <Spinner label={t('loading')} /> : null}
            <ul className="grid max-h-[60vh] grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2 overflow-y-auto">
              {browsed.map((tile) =>
                tileOf(tile, () => {
                  setBrowsing(false);
                  pick(tile);
                }),
              )}
            </ul>
          </div>
        </Dialog>
        <Dialog
          open={returning && lastSale !== null}
          onOpenChange={(o) => {
            setReturning(o);
            if (!o) backToScan();
          }}
          title={t('returnTitle', { name: lastSale?.name ?? '' })}
        >
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (lastSale !== null && !returnItems.isPending) returnItems.mutate(lastSale.id);
            }}
          >
            <ul className="grid gap-2">
              {(lastSale?.lines ?? []).map((l) => {
                const left = Number(l.quantity) - Number(l.returned ?? 0);
                return (
                  <li key={l.product} className="grid grid-cols-[1fr_6rem] items-center gap-2">
                    <span>
                      {l.name}
                      <span className="block text-xs text-muted-foreground">
                        {t('returnLeft', {
                          sold: format.decimal(l.quantity),
                          left: format.decimal(String(left)),
                        })}
                      </span>
                    </span>
                    <Input
                      aria-label={t('backOf', { name: l.name })}
                      inputMode="decimal"
                      disabled={left <= 0}
                      value={backQty[l.product] ?? ''}
                      onChange={(e) => setBackQty({ ...backQty, [l.product]: e.target.value })}
                    />
                  </li>
                );
              })}
            </ul>
            <div className="grid gap-1">
              <Label htmlFor="return-method">{t('returnMethod')}</Label>
              <select
                id="return-method"
                className="h-9 rounded-md border bg-surface px-2"
                value={backMethod ?? ''}
                onChange={(e) =>
                  setBackMethod(e.target.value === '' ? null : Number(e.target.value))
                }
              >
                <option value="">{t('returnCash')}</option>
                {shop.methods
                  .filter((m) => m.provider !== true)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="return-reason">{t('refundReason')}</Label>
              <Input
                id="return-reason"
                value={backReason}
                maxLength={200}
                onChange={(e) => setBackReason(e.target.value)}
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              disabled={
                returnItems.isPending ||
                backReason.trim() === '' ||
                !Object.values(backQty).some((q) => numberOf(q) > 0)
              }
            >
              {t('returnConfirm')}
            </Button>
          </form>
        </Dialog>
        <BridgeDialog
          open={bridging}
          onOpenChange={(o) => {
            setBridging(o);
            if (!o) backToScan();
          }}
          bridge={bridge}
        />
        <Dialog
          open={reporting}
          onOpenChange={(o) => {
            setReporting(o);
            if (!o) backToScan();
          }}
          title={t('xReport')}
        >
          {xReport.data === undefined ? (
            <Spinner label={t('loading')} />
          ) : (
            <div className="grid gap-3">
              <ReportView figures={xReport.data} t={t} format={format} />
              <Button
                variant="secondary"
                onClick={() => {
                  if (xReport.data !== undefined) printFigures(xReport.data, t, format);
                }}
              >
                {t('printReport')}
              </Button>
            </div>
          )}
        </Dialog>
        <Dialog
          open={overriding}
          onOpenChange={(o) => {
            setOverriding(o);
            if (!o) backToScan();
          }}
          title={t('overrideTitle', { name: overrideLine?.product.name ?? '' })}
        >
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void applyOverride();
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1">
                <Label htmlFor="override-price">{t('overridePrice')}</Label>
                <Input
                  id="override-price"
                  inputMode="decimal"
                  autoFocus
                  value={overridePrice}
                  onChange={(e) => setOverridePrice(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="override-discount">{t('overrideDiscount')}</Label>
                <Input
                  id="override-discount"
                  inputMode="decimal"
                  value={overrideDiscount}
                  onChange={(e) => setOverrideDiscount(e.target.value)}
                />
              </div>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="override-reason">{t('overrideReason')}</Label>
              <Input
                id="override-reason"
                value={overrideReason}
                maxLength={200}
                onChange={(e) => setOverrideReason(e.target.value)}
              />
            </div>
            {overrideNeedsPin ? (
              <div className="grid gap-1">
                <Label htmlFor="override-pin">{t('managerPin')}</Label>
                <Input
                  id="override-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                />
                <p className="text-xs text-muted-foreground">
                  {t('pinNeeded', {
                    limit: format.decimal(shop?.cashierDiscount ?? '0'),
                  })}
                </p>
              </div>
            ) : null}
            {pinProblem === null ? null : <Alert tone="danger">{pinProblem}</Alert>}
            <Button type="submit" variant="primary">
              {t('apply')}
            </Button>
          </form>
        </Dialog>
        <Dialog
          open={cashMoving}
          onOpenChange={(o) => {
            setCashMoving(o);
            if (!o) backToScan();
          }}
          title={t('cashMove')}
        >
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!moveCash.isPending) moveCash.mutate();
            }}
          >
            {/* biome-ignore lint/a11y/useSemanticElements: two buttons that choose, not a form's fieldset */}
            <div role="group" aria-label={t('cashMove')} className="grid grid-cols-2 gap-2">
              {(['in', 'out'] as const).map((k) => (
                <Button
                  key={k}
                  type="button"
                  variant={cashKind === k ? 'primary' : 'secondary'}
                  aria-pressed={cashKind === k}
                  onClick={() => setCashKind(k)}
                >
                  {t(k === 'in' ? 'cashIn' : 'cashOut')}
                </Button>
              ))}
            </div>
            <div className="grid gap-1">
              <Label htmlFor="cash-amount">{t('cashAmount')}</Label>
              <Input
                id="cash-amount"
                inputMode="decimal"
                autoFocus
                value={cashAmount}
                onChange={(e) => setCashAmount(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="cash-reason">{t('cashReason')}</Label>
              <Input
                id="cash-reason"
                value={cashReason}
                maxLength={200}
                onChange={(e) => setCashReason(e.target.value)}
              />
            </div>
            {cashKind === 'out' && !isManager ? (
              <div className="grid gap-1">
                <Label htmlFor="cash-pin">{t('managerPin')}</Label>
                <Input
                  id="cash-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                />
              </div>
            ) : null}
            {pinProblem === null ? null : <Alert tone="danger">{pinProblem}</Alert>}
            <Button
              type="submit"
              variant="primary"
              disabled={
                moveCash.isPending || !(numberOf(cashAmount) > 0) || cashReason.trim() === ''
              }
            >
              {t(cashKind === 'in' ? 'cashIn' : 'cashOut')}
            </Button>
          </form>
        </Dialog>
        <Dialog
          open={settingPin}
          onOpenChange={(o) => {
            setSettingPin(o);
            if (!o) backToScan();
          }}
          title={pinState.data?.set === true ? t('changePin') : t('setPin')}
        >
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!savePin.isPending) savePin.mutate();
            }}
          >
            <div className="grid gap-1">
              <Label htmlFor="new-pin">{t('newPin')}</Label>
              <Input
                id="new-pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                autoFocus
                maxLength={6}
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
              />
              <p className="text-xs text-muted-foreground">{t('pinRules')}</p>
            </div>
            <Button type="submit" variant="primary" disabled={newPin.length < 4}>
              {t('savePin')}
            </Button>
          </form>
        </Dialog>
        <Dialog
          open={checking}
          onOpenChange={(o) => {
            setChecking(o);
            if (!o) backToScan();
          }}
          title={t('priceCheck')}
        >
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              priceCheck(checkQuery);
            }}
          >
            <Input
              autoFocus
              aria-label={t('priceCheckBox')}
              placeholder={t('priceCheckHint')}
              value={checkQuery}
              autoComplete="off"
              onChange={(e) => setCheckQuery(e.target.value)}
              className="h-12 text-lg"
            />
            {checked === null ? null : checked === 'none' ? (
              <Alert tone="warning">{t('priceCheckNone')}</Alert>
            ) : (
              <output
                aria-label={t('priceCheckResult')}
                className="grid gap-1 rounded-lg border p-3"
              >
                <span className="text-lg font-semibold">{checked.product.name}</span>
                <span className="text-3xl font-bold tabular-nums">
                  {format.decimal(checked.product.price)}
                </span>
                {checked.quantity === 1 ? null : (
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {t('priceCheckLabel', {
                      quantity: format.decimal(String(checked.quantity)),
                      amount: format.decimal(
                        money(checked.quantity * Number(checked.product.price)),
                      ),
                    })}
                  </span>
                )}
                {checkedStock.data?.onHand === null || checkedStock.data === undefined ? null : (
                  <span className="text-sm tabular-nums">
                    {t('onHand', {
                      quantity: format.decimal(checkedStock.data.onHand),
                      uom: checked.product.uom ?? '',
                    })}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">
                  {[checked.product.code, checked.product.barcode].filter(Boolean).join(' · ')}
                </span>
              </output>
            )}
            <p className="text-xs text-muted-foreground">{t('priceCheckNote')}</p>
          </form>
        </Dialog>
        <Dialog
          open={recalling}
          onOpenChange={(o) => {
            setRecalling(o);
            if (!o) backToScan();
          }}
          title={t('heldTitle')}
        >
          {(held.data ?? []).length === 0 && deviceHeld.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noHeld')}</p>
          ) : (
            <ul aria-label={t('heldTitle')} className="grid gap-2">
              {deviceHeld.map((d) => (
                <li key={d.local}>
                  <Button
                    variant="secondary"
                    className="h-auto w-full justify-between gap-3 py-2 text-start"
                    onClick={() => recallFromDevice(d)}
                  >
                    <span className="grid">
                      <span className="font-semibold">{d.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {t('heldOnDevice', {
                          count: d.lines.length,
                          at: format.datetime(d.heldAt),
                        })}
                      </span>
                    </span>
                    <span className="text-lg font-semibold tabular-nums">
                      {format.decimal(d.total)}
                    </span>
                  </Button>
                </li>
              ))}
              {(held.data ?? []).map((h) => (
                <li key={h.id}>
                  <Button
                    variant="secondary"
                    className="h-auto w-full justify-between gap-3 py-2 text-start"
                    disabled={recall.isPending}
                    onClick={() => recall.mutate(h.id)}
                  >
                    <span className="grid">
                      <span className="font-semibold">{h.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {t('heldWhat', {
                          count: h.lines.length,
                          by: h.heldBy ?? '',
                          at: h.heldAt === null ? '' : format.datetime(h.heldAt),
                        })}
                      </span>
                    </span>
                    <span className="text-lg font-semibold tabular-nums">
                      {format.decimal(h.total)}
                    </span>
                  </Button>
                  {voiding?.id === h.id ? (
                    <form
                      className="mt-2 grid gap-2 rounded-md border p-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!voidHeld.isPending) voidHeld.mutate(h);
                      }}
                    >
                      <Input
                        aria-label={t('voidReason')}
                        placeholder={t('voidReason')}
                        value={voidReason}
                        maxLength={200}
                        onChange={(e) => setVoidReason(e.target.value)}
                      />
                      {isManager ? null : (
                        <Input
                          aria-label={t('managerPin')}
                          placeholder={t('managerPin')}
                          type="password"
                          inputMode="numeric"
                          autoComplete="off"
                          maxLength={6}
                          value={pin}
                          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                        />
                      )}
                      {pinProblem === null ? null : <Alert tone="danger">{pinProblem}</Alert>}
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        disabled={voidReason.trim() === '' || voidHeld.isPending}
                      >
                        {t('voidConfirm')}
                      </Button>
                    </form>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="mt-1"
                      aria-label={t('voidHeld', { label: h.label })}
                      onClick={() => {
                        setVoiding(h);
                        setVoidReason('');
                        setPin('');
                        setPinProblem(null);
                      }}
                    >
                      {t('void')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Dialog>
        <Dialog
          open={family !== null}
          onOpenChange={(o) => {
            if (!o) {
              setFamily(null);
              backToScan();
            }
          }}
          title={t('chooseVariant', { name: family?.name ?? '' })}
        >
          <ul className="grid gap-1">
            {(family?.variants ?? []).map((v) => (
              <li key={v.id}>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-between"
                  onClick={() => {
                    add(v, multiplier ?? 1);
                    setMultiplier(null);
                    setQuery('');
                    setFamily(null);
                    setBrowsing(false);
                    backToScan();
                  }}
                >
                  <span>{v.values.join(' / ') || v.name}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {format.decimal(v.price)}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </Dialog>
      </section>

      <aside aria-label={t('summary')} className="grid content-start gap-3">
        {customer === null ? (
          <form
            className="grid gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (customerQuery.trim().length >= 3) findCustomer.mutate(customerQuery.trim());
            }}
          >
            <div className="flex gap-2">
              <Input
                ref={customerBox}
                aria-label={t('customer')}
                placeholder={t('customerHint')}
                value={customerQuery}
                onChange={(e) => {
                  setCustomerQuery(e.target.value);
                  setCustomerMissing(false);
                  setCustomerChoices([]);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') backToScan();
                }}
              />
              <Button
                type="submit"
                disabled={customerQuery.trim().length < 3}
                busy={findCustomer.isPending}
              >
                {t('findCustomer')}
              </Button>
            </div>
            {customerMissing ? (
              <p role="alert" className="text-xs text-muted-foreground">
                {t('noCustomer')}
              </p>
            ) : null}
            {customerChoices.length > 0 ? (
              <ul aria-label={t('chooseCustomer')} className="grid gap-1">
                {customerChoices.map((c) => (
                  <li key={c.partner}>
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-auto w-full justify-between gap-2 py-1.5 text-left"
                      onClick={() => findCustomer.mutate(`partner:${c.partner}`)}
                    >
                      <span className="truncate">{c.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{c.hint}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </form>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: a named group of the sale, not a form's fieldset
          <div
            role="group"
            aria-label={t('customer')}
            className="flex items-center justify-between gap-2 rounded-lg border bg-surface p-2 text-sm"
          >
            <span>
              <span className="font-semibold">{customer.name}</span>
              {customer.note === null ? null : (
                <span className="block text-xs text-muted-foreground">{customer.note}</span>
              )}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setCustomer(null)}>
              {t('clearCustomer')}
            </Button>
          </div>
        )}

        <div className="grid gap-1.5 rounded-lg border bg-surface p-3 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('items')}</span>
            <span className="tabular-nums">{format.decimal(String(items))}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('subtotal')}</span>
            <span className="tabular-nums">{format.decimal(money(own))}</span>
          </div>
          {extras === undefined || extras.lines.length === 0 ? null : (
            <ul aria-label={t('takenOff')} className="grid gap-1">
              {extras.lines.map((l, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: the server's lines have no id, and their order is theirs
                  key={`${l.kind}-${index}`}
                  className="flex items-baseline justify-between gap-2 text-success"
                >
                  <span>{l.name}</span>
                  <span className="tabular-nums">−{format.decimal(l.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {savings > 0 ? (
            <div className="flex justify-between font-medium text-success">
              <span>{t('savings')}</span>
              <span className="tabular-nums">−{format.decimal(money(savings))}</span>
            </div>
          ) : null}
          <div className="flex justify-between">
            <span className="text-muted-foreground">
              {pricesIncludeTax ? t('taxIncluded') : t('taxAdded')}
            </span>
            <span className="tabular-nums">{format.decimal(money(tax))}</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between rounded-md bg-primary px-3 py-3 text-primary-foreground">
            <span className="text-sm font-semibold uppercase tracking-wide">{t('total')}</span>
            <span className="text-3xl font-bold tabular-nums" aria-live="polite">
              {format.decimal(money(total))}
            </span>
          </div>
        </div>

        {extras === undefined || extras.fields.length === 0 ? null : (
          <form
            aria-label={t('extras')}
            className="grid gap-2 rounded-lg border bg-surface p-2"
            onSubmit={(e) => {
              e.preventDefault();
              setAsked(
                Object.fromEntries(
                  Object.entries(typed).filter(([, value]) => value.trim() !== ''),
                ),
              );
            }}
          >
            {extras.fields.map((f) => {
              const problem = extras.problems.find((x) => x.field === f.key);
              return (
                <div key={f.key} className="grid gap-1">
                  <Label htmlFor={`extra-${f.key}`}>{f.label}</Label>
                  <Input
                    id={`extra-${f.key}`}
                    type={f.kind === 'number' ? 'number' : 'text'}
                    inputMode={f.kind === 'number' ? 'numeric' : undefined}
                    min={f.kind === 'number' ? 0 : undefined}
                    max={f.kind === 'number' && f.max !== null ? f.max : undefined}
                    value={typed[f.key] ?? ''}
                    aria-describedby={f.hint === null ? undefined : `extra-${f.key}-hint`}
                    onChange={(e) => setTyped({ ...typed, [f.key]: e.target.value })}
                  />
                  {f.hint === null ? null : (
                    <p id={`extra-${f.key}-hint`} className="text-xs text-muted-foreground">
                      {f.hint}
                    </p>
                  )}
                  {problem === undefined ? null : (
                    <p role="alert" className="text-xs text-destructive">
                      {problem.say}
                    </p>
                  )}
                </div>
              );
            })}
            <div>
              <Button type="submit" size="sm" busy={quote.isFetching}>
                {t('apply')}
              </Button>
            </div>
          </form>
        )}

        <Button
          variant="primary"
          className="h-14 text-lg"
          disabled={cart.length === 0 || quote.isFetching}
          onClick={() => setPaying(true)}
        >
          {t('pay')}
          {key('F9')}
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="secondary"
            disabled={cart.length === 0 || hold.isPending}
            onClick={() => hold.mutate()}
          >
            {t('hold')}
            {key('F7')}
          </Button>
          <Button
            variant="secondary"
            disabled={cart.length > 0}
            title={cart.length > 0 ? t('recallFirst') : undefined}
            onClick={() => setRecalling(true)}
          >
            {t('recall', { count: (held.data?.length ?? 0) + deviceHeld.length })}
            {key('⇧F7')}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={overrideLine === undefined}
            onClick={openOverride}
          >
            {t('override')}
            {key('F5')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setPin('');
              setPinProblem(null);
              setCashMoving(true);
            }}
          >
            {t('cashMove')}
            {key('F10')}
          </Button>
          {bridge.devices?.scale ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={selectedLine === undefined}
              onClick={weigh}
            >
              {t('weigh')}
              {key('F1')}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" aria-pressed={displayOn} onClick={openDisplay}>
            {t('customerDisplay')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setBridging(true)}>
            {t('bridgeTitle')}
            {bridge.paired ? (
              <span className="ms-1 text-xs text-muted-foreground">
                {bridge.devices === null ? t('bridgeNotReached') : t('bridgeOn')}
              </span>
            ) : null}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setReporting(true)}>
            {t('xReport')}
          </Button>
          {isManager ? (
            <Button variant="ghost" size="sm" onClick={() => setSettingPin(true)}>
              {pinState.data?.set === true ? t('changePin') : t('setPin')}
            </Button>
          ) : null}
        </div>
        {origin === null ? null : (
          <p role="note" className="rounded-md bg-primary/10 px-2 py-1 text-sm">
            {t('payingTab', { table: origin.label, count: origin.lines.length })}
          </p>
        )}
        {notice === null ? null : (
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {notice}
          </p>
        )}
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          <span>
            {key('F2')} {t('customerKey')}
          </span>
          <span>
            {key('F4')} {t('quantityKey')}
          </span>
          <span>
            {key('±')} {t('plusMinusKey')}
          </span>
          <span>
            {key('Del')} {t('deleteKey')}
          </span>
        </div>
        {queued === 0 ? null : (
          <p role="status" className="text-xs text-muted-foreground">
            {t('queued', { count: queued })}
          </p>
        )}
        {lastSale === null ? null : (
          <div role="status" className="grid gap-1 rounded-lg border bg-muted/40 p-2 text-sm">
            <span>
              {t('soldLine', { name: lastSale.name, total: format.decimal(lastSale.total) })}
            </span>
            {Number(lastSale.change) > 0 ? (
              <span className="text-lg font-semibold text-success">
                {t('changeLine', { change: format.decimal(lastSale.change) })}
              </span>
            ) : null}
            {shop.receiptPrinting === 'off' ? null : (
              <Button size="sm" variant="secondary" onClick={() => void printReceipt(lastSale)}>
                {t('printReceipt')}
              </Button>
            )}
            <div className="grid grid-cols-[1fr_auto] gap-1">
              <Input
                aria-label={t('sendTo')}
                placeholder={t('sendToHint')}
                value={sendTo}
                onChange={(e) => setSendTo(e.target.value)}
              />
              <Button
                size="sm"
                variant="ghost"
                busy={sendReceipt.isPending}
                disabled={sendTo.trim() === ''}
                onClick={() => sendReceipt.mutate(lastSale.id)}
              >
                {t('send')}
              </Button>
            </div>
            {sentNote === null ? null : (
              <span className="text-xs text-muted-foreground">{sentNote}</span>
            )}
            <div className="grid grid-cols-[1fr_auto] gap-1">
              <Input
                aria-label={t('refundReason')}
                placeholder={t('refundReasonHint')}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
              />
              <Button
                size="sm"
                variant="ghost"
                busy={refund.isPending}
                disabled={refundReason.trim() === ''}
                onClick={() => refund.mutate(lastSale.id)}
              >
                {t('refund')}
              </Button>
            </div>
            {lastSale.refund === true || (lastSale.lines ?? []).length === 0 ? null : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setBackQty({});
                  setBackReason('');
                  setBackMethod(null);
                  setReturning(true);
                }}
              >
                {t('returnItems')}
              </Button>
            )}
          </div>
        )}
        {error === null ? null : <Alert>{error}</Alert>}
      </aside>

      <Dialog
        open={paying}
        onOpenChange={(o) => {
          setPaying(o);
          if (!o) backToScan();
        }}
        title={t('payTitle', { total: format.decimal(money(total)) })}
      >
        <form
          className="grid gap-3"
          onKeyDown={onPayKey}
          onSubmit={(e) => {
            e.preventDefault();
            if (paid + 0.004 >= total && !waiting && !sell.isPending) sell.mutate();
          }}
        >
          {/* What is due, what was handed over and the change, large: read from a step away. */}
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-muted p-2">
              <div className="text-xs text-muted-foreground">{t('due')}</div>
              <div className="text-2xl font-bold tabular-nums">{format.decimal(money(total))}</div>
            </div>
            <div className="rounded-lg bg-muted p-2">
              <div className="text-xs text-muted-foreground">{t('paid')}</div>
              <div className="text-2xl font-bold tabular-nums">{format.decimal(money(paid))}</div>
            </div>
            <div
              className={`rounded-lg p-2 ${change > 0 ? 'bg-success/15 text-success' : 'bg-muted'}`}
            >
              <div className="text-xs opacity-80">{t('change')}</div>
              <div role="status" className="text-2xl font-bold tabular-nums">
                {format.decimal(money(change))}
              </div>
            </div>
          </div>
          {shop.methods.map((m) => {
            const proof = askedOf[m.id];
            return (
              <div key={m.id} className="grid gap-2">
                <div className="grid grid-cols-[1fr_8rem] items-center gap-2">
                  <Label htmlFor={`pay-${m.id}`}>{m.name}</Label>
                  <Input
                    id={`pay-${m.id}`}
                    inputMode="decimal"
                    value={payments[m.id] ?? ''}
                    // What a provider was asked for is what it pays: the amount stays as it was asked.
                    disabled={proof !== undefined && proof.state !== 'failed'}
                    onFocus={() => {
                      if ((payments[m.id] ?? '') === '' && paid < total)
                        setPayments({ ...payments, [m.id]: money(total - paid) });
                    }}
                    onChange={(e) => setPayments({ ...payments, [m.id]: e.target.value })}
                  />
                </div>
                {m.id !== cashMethod?.id ? null : (
                  // biome-ignore lint/a11y/useSemanticElements: a named group of buttons, not a form's fieldset
                  <div role="group" aria-label={t('notes')} className="flex flex-wrap gap-1.5">
                    <Button type="button" variant="primary" size="sm" onClick={exactCash}>
                      {t('exact')}
                      {key('E')}
                    </Button>
                    {notes.map((n, i) => (
                      <Button
                        key={n}
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="min-w-16 tabular-nums"
                        aria-label={t('addNote', { note: format.decimal(n) })}
                        onClick={() => addCash(Number(n))}
                      >
                        {format.decimal(n)}
                        {i < 9 ? key(String(i + 1)) : null}
                      </Button>
                    ))}
                  </div>
                )}
                {m.provider !== true ? null : proof === undefined || proof.state === 'failed' ? (
                  <div className="grid gap-1">
                    {proof?.state === 'failed' ? (
                      <p role="alert" className="text-xs text-destructive">
                        {t('paymentFailed')}
                      </p>
                    ) : null}
                    {m.way !== 'phone' ? null : (
                      <Input
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        aria-label={t('payPhone', { method: m.name })}
                        placeholder={t('payPhoneHint')}
                        value={phoneOf[m.id] ?? ''}
                        onChange={(e) => setPhoneOf({ ...phoneOf, [m.id]: e.target.value })}
                      />
                    )}
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={
                          !(Number(payments[m.id] ?? '') > 0) ||
                          (m.way === 'phone' && (phoneOf[m.id] ?? '').replace(/\D/g, '').length < 8)
                        }
                        busy={askPayment.isPending && askPayment.variables === m.id}
                        onClick={() => askPayment.mutate(m.id)}
                      >
                        {t('askToPay')}
                      </Button>
                    </div>
                  </div>
                ) : proof.state === 'done' ? (
                  <p role="status" className="text-sm font-medium">
                    {t('paymentDone', { reference: proof.reference })}
                  </p>
                ) : proof.qr === null ? (
                  // Nothing to scan: the provider sent the request to the phone, or to the terminal.
                  <div className="grid gap-1 rounded-md border p-2">
                    <p className="text-sm">
                      {proof.way === 'terminal'
                        ? t('onTerminal', { amount: format.decimal(proof.amount), method: m.name })
                        : t('sentToPhone', {
                            amount: format.decimal(proof.amount),
                            phone: proof.to,
                          })}
                    </p>
                    <p role="status" className="text-sm">
                      {t('waitingPayment')}
                    </p>
                  </div>
                ) : (
                  <div className="grid justify-items-center gap-1 rounded-md border p-2">
                    <img
                      src={proof.qr}
                      width={200}
                      height={200}
                      alt={t('qrOf', { amount: format.decimal(proof.amount), method: m.name })}
                      className="bg-white"
                    />
                    <p className="text-center text-xs text-muted-foreground">
                      {t('scanToPay', { amount: format.decimal(proof.amount), method: m.name })}
                    </p>
                    <p role="status" className="text-sm">
                      {t('waitingPayment')}
                    </p>
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">{t('payKeys')}</p>
          {error === null ? null : <Alert>{error}</Alert>}
          <Button
            type="submit"
            variant="primary"
            className="h-12 text-base"
            disabled={paid + 0.004 < total || waiting}
            busy={sell.isPending}
          >
            {t('confirmSale')}
          </Button>
        </form>
      </Dialog>

      <Dialog
        open={closing}
        onOpenChange={setClosing}
        title={t('closeTitle', { name: current.name })}
      >
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            {t('expectedCash', { amount: format.decimal(current.expectedCash ?? '0') })}
          </p>
          <div className="grid gap-1">
            <Label htmlFor="counter-closing">{t('closingCash')}</Label>
            <Input
              id="counter-closing"
              inputMode="decimal"
              value={closingCash}
              onChange={(e) => setClosingCash(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="counter-reason">{t('differenceReason')}</Label>
            <Input id="counter-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          {error === null ? null : <Alert>{error}</Alert>}
          <Button variant="primary" busy={close.isPending} onClick={() => close.mutate()}>
            {t('closeSession')}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
