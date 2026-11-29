/**
 * Rich text on a form, a card or a list (RFC 0034 §2.4): shown as formatted text rebuilt from the allow-list, and
 * edited in the editor, which is downloaded only when a field is first edited.
 */
import { useNavigate } from '@tanstack/react-router';
import { lazy, type ReactElement, Suspense, useMemo } from 'react';
import { cn } from '../lib/cn.js';
import type { RichTextEditorProps } from './RichTextEditor.js';
import { sanitizeForDisplay, withRecordLinks } from './sanitize.js';

const Editor = lazy(() => import('./RichTextEditor.js'));

/** Formatted text, read only. */
export function RichTextView({
  value,
  className,
}: {
  readonly value: string | null | undefined;
  readonly className?: string;
}): ReactElement | null {
  const html = useMemo(() => withRecordLinks(sanitizeForDisplay(value ?? '')), [value]);
  const navigate = useNavigate();
  if (html === '') return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the clicks are the links' inside it, which the keyboard reaches
    // biome-ignore lint/a11y/useKeyWithClickEvents: a link is followed with Enter by the browser, which clicks it
    <div
      className={cn('kosh-richtext', className)}
      // A link to a record opens it inside the app; a click with a modifier still opens a new tab.
      onClick={(event) => {
        const link = (event.target as Element | null)?.closest?.('a[data-type="record"]');
        if (
          link === null ||
          link === undefined ||
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        void navigate({
          to: '/open/$model/$id',
          params: {
            model: link.getAttribute('data-model') ?? '',
            id: link.getAttribute('data-id') ?? '',
          },
        });
      }}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: rebuilt from an allow-list by sanitizeForDisplay
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** The editor, with the text shown plainly while it loads. */
export function RichTextInput(props: RichTextEditorProps): ReactElement {
  return (
    <Suspense
      fallback={
        <div className="min-h-32 rounded-md border px-3 py-2">
          <RichTextView value={props.value} />
        </div>
      }
    >
      <Editor {...props} />
    </Suspense>
  );
}
