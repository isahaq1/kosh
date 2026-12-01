/**
 * What a salary rule may read (RFC 0039 §4), beside its formula: the engine's names by what they are about, the
 * families completed with the codes this company has (its shifts, leave and employment types, parameters, values
 * and inputs, the earlier rules of the structure), the slab tables and the functions — searched as typed, each
 * name copied with one click, every description in the person's language.
 */
import { Button, Input, type NodeComponentProps } from '@kosh/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Variable {
  readonly name: string;
  readonly about: string;
}
interface Served {
  readonly groups: readonly {
    readonly key: string;
    readonly label: string;
    readonly variables: readonly Variable[];
  }[];
  readonly families: readonly (Variable & { readonly names: readonly string[] })[];
  readonly slabs: readonly string[];
  readonly functions: readonly string[];
}

export function VariablesPicker({ record, api }: NodeComponentProps): ReactElement | null {
  const { t } = useTranslation('payroll');
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  // The rule's structure: an id, or a related record with one.
  const raw = record?.['structure'] ?? null;
  const structure =
    typeof raw === 'number'
      ? raw
      : raw !== null && typeof (raw as { id?: unknown }).id === 'number'
        ? (raw as { id: number }).id
        : null;
  const served = useQuery({
    queryKey: ['payroll', 'variables', structure],
    queryFn: () =>
      api.call<Served>(
        'GET',
        `/api/v1/payroll/variables${structure === null ? '' : `?structure=${structure}`}`,
      ),
  });
  if (served.isError || served.data === undefined) return null;
  const q = query.trim().toLowerCase();
  const about = (v: Variable): string =>
    t(`var_${v.name.replace(/[^A-Z0-9_]/g, '')}`, { defaultValue: v.about });
  const shown = (v: Variable): boolean =>
    q === '' || v.name.toLowerCase().includes(q) || about(v).toLowerCase().includes(q);
  const copy = (name: string): void => {
    void navigator.clipboard
      ?.writeText(name)
      .then(() => setCopied(name))
      .catch(() => setCopied(null));
  };
  const chip = (name: string): ReactElement => (
    <Button
      key={name}
      type="button"
      size="sm"
      variant="ghost"
      className="h-7 font-mono text-xs"
      aria-label={t('copyName', { name })}
      onClick={() => copy(name)}
    >
      {name}
    </Button>
  );
  return (
    <section aria-label={t('variablesTitle')} className="grid gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('variablesTitle')}</h3>
        <Input
          id={searchId}
          aria-label={t('variablesSearch')}
          placeholder={t('variablesSearch')}
          className="h-8 max-w-56"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {copied === null ? null : (
        <p aria-live="polite" className="text-xs text-muted-foreground">
          {t('copied', { name: copied })}
        </p>
      )}
      {served.data.groups.map((g) => {
        const vars = g.variables.filter(shown);
        if (vars.length === 0) return null;
        return (
          <div key={g.key} className="grid gap-1">
            <h4 className="text-xs font-medium uppercase text-muted-foreground">
              {t(`group_${g.key}`, { defaultValue: g.label })}
            </h4>
            <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-0.5 text-sm">
              {vars.map((v) => (
                <div key={v.name} className="contents">
                  <dt>{chip(v.name)}</dt>
                  <dd className="text-muted-foreground">{about(v)}</dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
      {served.data.families.filter(shown).length === 0 ? null : (
        <div className="grid gap-1">
          <h4 className="text-xs font-medium uppercase text-muted-foreground">
            {t('group_codes')}
          </h4>
          <dl className="grid gap-1 text-sm">
            {served.data.families.filter(shown).map((f) => (
              <div key={f.name}>
                <dt className="font-mono text-xs">{f.name}</dt>
                <dd className="text-muted-foreground">
                  {about(f)}
                  {f.names.length === 0 ? null : (
                    <span className="mt-1 flex flex-wrap gap-1">{f.names.map((n) => chip(n))}</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {q !== '' ? null : (
        <div className="grid gap-1">
          <h4 className="text-xs font-medium uppercase text-muted-foreground">
            {t('group_functions')}
          </h4>
          <div className="flex flex-wrap gap-1">
            {served.data.functions.map((f) => chip(`${f}(`))}
            {served.data.slabs.map((s) => chip(`slab('${s}', `))}
          </div>
        </div>
      )}
    </section>
  );
}
