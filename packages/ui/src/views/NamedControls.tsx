/**
 * Names the controls of a cell for a screen reader by its column (a line's or an edited list cell's), as
 * `aria-label` — a hidden `<label>` would also read into the row's own name. Any widget, a module's too: the controls
 * it renders without a name of their own get the column's.
 */
import { type ReactElement, type ReactNode, useLayoutEffect, useRef } from 'react';

const CONTROLS = 'input:not([type="hidden"]), select, textarea, button[role="combobox"]';

export function NamedControls({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  // After every render: a widget may swap its control (read-only to editable, a picker opening).
  useLayoutEffect(() => {
    for (const control of box.current?.querySelectorAll<HTMLElement>(CONTROLS) ?? []) {
      const own = control.getAttribute('aria-label');
      if (own !== null && own !== '' && control.dataset['koshNamed'] === undefined) continue;
      if (control.hasAttribute('aria-labelledby')) continue;
      if (((control as HTMLInputElement).labels?.length ?? 0) > 0) continue;
      control.setAttribute('aria-label', label);
      control.dataset['koshNamed'] = '';
    }
  });
  return (
    <div ref={box} className="contents">
      {children}
    </div>
  );
}
