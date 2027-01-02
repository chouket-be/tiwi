import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ActivityGlyph, Glyph, PageHeader, StatusIcon } from '../components/Tiwi';
import { RichContent } from '../components/RichContent';
import { post } from '../engine/api';
import { Estimate } from '../engine/Usage';
import { usePoll } from '../engine/usePoll';
import { fmt, useI18n } from '../i18n';
import { amendMockDraft, isBlankCopy, keepMock, markMock, mockPageWork, mockSecondsLeft, prepareMock, type MockSubmission } from '../session/timedMock';
import { useStudyStore } from '../store/useStudyStore';
import type { CourseMeta } from '../types/course';
import { examInProgress } from '../utils/examInProgress';
import { formatTimerMMSS } from '../utils/examTime';
import { Answer } from './Answer';
import { answerPages, answerText, restoreDraft, unreadPages, type StoredDraft } from './answerDraft';
import { MarkView } from './MarkView';
import type { Mark, PublicExercise } from './types';

const durationOf = (label: string) => {
  const h = label.match(/(\d+) ?h(?: ?(\d+))?/);
  return h ? Number(h[1]) * 60 + Number(h[2] ?? 0) : Number.parseInt(label, 10) || 120;
};

interface Kept {
  attempt?: string;
  revision?: string;
  questions: PublicExercise[];
  since: number;
  endsAt?: number;
  marks?: Mark[];
  submission?: MockSubmission;
  answers: Record<string, string>;
  sheets: Record<string, string[]>;
  drafts: Record<string, StoredDraft>;
  visited: number[];
  at: number;
}

const id = () => crypto.getRandomValues(new Uint32Array(4)).join('-');

/** Who asked last for each course: a screen that was left must not save the same questions a second time. */
const newest = new Map<string, string>();

/** The way into a mock exam, and how far its writing is: the server goes on while this screen is away. */
function MockStart({ courseId, count, minutes, starting, onStart }: {
  courseId: string; count: number; minutes: number; starting: boolean; onStart: () => void;
}) {
  const { t } = useI18n();
  const [server] = usePoll<{ written: number | null }>(`/api/mock?course=${courseId}`, 3000);
  const written = server?.written ?? null;
  const under = written !== null;
  // A writing this screen did not start (left and came back, reloaded): asking again hands over the same one
  useEffect(() => {
    if (under && !starting) onStart();
  }, [under]);
  if (starting || under) {
    return <p className="kb-caption" role="status">{written === null ? fmt(t.exercise.mockWriting, { n: count }) : fmt(t.exercise.mockProgress, { i: written, n: count })}</p>;
  }
  return (
    <section className="tiwi-card">
      {/* shortcut: 40 s a question as measured with Gemini; measure it if the assistants differ a lot */}
      <p>{fmt(t.exercise.mockIntro, { n: count, min: minutes, wait: Math.round((count * 40) / 60) })}</p>
      <Estimate kind="question" count={count} />
      <div>
        <button type="button" className="tiwi-btn tiwi-btn-primary" onClick={onStart}>
          <ActivityGlyph name="play" />
          <span>{t.session.start}</span>
        </button>
      </div>
    </section>
  );
}

/** A mock exam with new questions, written and marked by the assistant. */
export function AssistedMock({ course }: { course: CourseMeta }) {
  const { t, lang } = useI18n();
  const { recordAttempt } = useStudyStore();
  const minutes = Math.max(30, durationOf(course.exam.durationLabel));
  const count = Math.min(14, Math.max(5, Math.round(minutes / 12)));
  const [store] = useState(() => examInProgress<Kept>('assisted', course.id));
  const [exam, setExam] = useState(() => store.load());
  const [saveStatus, setSaveStatus] = useState<'saved' | 'conflict' | 'unavailable'>('saved');
  const [state] = useState(() => keepMock(store, id, setExam, setSaveStatus, exam));
  const { keep, sync } = state;
  const [conflictAt, setConflictAt] = useState<number>();
  const [, tick] = useState(0);
  const [pageWork] = useState(() => mockPageWork(() => tick((n) => n + 1)));
  const [working, setWorking] = useState<{ token: string; text: string; base?: Kept | null; writing?: true }>();
  const generating = useRef<{ base: Kept | null } | null>(null);
  const [error, setError] = useState('');
  const markingError = useRef<HTMLDivElement>(null);
  const [unreadQuestion, setUnreadQuestion] = useState<number | null>(null);
  /** Blanks found when finishing before time: how many, and where the first one is. */
  const [asking, setAsking] = useState<{ count: number; first: number }>();

  useEffect(() => {
    if (error) markingError.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    const unsubscribe = store.subscribe(sync);
    sync();
    return unsubscribe;
  }, [store, sync]);

  const questions = exam?.questions ?? [];
  const conflicted = state.conflicted();
  const at = (conflicted ? conflictAt : undefined) ?? exam?.at ?? 0;
  const q = questions[at];
  const attempt = exam?.attempt ?? exam?.since;
  const lineage = state.lineage();
  const pageScope = `${lineage}:${attempt}`;
  const pagesPending = pageWork.pending(pageScope);
  let submission = exam?.submission;
  if (!submission && exam?.marks) {
    const prepared = prepareMock(questions, exam.answers, exam.sheets, exam.drafts);
    if ('copy' in prepared) submission = { copy: prepared.copy, marks: exam.marks, run: '' };
  }
  const workToken = exam?.submission?.run ?? exam?.attempt;
  const busy = working && (working.token === workToken || ('base' in working && working.base === exam)) ? working.text : '';
  const writing = !!busy && !!working?.writing;
  const left = exam ? mockSecondsLeft(exam, minutes) : minutes * 60;
  const expired = left === 0;
  const running = !!q && !submission && !expired;
  useEffect(() => {
    if (!running) return;
    const update = () => tick((n) => n + 1);
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [running]);

  const canEdit = () => {
    const active = state.current();
    return !!active && lineage === state.lineage() && attempt === (active.attempt ?? active.since)
      && !state.blocked() && !active.submission && !active.marks && mockSecondsLeft(active, minutes) > 0;
  };

  const abandon = async () => {
    if (!window.confirm(t.mockExam.abandonConfirm)) return;
    setError('');
    setUnreadQuestion(null);
    await keep(exam, null, 'durable');
  };

  const start = async () => {
    const before = state.current();
    if (before !== exam || busy || state.blocked() || generating.current?.base === before) return;
    const generation = { base: before };
    generating.current = generation;
    const attempt = id();
    newest.set(course.id, attempt);
    setWorking({ token: attempt, text: fmt(t.exercise.mockWriting, { n: count }), base: before, writing: true });
    setAsking(undefined);
    setError('');
    setUnreadQuestion(null);
    try {
      await state.generate(before, async () => {
        // The engine holds no text of a chapter the student typed
        const chapterIds = course.chapters.filter((c) => !c.handWritten).map((c) => c.id).sort(() => Math.random() - 0.5);
        const { questions } = await post<{ questions: PublicExercise[] }>('/api/mock', { courseId: course.id, chapterIds, count });
        if (newest.get(course.id) !== attempt) throw new Error('superseded');
        const since = Date.now();
        return { attempt, questions, since, endsAt: since + minutes * 60_000, answers: {}, sheets: {}, drafts: {}, visited: [0], at: 0 };
      });
    } catch (e) {
      sync();
      if (state.current() === before) setError((e as Error).message);
    } finally {
      if (generating.current === generation) generating.current = null;
      setWorking((work) => work?.token === attempt ? undefined : work);
    }
  };

  const go = (i: number) => {
    const active = state.current();
    if (!active || lineage !== state.lineage() || attempt !== (active.attempt ?? active.since) || active.submission) return;
    if (state.conflicted()) setConflictAt(i);
    else if (i !== active.at) void keep(active, { ...active, at: i, visited: active.visited.includes(i) ? active.visited : [...active.visited, i] });
  };

  const finish = async (anyway = false) => {
    const before = state.current();
    if (!before || before !== exam || busy || state.blocked()) return;
    const prepared = submission ?? prepareMock(questions, before.answers, before.sheets, before.drafts, pageWork.pending(pageScope));
    if ('pending' in prepared) return;
    if ('unread' in prepared) {
      setUnreadQuestion(prepared.unread + 1);
      go(prepared.unread);
      return;
    }
    if (!anyway && !submission && mockSecondsLeft(before, minutes) > 0) {
      const blanks = questions.flatMap((x, i) => (isBlankCopy(prepared.copy[x.id]) ? [i] : []));
      if (blanks.length) {
        setAsking({ count: blanks.length, first: blanks[0] });
        return;
      }
    }
    if ('missingPages' in prepared && !window.confirm(t.exercise.mockMissingPages)) return;
    const run = id();
    const frozen = { copy: prepared.copy, marks: submission?.marks ?? [], run };
    setError('');
    setUnreadQuestion(null);
    setWorking({ token: run, text: fmt(t.exercise.mockMarking, { i: 1, n: questions.length }), base: before });
    try {
      // Freeze before calling the marker, even if it never returns a mark.
      if (!await keep(before, { ...before, marks: undefined, submission: frozen, answers: {}, sheets: {}, drafts: {} }, 'deferred')) return;
      await markMock(questions, frozen, {
        active: () => {
          if (!state.synced()) {
            sync();
            return false;
          }
          return lineage === state.lineage() && state.current()?.submission?.run === run;
        },
        request: (q, copy, index) => {
          setWorking({ token: run, text: fmt(t.exercise.mockMarking, { i: index + 1, n: questions.length }) });
          return post<Mark>('/api/exercise/submit', { id: q.id, ...copy, lang });
        },
        save: async (mark, q) => {
          const active = state.current();
          if (active?.submission?.run !== run) return false;
          if (!await keep(active, { ...active, submission: { ...active.submission, marks: [...active.submission.marks, mark] } }, 'deferred')) return false;
          recordAttempt(q.courseId, q.chapterId, mark.id, { score: mark.score, help: false, mistake: mark.mistake, at: Date.now() });
          return true;
        },
        error: (e) => setError((e as Error).message),
      });
    } finally {
      setWorking((work) => work?.token === run ? undefined : work);
    }
  };

  const marks = submission?.marks ?? [];
  // A blank marked by an earlier version keeps its mark
  const blanks = submission
    ? questions.filter((x) => !marks.some((m) => m.id === x.id) && submission.copy[x.id] && isBlankCopy(submission.copy[x.id]))
    : [];
  const unmarked = questions.length - marks.length - blanks.length;
  const got = marks.reduce((a, m) => a + m.got, 0);
  const max = marks.reduce((a, m) => a + m.points, 0) + blanks.reduce((a, x) => a + x.points, 0);

  return (
    <>
      <PageHeader
        title={t.app.mockExam}
        lead={course.shortTitle || course.title}
        actions={q && !submission ? <span className="tiwi-timer-row tiwi-timer"><Glyph name="timer" />{formatTimerMMSS(left)}</span> : undefined}
      />
      {error && !submission && <div className="tiwi-error" role="alert">{error}</div>}
      {saveStatus !== 'saved' && <div className="tiwi-error" role="alert">
        {saveStatus === 'conflict' ? (conflicted ? t.exercise.mockUnsavedConflict : t.exercise.mockChanged) : t.exercise.mockSaveFailed}
      </div>}
      {!submission && unreadQuestion !== null && <div className="tiwi-error" role="alert">{fmt(expired ? t.exercise.mockReadAfterTime : t.exercise.mockUnread, { n: unreadQuestion })}</div>}
      {busy && !writing && <p className="kb-caption" role="status">{busy}</p>}
      {(writing || (!q && !busy)) && <MockStart courseId={course.id} count={count} minutes={minutes} starting={writing} onStart={() => void start()} />}
      {exam && !submission && q && (
        <section className="tiwi-card">
          {expired && <p className="tiwi-callout tiwi-note" role="status">{t.exercise.mockTimeLocked}</p>}
          <div className="tiwi-filters">
            {questions.map((x, i) => (
              <button key={x.id} type="button" aria-pressed={i === at} onClick={() => go(i)}>
                {i + 1}
                {exam.answers[x.id] && <StatusIcon name="corrected" />}
              </button>
            ))}
          </div>
          <span className="kb-caption">{fmt(t.exercise.worth, { n: q.points })}</span>
          <RichContent markdown={q.question} />
          {exam.answers[q.id] && <p className="tiwi-callout tiwi-note kb-note">{exam.answers[q.id]}</p>}
          {!expired && !conflicted && exam.answers[q.id] && (
            <div>
              <button type="button" className="tiwi-btn" onClick={() => {
                const active = state.current();
                if (!active || !canEdit()) return;
                const { [q.id]: _, ...answers } = active.answers;
                void keep(active, { ...active, answers });
              }}>
                <Glyph name="refresh" />
                <span>{t.exercise.redo}</span>
              </button>
            </div>
          )}
          {(exam.visited.includes(at) ? exam.visited : [...exam.visited, at]).map((i) => {
            const x = questions[i];
            if (!x) return null;
            const shown = i === at && !exam.answers[x.id];
            return (
              <div key={`${pageScope}:${x.id}`} hidden={!shown}>
                <Answer
                  busy={conflicted || !!busy}
                  active={shown}
                  editable={!expired && !conflicted && !busy}
                  canEdit={canEdit}
                  allowExclusion={expired && !conflicted}
                  onPageWork={(kind, startedAt) => {
                    const active = state.current();
                    if (!active || !shown || active.questions[active.at]?.id !== x.id || active.answers[x.id] !== undefined
                      || attempt !== (active.attempt ?? active.since) || lineage !== state.lineage()
                      || state.blocked() || active.submission || active.marks
                      || (kind === 'upload' && mockSecondsLeft(active, minutes, startedAt) === 0)) return;
                    return pageWork.begin(pageScope, x.id);
                  }}
                  action={t.common.save}
                  draft={restoreDraft(exam.drafts[x.id])}
                  onDraft={(update, source) => {
                    if (source !== 'edit') sync();
                    const active = state.current();
                    if (!active || lineage !== state.lineage() || attempt !== (active.attempt ?? active.since) || state.blocked()) return;
                    const draft = amendMockDraft(active, x.id, update, source, minutes);
                    if (!draft) return;
                    if (!unreadPages(draft).length) setUnreadQuestion((n) => n === i + 1 ? null : n);
                    void keep(active, { ...active, drafts: { ...active.drafts, [x.id]: draft } });
                  }}
                  onSubmit={() => {
                    const active = state.current();
                    if (!active || !canEdit() || pageWork.pending(pageScope, x.id)) return;
                    const draft = restoreDraft(active.drafts[x.id]);
                    if (unreadPages(draft).length) return;
                    if (draft.missingPages && (!window.confirm(t.exercise.mockMissingPages) || !canEdit())) return;
                    const text = answerText(draft);
                    if (!text.trim()) return;
                    const next = Math.min(i + 1, questions.length - 1);
                    void keep(active, {
                      ...active, answers: { ...active.answers, [x.id]: text }, sheets: { ...active.sheets, [x.id]: answerPages(draft) },
                      at: next, visited: active.visited.includes(next) ? active.visited : [...active.visited, next],
                    });
                  }}
                />
              </div>
            );
          })}
          {pagesPending && <p className="kb-caption" role="status">{t.exercise.mockPagesPending}</p>}
          <div className="kb-row">
            <button type="button" className="tiwi-btn" disabled={pagesPending || conflicted || !!busy} onClick={() => void finish()}>{t.exercise.mockFinish}</button>
            <button type="button" className="kb-link kb-tap" disabled={conflicted || !!busy} onClick={() => void abandon()}>{t.mockExam.abandon}</button>
          </div>
        </section>
      )}
      {submission && (
        <section className="tiwi-card">
          <h2 className="kb-heading">{marks.length || !unmarked ? fmt(t.exercise.points, { got, points: max }) : t.exercise.mockSubmitted}</h2>
          {error && <div ref={markingError} className="tiwi-error" role="alert">{error}</div>}
          <div className="kb-row">
            {unmarked > 0 ? <>
              <span>{fmt(t.exercise.mockUnmarked, { n: unmarked })}</span>
              <button type="button" className="tiwi-btn" disabled={conflicted || !!busy} onClick={() => void finish()}>
                <Glyph name="refresh" />
                <span>{t.app.workspaceRetry}</span>
              </button>
              <button type="button" className="kb-link kb-tap" disabled={conflicted || !!busy} onClick={() => void abandon()}>{t.mockExam.abandon}</button>
            </> : (<>
              <button type="button" className="tiwi-btn" disabled={conflicted || !!busy} onClick={() => void start()}>{t.exercise.mockStartAnother}</button>
              {!busy && <Estimate kind="question" count={count} />}
            </>)}
          </div>
          {questions.map((question, i) => {
            const mark = marks.find((m) => m.id === question.id);
            const answer = submission.copy[question.id]?.answer;
            return (
              <details key={question.id} className="tiwi-disclosure">
                <summary>{i + 1}. {mark ? fmt(t.exercise.points, { got: mark.got, points: mark.points }) : blanks.includes(question) ? t.mockExam.untried : t.exercise.yourAnswer}</summary>
                <RichContent markdown={question.question} />
                {mark ? <MarkView mark={mark} answer={answer} /> : !blanks.includes(question) && <p className="tiwi-callout tiwi-note kb-note">{answer}</p>}
              </details>
            );
          })}
        </section>
      )}
      {asking && q && !submission && !expired && (
        <ConfirmDialog
          stacked
          title={asking.count === 1 ? t.mockExam.blankTitleOne : fmt(t.mockExam.blankTitle, { n: asking.count })}
          confirmLabel={t.mockExam.submitAnyway}
          cancelLabel={t.mockExam.backToFirst}
          onCancel={() => { setAsking(undefined); go(asking.first); }}
          onConfirm={() => { setAsking(undefined); void finish(true); }}
        >
          <p className="kb-caption">{asking.count === 1 ? t.mockExam.blankNoteOne : t.mockExam.blankNote}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
