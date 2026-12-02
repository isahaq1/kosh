/**
 * Who else has a record open (RFC 0033 §3.5): their initials as small overlapping dots, named for screen readers
 * and on hover. On list rows and board cards; the record page shows the same people in its header.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn.js';
import type { PresenceUser } from '../realtime.js';
import { initialsOf } from './Avatar.js';

export function PresenceDots({
  users,
  className,
}: {
  readonly users: readonly PresenceUser[];
  readonly className?: string;
}): ReactElement | null {
  const { t } = useTranslation();
  if (users.length === 0) return null;
  const names = t('views.viewing', { names: users.map((u) => u.name).join(', ') });
  return (
    <ul
      aria-label={names}
      title={names}
      className={cn('inline-flex shrink-0 items-center -space-x-1 align-middle', className)}
    >
      {users.slice(0, 3).map((u) => (
        <li
          key={u.uid}
          className="flex size-5 items-center justify-center rounded-full border-2 border-surface bg-accent text-[9px] font-semibold text-accent-foreground"
        >
          {initialsOf(u.name)}
        </li>
      ))}
      {users.length > 3 ? (
        <li className="flex size-5 items-center justify-center rounded-full border-2 border-surface bg-muted text-[9px] font-semibold">
          +{users.length - 3}
        </li>
      ) : null}
    </ul>
  );
}
