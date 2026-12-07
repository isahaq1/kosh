/**
 * Learning › My learning (RFC 0038, step 10): the courses one is taking and the catalogue; a course opened as its
 * player — the lessons at the side, the lesson in the middle, *Done, next* under it. The server decides what one
 * may take, what is locked and what is done; this page shows its answers. The course and the lesson are in the
 * address (`?course=…&lesson=…`), so a lesson can be linked and the Back button works.
 */
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  type PageProps,
  RichTextView,
  Spinner,
  useKosh,
} from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface CatalogueCourse {
  readonly id: number;
  readonly name: string;
  readonly summary: string;
  readonly topic: string;
  readonly level: string;
  readonly minutes: number;
  readonly lessons: number;
  readonly enrol: 'open' | 'assigned';
  readonly enrolment: {
    readonly state: string;
    readonly progress: number;
    /** Mandatory training (part 3b), and by when. */
    readonly mandatory: boolean;
    readonly dueDate: string | null;
  } | null;
}
interface CourseLesson {
  readonly id: number;
  readonly name: string;
  readonly section: string | null;
  readonly kind: 'article' | 'video' | 'quiz';
  readonly minutes: number;
  readonly required: boolean;
  readonly done: boolean;
  readonly locked: boolean;
}
interface CourseView {
  readonly course: {
    readonly id: number;
    readonly name: string;
    readonly summary: string;
    readonly description: string;
    readonly topic: string;
    readonly level: string;
    readonly minutes: number;
    readonly enrol: 'open' | 'assigned';
    readonly sequential: boolean;
  };
  readonly enrolment: {
    readonly id: number;
    readonly state: string;
    readonly progress: number;
    /** Given at completion (part 3): its number, until when it counts, where anyone checks it. */
    readonly certificate: {
      readonly number: string;
      readonly validUntil: string | null;
      readonly verifyUrl: string | null;
    } | null;
  } | null;
  readonly lessons: readonly CourseLesson[];
}
interface LessonView {
  readonly id: number;
  readonly name: string;
  readonly kind: 'article' | 'video' | 'quiz';
  /** A quiz: its pass mark and one's tries; a try not answered yet has the link where it is answered. */
  readonly quiz?: {
    readonly passMark: number;
    readonly attempts: readonly {
      readonly id: number;
      readonly number: number;
      readonly result: 'open' | 'passed' | 'failed';
      readonly percent: number | null;
      readonly link: string | null;
    }[];
  };
  readonly body: string;
  readonly videoUrl: string;
  readonly minutes: number;
  readonly done: boolean;
  readonly next: number | null;
}

const message = (e: unknown): string => (e instanceof ApiError ? e.message : String(e));
const idIn = (key: string): number | null => {
  const n = Number(new URLSearchParams(window.location.search).get(key));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
/** A file the browser plays itself; anything else opens beside the page. */
const playsHere = (url: string): boolean => /\.(mp4|webm|ogg)(\?.*)?$/i.test(url);

function Bar({ value, label }: { readonly value: number; readonly label: string }): ReactElement {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${value}%` }} />
    </div>
  );
}

export function LearnPage({ api }: PageProps): ReactElement {
  const { t } = useTranslation('elearning');
  const { format } = useKosh();
  const client = useQueryClient();
  const [courseId, setCourseId] = useState<number | null>(() => idIn('course'));
  const [lessonId, setLessonId] = useState<number | null>(() => idIn('lesson'));
  const [error, setError] = useState<string | null>(null);
  // The last lesson was just finished: the end of the course is shown, whatever the course's data still says.
  const [finished, setFinished] = useState(false);

  // The address follows what is open, and Back / Forward bring it back.
  const go = (course: number | null, lesson: number | null): void => {
    const params = new URLSearchParams();
    if (course !== null) params.set('course', String(course));
    if (lesson !== null) params.set('lesson', String(lesson));
    const query = params.toString();
    window.history.pushState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    setCourseId(course);
    setLessonId(lesson);
    setFinished(false);
    setError(null);
  };
  useEffect(() => {
    const onPop = (): void => {
      setCourseId(idIn('course'));
      setLessonId(idIn('lesson'));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const catalogue = useQuery({
    queryKey: ['learning', 'catalogue'],
    queryFn: () => api.call<{ courses: CatalogueCourse[] }>('GET', '/api/v1/learning/catalogue'),
    enabled: courseId === null,
  });
  const course = useQuery({
    queryKey: ['learning', 'course', courseId],
    queryFn: () => api.call<CourseView>('GET', `/api/v1/learning/courses/${courseId}`),
    enabled: courseId !== null,
    retry: false,
  });
  // No lesson chosen: the first one still to do that is open to an enrolled person.
  const current = finished
    ? null
    : (lessonId ??
      (course.data?.enrolment == null
        ? null
        : (course.data.lessons.find((l) => !l.done && !l.locked)?.id ?? null)));
  // The lesson shown stays the one shown: a quiz passed in another tab keeps its result on screen, and the
  // address names the lesson (without a new history entry: Back leaves the course).
  useEffect(() => {
    if (finished || lessonId !== null || current === null || courseId === null) return;
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}?course=${courseId}&lesson=${current}`,
    );
    setLessonId(current);
  }, [finished, lessonId, current, courseId]);
  const lesson = useQuery({
    queryKey: ['learning', 'lesson', current],
    queryFn: () => api.call<LessonView>('GET', `/api/v1/learning/lessons/${current}`),
    enabled: courseId !== null && current !== null,
    retry: false,
    // A quiz being answered in another tab: this page follows it until its result is in.
    refetchInterval: (query) =>
      query.state.data?.quiz?.attempts.some((a) => a.result === 'open') === true ? 3000 : false,
  });
  // The quiz's result came in: the course's progress and the next lesson follow.
  const quizDone = lesson.data?.kind === 'quiz' && lesson.data.done;
  useEffect(() => {
    if (quizDone) void client.invalidateQueries({ queryKey: ['learning', 'course'] });
  }, [quizDone, client]);
  const attempt = useMutation({
    mutationFn: (id: number) =>
      api.call<{ link: string | null }>('POST', `/api/v1/learning/lessons/${id}/attempt`, {}),
    onSuccess: (made) => {
      // The quiz's own page, beside this one.
      if (made.link !== null) window.open(made.link, '_blank', 'noopener');
      void client.invalidateQueries({ queryKey: ['learning', 'lesson'] });
    },
    onError: (e) => setError(message(e)),
  });
  const refresh = (): void => {
    void client.invalidateQueries({ queryKey: ['learning'] });
  };
  const enrol = useMutation({
    mutationFn: (id: number) => api.call('POST', `/api/v1/learning/courses/${id}/enrol`, {}),
    onSuccess: (_done, id) => {
      refresh();
      go(id, null);
    },
    onError: (e) => setError(message(e)),
  });
  const finish = useMutation({
    mutationFn: (id: number) =>
      api.call<{ next: number | null; state: string }>(
        'POST',
        `/api/v1/learning/lessons/${id}/done`,
        {},
      ),
    onSuccess: (done) => {
      refresh();
      go(courseId, done.next);
      if (done.next === null) setFinished(true);
    },
    onError: (e) => setError(message(e)),
  });

  if (courseId === null) {
    if (catalogue.isPending) return <Spinner label={t('loading')} />;
    const all = catalogue.data?.courses ?? [];
    const mine = all.filter((c) => c.enrolment !== null);
    const others = all.filter((c) => c.enrolment === null);
    const card = (c: CatalogueCourse): ReactElement => (
      <li key={c.id}>
        <Card className="grid h-full content-between gap-3 p-4">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {c.topic === '' ? null : <Badge tone="neutral">{c.topic}</Badge>}
              {c.enrolment?.mandatory === true ? (
                <Badge tone="warning">{t('mandatory')}</Badge>
              ) : null}
              <span>{t(`level_${c.level}`)}</span>
              <span>{t('lessonsAndMinutes', { count: c.lessons, minutes: c.minutes })}</span>
            </div>
            <h3 className="text-base font-semibold">{c.name}</h3>
            <p className="text-sm text-muted-foreground">{c.summary}</p>
          </div>
          {c.enrolment === null ? (
            <div>
              <Button
                variant="secondary"
                aria-label={t('openCourse', { name: c.name })}
                onClick={() => go(c.id, null)}
              >
                {t('seeCourse')}
              </Button>
            </div>
          ) : (
            <div className="grid gap-2">
              <Bar
                value={c.enrolment.progress}
                label={t('progressOf', { name: c.name, value: c.enrolment.progress })}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {c.enrolment.state === 'completed'
                    ? t('completed')
                    : t('progress', { value: c.enrolment.progress })}
                  {c.enrolment.state === 'completed' || c.enrolment.dueDate === null ? null : (
                    <span
                      className={
                        c.enrolment.dueDate < new Date().toISOString().slice(0, 10)
                          ? 'ms-2 font-medium text-danger'
                          : 'ms-2'
                      }
                    >
                      {t(
                        c.enrolment.dueDate < new Date().toISOString().slice(0, 10)
                          ? 'overdueSince'
                          : 'dueBy',
                        { date: format.date(c.enrolment.dueDate) },
                      )}
                    </span>
                  )}
                </span>
                <Button
                  variant={c.enrolment.state === 'completed' ? 'secondary' : 'primary'}
                  aria-label={t('openCourse', { name: c.name })}
                  onClick={() => go(c.id, null)}
                >
                  {c.enrolment.state === 'completed'
                    ? t('review')
                    : c.enrolment.state === 'enrolled'
                      ? t('start')
                      : t('continue')}
                </Button>
              </div>
            </div>
          )}
        </Card>
      </li>
    );
    return (
      <div className="mx-auto grid max-w-5xl gap-6 p-4">
        <header>
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('intro')}</p>
        </header>
        {catalogue.isError ? <Alert tone="danger">{message(catalogue.error)}</Alert> : null}
        <section aria-labelledby="learning-mine" className="grid gap-3">
          <h2 id="learning-mine" className="font-semibold">
            {t('mine')}
          </h2>
          {mine.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noneMine')}</p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{mine.map(card)}</ul>
          )}
        </section>
        <section aria-labelledby="learning-catalogue" className="grid gap-3">
          <h2 id="learning-catalogue" className="font-semibold">
            {t('catalogue')}
          </h2>
          {others.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noneOthers')}</p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{others.map(card)}</ul>
          )}
        </section>
      </div>
    );
  }

  if (course.isPending) return <Spinner label={t('loading')} />;
  if (course.isError || course.data === undefined)
    return (
      <div className="mx-auto grid max-w-3xl gap-3 p-4">
        <Alert tone="danger">{message(course.error)}</Alert>
        <div>
          <Button variant="secondary" onClick={() => go(null, null)}>
            {t('back')}
          </Button>
        </div>
      </div>
    );
  const view = course.data;
  const enrolled = view.enrolment !== null;
  const sections: { name: string; lessons: CourseLesson[] }[] = [];
  for (const l of view.lessons) {
    const name = l.section ?? '';
    const last = sections[sections.length - 1];
    if (last !== undefined && last.name === name) last.lessons.push(l);
    else sections.push({ name, lessons: [l] });
  }
  const open = lesson.data;

  return (
    <div className="mx-auto grid max-w-6xl gap-4 p-4">
      <header className="grid gap-2">
        <div>
          <Button variant="ghost" size="sm" onClick={() => go(null, null)}>
            ← {t('back')}
          </Button>
        </div>
        <h1 className="text-xl font-semibold">{view.course.name}</h1>
        <p className="text-sm text-muted-foreground">{view.course.summary}</p>
        {view.enrolment === null ? null : (
          <div className="grid max-w-md gap-1">
            <Bar
              value={view.enrolment.progress}
              label={t('progressOf', { name: view.course.name, value: view.enrolment.progress })}
            />
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {view.enrolment.state === 'completed'
                ? t('completed')
                : t('progress', { value: view.enrolment.progress })}
            </span>
            {view.enrolment.certificate === null ? null : (
              <p className="text-sm" role="note">
                {view.enrolment.certificate.validUntil === null
                  ? t('certificate', { number: view.enrolment.certificate.number })
                  : t('certificateUntil', {
                      number: view.enrolment.certificate.number,
                      date: format.date(view.enrolment.certificate.validUntil),
                    })}{' '}
                {view.enrolment.certificate.verifyUrl === null ? null : (
                  <a
                    href={view.enrolment.certificate.verifyUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-primary underline"
                  >
                    {t('certificateCheck')}
                  </a>
                )}
              </p>
            )}
          </div>
        )}
      </header>
      {error === null ? null : <Alert tone="danger">{error}</Alert>}
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <nav aria-label={t('lessons')} className="grid content-start gap-3">
          {sections.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id; their order is the course's
            <div key={`${s.name}-${i}`} className="grid gap-1">
              {s.name === '' ? null : (
                <h2 className="text-xs font-semibold uppercase text-muted-foreground">{s.name}</h2>
              )}
              <ol className="grid gap-1">
                {s.lessons.map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      disabled={!enrolled || l.locked}
                      aria-current={l.id === current ? 'step' : undefined}
                      aria-label={t(
                        l.done ? 'lessonDone' : l.locked ? 'lessonLocked' : 'lessonOpen',
                        { name: l.name },
                      )}
                      onClick={() => go(view.course.id, l.id)}
                      className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-start text-sm disabled:opacity-60 ${
                        l.id === current ? 'border-primary bg-accent/50' : 'hover:bg-muted'
                      }`}
                    >
                      <span aria-hidden className="w-4 shrink-0">
                        {l.done ? '✓' : l.locked ? '🔒' : '○'}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block">{l.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {t(`kind_${l.kind}`)} · {t('minutes', { count: l.minutes })}
                          {l.required ? '' : ` · ${t('optional')}`}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </nav>
        <main className="grid content-start gap-4">
          {!enrolled ? (
            <Card className="grid gap-3 p-4">
              <RichTextView value={view.course.description} />
              <p className="text-sm text-muted-foreground">
                {view.course.sequential ? t('inOrder') : t('anyOrder')}
              </p>
              {view.course.enrol === 'open' ? (
                <div>
                  <Button
                    variant="primary"
                    busy={enrol.isPending}
                    onClick={() => enrol.mutate(view.course.id)}
                  >
                    {t('enrol')}
                  </Button>
                </div>
              ) : (
                <Alert tone="info">{t('assignedOnly')}</Alert>
              )}
            </Card>
          ) : current === null ? (
            <Card className="grid gap-2 p-4">
              <h2 className="text-lg font-semibold">{t('allDone')}</h2>
              <p className="text-sm text-muted-foreground">{t('allDoneHint')}</p>
            </Card>
          ) : lesson.isPending ? (
            <Spinner label={t('loading')} />
          ) : lesson.isError || open === undefined ? (
            <Alert tone="danger">{message(lesson.error)}</Alert>
          ) : (
            <article className="grid gap-4" aria-labelledby="learning-lesson">
              <h2 id="learning-lesson" className="text-lg font-semibold">
                {open.name}
              </h2>
              {open.kind !== 'video' || open.videoUrl === '' ? null : playsHere(open.videoUrl) ? (
                // biome-ignore lint/a11y/useMediaCaption: the lesson's text under the video says what it shows
                <video
                  controls
                  preload="metadata"
                  src={open.videoUrl}
                  className="w-full rounded-lg"
                />
              ) : (
                <p>
                  <a
                    href={open.videoUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-primary underline"
                  >
                    {t('watchVideo')}
                  </a>
                </p>
              )}
              <RichTextView value={open.body} />
              {open.quiz === undefined ? null : (
                <section aria-label={t('quiz')} className="grid gap-3 rounded-lg border p-4">
                  <p className="text-sm">{t('quizRule', { mark: open.quiz.passMark })}</p>
                  {open.quiz.attempts.length === 0 ? null : (
                    <ol className="grid gap-1 text-sm" aria-label={t('attempts')}>
                      {open.quiz.attempts.map((a) => (
                        <li key={a.id} className="flex items-center gap-2">
                          <span>{t('attempt', { number: a.number })}</span>
                          <Badge
                            tone={
                              a.result === 'passed'
                                ? 'success'
                                : a.result === 'failed'
                                  ? 'danger'
                                  : 'neutral'
                            }
                          >
                            {t(`result_${a.result}`)}
                          </Badge>
                          {a.percent === null ? null : (
                            <span className="tabular-nums text-muted-foreground">
                              {t('score', { value: a.percent })}
                            </span>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {open.done ? null : open.quiz.attempts.some((a) => a.result === 'open') ? (
                    <div className="grid gap-2">
                      <p className="text-sm text-muted-foreground" aria-live="polite">
                        {t('quizWaiting')}
                      </p>
                      <div>
                        <Button
                          variant="secondary"
                          busy={attempt.isPending}
                          onClick={() => attempt.mutate(open.id)}
                        >
                          {t('quizOpenAgain')}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <Button
                        variant="primary"
                        busy={attempt.isPending}
                        onClick={() => attempt.mutate(open.id)}
                      >
                        {open.quiz.attempts.length === 0 ? t('quizStart') : t('quizAgain')}
                      </Button>
                    </div>
                  )}
                </section>
              )}
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                {open.done ? (
                  <>
                    <Badge tone="success">{t('done')}</Badge>
                    {open.next === null ? null : (
                      <Button variant="secondary" onClick={() => go(view.course.id, open.next)}>
                        {t('next')}
                      </Button>
                    )}
                  </>
                ) : open.quiz !== undefined ? null : (
                  <Button
                    variant="primary"
                    busy={finish.isPending}
                    onClick={() => finish.mutate(open.id)}
                  >
                    {t('doneNext')}
                  </Button>
                )}
              </div>
            </article>
          )}
        </main>
      </div>
    </div>
  );
}
