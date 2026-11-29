/**
 * Knowledge › Ask (RFC 0038): a question answered by the AI assistant from the articles the person may read, with
 * the articles it comes from. The server finds the articles, asks, and checks what is named; this page shows it.
 */
import { Alert, ApiError, Button, Card, Label, type PageProps, Textarea } from '@kosh/ui';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface AskAnswer {
  readonly state: 'ok' | 'off' | 'budget' | 'refused' | 'failed';
  readonly found: boolean;
  readonly answer: string | null;
  readonly sources: readonly {
    readonly id: number;
    readonly name: string;
    readonly icon: string | null;
  }[];
  readonly read: number;
}

const message = (e: unknown): string => (e instanceof ApiError ? e.message : String(e));

export function AskPage({ api }: PageProps): ReactElement {
  const { t } = useTranslation('knowledge');
  const [question, setQuestion] = useState('');
  const ask = useMutation({
    mutationFn: (q: string) =>
      api.call<AskAnswer>('POST', '/api/v1/knowledge/ask', { question: q }),
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (question.trim().length >= 3) ask.mutate(question.trim());
  };
  const result = ask.data;
  return (
    <div className="mx-auto grid max-w-3xl gap-6 p-4">
      <header>
        <h1 className="text-xl font-semibold">{t('askTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('askIntro')}</p>
      </header>
      <form className="grid gap-2" onSubmit={submit}>
        <Label htmlFor="knowledge-question">{t('question')}</Label>
        <Textarea
          id="knowledge-question"
          rows={3}
          maxLength={500}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(e);
          }}
        />
        <div>
          <Button type="submit" disabled={ask.isPending || question.trim().length < 3}>
            {ask.isPending ? t('asking') : t('ask')}
          </Button>
        </div>
      </form>
      {ask.isError ? <Alert tone="danger">{message(ask.error)}</Alert> : null}
      {result === undefined ? null : result.state !== 'ok' ? (
        <Alert tone="info">{t(`state_${result.state}`)}</Alert>
      ) : result.answer === null ? (
        <Alert tone="info">{t('noArticle')}</Alert>
      ) : (
        <Card aria-labelledby="knowledge-answer" className="grid gap-3 p-4" role="region">
          <h2 id="knowledge-answer" className="font-semibold">
            {t('answer')}
          </h2>
          <p className="whitespace-pre-line">{result.answer}</p>
          {result.found ? (
            <div className="grid gap-1">
              <h3 className="text-sm font-semibold">{t('sources')}</h3>
              <ul className="grid gap-1">
                {result.sources.map((s) => (
                  <li key={s.id}>
                    <a
                      className="underline"
                      href={`/knowledge/a/knowledge.action_articles/${s.id}`}
                    >
                      {s.icon === null ? '' : `${s.icon} `}
                      {s.name}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{t('aiNote', { count: result.read })}</p>
        </Card>
      )}
    </div>
  );
}
