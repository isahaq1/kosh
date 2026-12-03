/**
 * The Scanner's other screens (RFC 0041 item 4, part 3): the **camera** as a scanner where the browser reads
 * barcodes, the **move** in three scans, and a **count** under way scanned through Stockroom's own count route.
 * A move and a count need the network: the server decides whether the stock is there, and a count's route keeps no
 * device reference.
 */
import { Alert, Button, Input, type PageProps } from '@kosh/ui';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { parseScan } from './queue.js';

/** The browser's barcode reader (Chrome on Android, among others); not in TypeScript's DOM library yet. */
interface BarcodeReader {
  detect(source: HTMLVideoElement): Promise<readonly { readonly rawValue: string }[]>;
}
type ReaderClass = new () => BarcodeReader;
const readerClass = (): ReaderClass | undefined =>
  (globalThis as { BarcodeDetector?: ReaderClass }).BarcodeDetector;

/**
 * A button that turns the phone's camera into the scanner: a frame is read every half second and the same code is
 * taken once every two seconds. Nothing is shown where the browser cannot read barcodes.
 */
export function Camera({
  onCode,
}: {
  readonly onCode: (code: string) => void;
}): ReactElement | null {
  const { t } = useTranslation('stock_barcode');
  const [on, setOn] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const last = useRef<{ code: string; at: number } | null>(null);
  const take = useRef(onCode);
  take.current = onCode;

  useEffect(() => {
    const Reader = readerClass();
    if (!on || Reader === undefined) return;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const reader = new Reader();
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then((s) => {
        stream = s;
        if (video.current === null) return;
        video.current.srcObject = s;
        void video.current.play();
        timer = setInterval(() => {
          if (video.current === null) return;
          void reader.detect(video.current).then((codes) => {
            const code = codes[0]?.rawValue;
            if (code === undefined) return;
            const now = Date.now();
            if (last.current?.code === code && now - last.current.at < 2000) return;
            last.current = { code, at: now };
            take.current(code);
          });
        }, 500);
      })
      .catch((e: unknown) => {
        setProblem(e instanceof Error ? e.message : String(e));
        setOn(false);
      });
    return () => {
      if (timer !== undefined) clearInterval(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, [on]);

  if (readerClass() === undefined) return null;
  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="secondary"
        className="justify-self-start"
        onClick={() => setOn((c) => !c)}
      >
        {on ? t('cameraStop') : t('camera')}
      </Button>
      {on ? (
        <video ref={video} className="max-h-64 w-full rounded-md bg-black" playsInline muted />
      ) : null}
      {problem === null ? null : <Alert tone="danger">{problem}</Alert>}
    </div>
  );
}

interface ScreenProps {
  readonly api: PageProps['api'];
  readonly onBack: () => void;
}

interface Moved {
  readonly transfer: { id: number; name: string };
  readonly product: string;
  readonly quantity: string;
  readonly from: string;
  readonly to: string;
}

/** The move: scan the place it is in, the product (`3*` for three), the place it goes to. */
export function MoveScreen({ api, onBack }: ScreenProps): ReactElement {
  const { t } = useTranslation('stock_barcode');
  const [from, setFrom] = useState<string | null>(null);
  const [item, setItem] = useState<{ barcode: string; quantity: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  // One reference per move: sent again after a lost answer, it moves nothing twice.
  const reference = useRef<string>(crypto.randomUUID());
  const step = from === null ? 'from' : item === null ? 'product' : 'to';

  const take = async (code: string): Promise<void> => {
    setTyped('');
    box.current?.focus();
    const text = code.trim();
    if (text === '') return;
    setSaid(null);
    if (step === 'from') {
      setFrom(text);
      setProblem(null);
      return;
    }
    if (step === 'product') {
      const parsed = parseScan(text);
      if (parsed !== null) setItem(parsed);
      setProblem(null);
      return;
    }
    try {
      const moved = await api.call<Moved>('POST', '/api/v1/scanner/moves', {
        clientId: reference.current,
        from,
        barcode: item?.barcode,
        quantity: item?.quantity,
        to: text,
      });
      setSaid(
        t('moved', {
          quantity: moved.quantity,
          product: moved.product,
          from: moved.from,
          to: moved.to,
          name: moved.transfer.name,
        }),
      );
      setProblem(null);
      // The next move starts from the same place: a shelf is usually emptied in several.
      setItem(null);
      reference.current = crypto.randomUUID();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-2xl gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t('move')}</h1>
        <Button type="button" variant="secondary" onClick={onBack}>
          {t('back')}
        </Button>
      </div>
      <ol className="grid gap-1 text-sm">
        <li className={step === 'from' ? 'font-medium' : 'text-muted-foreground'}>
          {t('moveFrom')}
          {from === null ? '' : `: ${from}`}
        </li>
        <li className={step === 'product' ? 'font-medium' : 'text-muted-foreground'}>
          {t('moveProduct')}
          {item === null ? '' : `: ${item.quantity} × ${item.barcode}`}
        </li>
        <li className={step === 'to' ? 'font-medium' : 'text-muted-foreground'}>{t('moveTo')}</li>
      </ol>
      {/* Not a <form>: Enter in the box scans, as a scanner sends it. */}
      <div className="flex items-end gap-2">
        <label htmlFor="move-box" className="grid flex-1 gap-1 text-sm">
          {t(`moveAsk.${step}`)}
          <Input
            id="move-box"
            ref={box}
            autoFocus
            className="h-12 text-lg"
            value={typed}
            autoComplete="off"
            autoCapitalize="off"
            enterKeyHint="done"
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void take(typed);
            }}
          />
        </label>
        <Button type="button" variant="primary" className="h-12" onClick={() => void take(typed)}>
          {t('add')}
        </Button>
      </div>
      <Camera onCode={(code) => void take(code)} />
      {from === null ? null : (
        <Button
          type="button"
          variant="secondary"
          className="justify-self-start"
          onClick={() => {
            setFrom(null);
            setItem(null);
            setProblem(null);
            box.current?.focus();
          }}
        >
          {t('moveAgain')}
        </Button>
      )}
      <p
        aria-live="polite"
        className={
          said === null
            ? 'sr-only'
            : 'rounded-md border border-emerald-600/40 bg-emerald-600/10 px-3 py-2 text-sm'
        }
      >
        {said}
      </p>
      {problem === null ? null : <Alert tone="danger">{problem}</Alert>}
    </div>
  );
}

/** A count under way: each scan adds to what is counted, through Stockroom's count route. */
export function CountScreen({
  api,
  onBack,
  count,
}: ScreenProps & {
  readonly count: { readonly id: number; readonly name: string; readonly location: string };
}): ReactElement {
  const { t } = useTranslation('stock_barcode');
  const [typed, setTyped] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const box = useRef<HTMLInputElement>(null);

  const take = async (code: string): Promise<void> => {
    setTyped('');
    box.current?.focus();
    const parsed = parseScan(code);
    if (parsed === null) return;
    try {
      const answer = await api.call<{ product: string; lot?: string; counted: string }>(
        'POST',
        `/api/v1/stockroom/counts/${String(count.id)}/scan`,
        parsed,
      );
      const text = t('countedSoFar', {
        product: answer.lot === undefined ? answer.product : `${answer.product} ${answer.lot}`,
        counted: answer.counted,
      });
      setSaid(text);
      setRecent((list) => [text, ...list].slice(0, 10));
      setProblem(null);
    } catch (error) {
      setSaid(null);
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-2xl gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {count.name}{' '}
          <span className="text-sm font-normal text-muted-foreground">{count.location}</span>
        </h1>
        <Button type="button" variant="secondary" onClick={onBack}>
          {t('back')}
        </Button>
      </div>
      {/* Not a <form>: Enter in the box scans, as a scanner sends it. */}
      <div className="flex items-end gap-2">
        <label htmlFor="count-box" className="grid flex-1 gap-1 text-sm">
          {t('scan')}
          <Input
            id="count-box"
            ref={box}
            autoFocus
            className="h-12 text-lg"
            value={typed}
            autoComplete="off"
            autoCapitalize="off"
            enterKeyHint="done"
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void take(typed);
            }}
          />
        </label>
        <Button type="button" variant="primary" className="h-12" onClick={() => void take(typed)}>
          {t('add')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('countHint')}</p>
      <Camera onCode={(code) => void take(code)} />
      <p
        aria-live="polite"
        className={
          said === null
            ? 'sr-only'
            : 'rounded-md border border-emerald-600/40 bg-emerald-600/10 px-3 py-2 text-sm'
        }
      >
        {said}
      </p>
      {problem === null ? null : <Alert tone="danger">{problem}</Alert>}
      {recent.length < 2 ? null : (
        <ul className="grid gap-1 text-sm text-muted-foreground" aria-label={t('countRecent')}>
          {recent.slice(1).map((r, i) => (
            <li key={`${String(i)}-${r}`}>{r}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
