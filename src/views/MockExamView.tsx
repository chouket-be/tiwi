import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityGlyph, Chip, Glyph, PageHeader, StatusIcon } from '../components/Tiwi';
import { RichContent, RichInline } from '../components/RichContent';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ItemActions } from '../components/ItemActions';
import { QuizCard } from './ChapterView';
import { fmt, useI18n } from '../i18n';
import { CourseMeta, QuizQuestion } from '../types/course';
import { quizKey, useStudyStore } from '../store/useStudyStore';
import type { ExamAttempt } from '../utils/mastery';
import { alreadySubmitted, examInProgress, keepSubmitted } from '../utils/examInProgress';
import { formatTimerMMSS } from '../utils/examTime';
import { outcomeOf, tally } from '../utils/mockResult';
import { routeToHash } from '../utils/router';
import { sectionForQuestion } from '../utils/sectionQuestions';

interface ExamItem {
  chapterId: string;
  chapterTitle: string;
  chapterNum: number;
  question: QuizQuestion;
}

/** What is kept of an exam being taken, then of its handed-in copy until a new one. */
interface Kept {
  items: ExamItem[];
  mcqAnswers: Record<number, number[]>;
  tfAnswers: Record<number, boolean>;
  shortDrafts: Record<number, string>;
  endsAt: number;
  useTimer: boolean;
  submittedAt?: number;
  shortSelfGrade?: Record<number, { correct: boolean; attempt: ExamAttempt }>;
}

interface MockExamViewProps {
  course: CourseMeta;
}

export function MockExamView({ course }: MockExamViewProps) {
  const { t } = useI18n();
  const { state, recordQuizAnswer } = useStudyStore();
  const store = useMemo(() => examInProgress<Kept>('quiz', course.id), [course.id]);
  // Not an exam of a chapter the course no longer has
  const [kept] = useState(() => {
    const found = store.load();
    return found?.items.every((i) => course.chapters.some((c) => c.id === i.chapterId)) ? found : null;
  });
  const recorded = useRef(kept?.submittedAt !== undefined);
  const [phase, setPhase] = useState<'setup' | 'active' | 'graded'>(!kept ? 'setup' : kept.submittedAt ? 'graded' : 'active');
  const [submittedAt, setSubmittedAt] = useState(kept?.submittedAt);
  const [selectedChapters, setSelectedChapters] = useState<string[]>(() => course.chapters.map((c) => c.id));
  const [count, setCount] = useState(10);
  const [minutes, setMinutes] = useState(20);
  const [useTimer, setUseTimer] = useState(kept?.useTimer ?? true);

  const [items, setItems] = useState<ExamItem[]>(kept?.items ?? []);
  const [mcqAnswers, setMcqAnswers] = useState<Record<number, number[]>>(kept?.mcqAnswers ?? {});
  const [tfAnswers, setTfAnswers] = useState<Record<number, boolean>>(kept?.tfAnswers ?? {});
  const [shortDrafts, setShortDrafts] = useState<Record<number, string>>(kept?.shortDrafts ?? {});
  const [shortSelfGrade, setShortSelfGrade] = useState(kept?.shortSelfGrade ?? {});
  // The clock runs on while the student is away, as in the exam room
  const [endsAt, setEndsAt] = useState(kept?.endsAt ?? 0);
  const [remainingSec, setRemainingSec] = useState(() => (kept ? Math.max(0, Math.round((kept.endsAt - Date.now()) / 1000)) : 0));
  const [asking, setAsking] = useState(false);
  /** The question to bring into view, once the dialog is gone. */
  const [goTo, setGoTo] = useState<number>();
  /** The blanks being worked, as they stood when the student asked. */
  const [practice, setPractice] = useState<number[] | null>(null);

  const pool = useMemo(() => {
    const list: ExamItem[] = [];
    for (const ch of course.chapters) {
      if (!selectedChapters.includes(ch.id)) continue;
      for (const q of ch.quiz) {
        list.push({ chapterId: ch.id, chapterTitle: ch.title, chapterNum: ch.num, question: q });
      }
    }
    return list;
  }, [course.chapters, selectedChapters]);

  useEffect(() => {
    if (phase !== 'active' || !useTimer) return;
    if (remainingSec <= 0) {
      setPhase('graded');
      return;
    }
    const id = window.setInterval(() => setRemainingSec(Math.max(0, Math.round((endsAt - Date.now()) / 1000))), 1000);
    return () => window.clearInterval(id);
  }, [phase, useTimer, remainingSec, endsAt]);

  useEffect(() => {
    const exam = { items, mcqAnswers, tfAnswers, shortDrafts, endsAt, useTimer };
    // A tab left behind never turns a handed-in copy back into a running one
    if (phase === 'active' && !alreadySubmitted(store.load(), endsAt)) store.save(exam);
    if (phase === 'graded' && submittedAt) keepSubmitted(store, { ...exam, submittedAt, shortSelfGrade });
  }, [store, phase, items, mcqAnswers, tfAnswers, shortDrafts, shortSelfGrade, submittedAt, endsAt, useTimer]);

  const newExam = () => {
    // Only this report: another tab may already be running the next exam
    if (alreadySubmitted(store.load(), endsAt)) store.clear();
    setPractice(null);
    setPhase('setup');
  };

  useEffect(() => {
    if (goTo === undefined) return;
    const question = document.getElementById(`mock-q-${goTo}`);
    question?.focus({ preventScroll: true });
    question?.scrollIntoView({ block: 'center' });
    setGoTo(undefined);
  }, [goTo]);

  const abandon = () => {
    if (!window.confirm(t.mockExam.abandonConfirm)) return;
    // Handed in from another tab meanwhile: its report is not this tab's to throw away
    if (!alreadySubmitted(store.load(), endsAt)) store.clear();
    setPhase('setup');
  };

  const startExam = () => {
    const shuffled = pool.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setItems(shuffled.slice(0, Math.max(1, Math.min(count, shuffled.length))));
    setMcqAnswers({});
    setTfAnswers({});
    setShortDrafts({});
    setShortSelfGrade({});
    setSubmittedAt(undefined);
    setAsking(false);
    setPractice(null);
    setRemainingSec(minutes * 60);
    setEndsAt(Date.now() + minutes * 60_000);
    recorded.current = false;
    setPhase('active');
  };

  const outcomes = items.map((it, idx) =>
    outcomeOf(it.question, { mcq: mcqAnswers[idx], tf: tfAnswers[idx], draft: shortDrafts[idx], selfGrade: shortSelfGrade[idx]?.correct })
  );
  const counts = tally(outcomes);

  // The answers count for the level of each chapter; the short answers count when the student grades them.
  useEffect(() => {
    if (phase !== 'graded' || recorded.current) return;
    recorded.current = true;
    const handed = store.load();
    // Handed in from another tab meanwhile: that copy is the exam, and it is already recorded
    if (handed && alreadySubmitted(handed, endsAt)) {
      setMcqAnswers(handed.mcqAnswers);
      setTfAnswers(handed.tfAnswers);
      setShortDrafts(handed.shortDrafts);
      setShortSelfGrade(handed.shortSelfGrade ?? {});
      setSubmittedAt(handed.submittedAt);
      return;
    }
    setSubmittedAt(Date.now());
    items.forEach((it, idx) => {
      // A blank is not a mistake; a short answer waits for the student's own judgement
      if (it.question.type === 'short' || outcomes[idx] === 'blank') return;
      recordQuizAnswer(course.id, it.chapterId, it.question.id, outcomes[idx] === 'right');
    });
  }, [phase, items, outcomes, course.id, recordQuizAnswer, store, endsAt]);
  const gradeShort = (idx: number, item: ExamItem, ok: boolean) => {
    const grade = shortSelfGrade[idx];
    if (grade?.correct === ok) return;
    const attempt = grade?.attempt ?? {
      at: Date.now(),
      before: state.quizResults[quizKey(course.id, item.chapterId, item.question.id)],
    };
    setShortSelfGrade((prev) => ({ ...prev, [idx]: { correct: ok, attempt } }));
    recordQuizAnswer(course.id, item.chapterId, item.question.id, ok, attempt);
  };

  if (!course.chapters.length) {
    return (
      <>
        <PageHeader title={fmt(t.mockExam.emptyTitle, { code: course.code })} />
        <div className="tiwi-empty">{fmt(t.mockExam.emptyBody, { code: course.code })}</div>
      </>
    );
  }

  if (phase === 'setup') {
    return (
      <>
        <PageHeader title={t.mockExam.title} />
        <div className="tiwi-card kb-measure">
          <fieldset className="kb-fieldset">
            <legend className="kb-heading">{t.mockExam.includedChapters}</legend>
            {course.chapters.map((ch) => {
              const checked = selectedChapters.includes(ch.id);
              return (
                <label key={ch.id} className="tiwi-checkbox">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setSelectedChapters((prev) => (checked ? prev.filter((id) => id !== ch.id) : [...prev, ch.id]))
                    }
                  />
                  <span className="kb-caption kb-num">{String(ch.num).padStart(2, '0')}</span>
                  <span>{ch.title}</span>
                  <span className="kb-caption kb-num kb-check-end">{ch.quiz.length} q</span>
                </label>
              );
            })}
          </fieldset>

          <div className="sim-controls-grid">
            <div className="sim-control">
              <label htmlFor="ex-count">
                <span>{fmt(t.mockExam.questionsMax, { n: pool.length })}</span>
                <span className="kb-num">{Math.min(count, pool.length)}</span>
              </label>
              <input
                id="ex-count"
                type="range"
                min="1"
                max={Math.max(1, pool.length)}
                value={Math.min(count, Math.max(1, pool.length))}
                onChange={(e) => setCount(Number(e.target.value))}
              />
            </div>

            <div className="sim-control">
              <label htmlFor="ex-time">
                <span>{t.mockExam.timerMinutes}</span>
                <span className="kb-num">{useTimer ? fmt(t.mockExam.minUnit, { n: minutes }) : t.mockExam.untimed}</span>
              </label>
              <input
                id="ex-time"
                type="range"
                min="5"
                max="90"
                step="5"
                disabled={!useTimer}
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
              />
              <label className="tiwi-checkbox">
                <input type="checkbox" checked={useTimer} onChange={(e) => setUseTimer(e.target.checked)} />
                <span>{t.mockExam.enableTimer}</span>
              </label>
            </div>
          </div>

          <div className="kb-row">
            <button type="button" className="tiwi-btn tiwi-btn-primary" disabled={pool.length === 0} onClick={startExam}>
              <ActivityGlyph name="play" />
              <span>{t.mockExam.startExam}</span>
            </button>
            <a href={routeToHash({ name: 'course', courseId: course.id })} className="kb-link kb-tap">
              <Glyph name="back" />
              <span>{t.mockExam.backToCourse}</span>
            </a>
          </div>
        </div>
      </>
    );
  }

  const totalScore = phase === 'graded' ? counts.right : 0;
  const scorePct = items.length > 0 ? Math.round((100 * totalScore) / items.length) : 0;
  const timeLeft = formatTimerMMSS(remainingSec);
  const firstBlank = outcomes.indexOf('blank');
  /** Still in the course: not set aside as « not useful ». */
  const offered = (idx: number) =>
    course.chapters.some((c) => c.id === items[idx].chapterId && c.quiz.some((q) => q.id === items[idx].question.id));
  /** Blanks not answered since the copy was handed in. */
  const untried = items.flatMap((it, idx) =>
    outcomes[idx] === 'blank' && offered(idx) && (state.quizResults[quizKey(course.id, it.chapterId, it.question.id)]?.lastAnswered ?? 0) <= (submittedAt ?? Infinity)
      ? [idx]
      : []
  );
  const handIn = () => {
    setAsking(false);
    setPhase('graded');
    window.scrollTo({ top: 0 });
  };
  const submit = () => {
    // Time up hands the copy in as it is
    if (firstBlank >= 0 && (!useTimer || remainingSec > 0)) setAsking(true);
    else handIn();
  };
  /** After the correction, a choice says in words whether it was expected or a mistake. */
  const verdict = (expected: boolean, chosen: boolean) =>
    expected ? (
      <Chip tone="ok" icon="corrected">{t.mockExam.optionRight}</Chip>
    ) : chosen ? (
      <Chip tone="err" icon="error">{t.mockExam.optionWrong}</Chip>
    ) : null;

  return (
    <>
      <PageHeader
        title={phase === 'active' ? t.mockExam.inProgress : t.mockExam.results}
        lead={phase === 'active' ? fmt(t.mockExam.activeMeta, { n: items.length }) : fmt(t.mockExam.scoreMeta, { ok: totalScore, total: items.length, pct: scorePct })}
        actions={
          <>
            {phase === 'active' && useTimer && (
              <span className="kb-row tiwi-timer" data-state={remainingSec < 60 ? 'urgent' : undefined}>
                <Glyph name="timer" />
                {timeLeft}
              </span>
            )}
            {phase === 'active' ? (
              <button type="button" className="tiwi-btn tiwi-btn-primary" onClick={submit}>
                {t.mockExam.submitExam}
              </button>
            ) : (
              <button type="button" className="tiwi-btn" onClick={newExam}>
                <Glyph name="refresh" />
                <span>{t.mockExam.newExam}</span>
              </button>
            )}
          </>
        }
      />

      {phase === 'graded' && (
        <div className="tiwi-card kb-measure">
          <p className="kb-flat">{fmt(t.mockExam.report, counts)}</p>
          {counts.pending > 0 && <p className="kb-caption kb-flat">{fmt(t.mockExam.pending, { n: counts.pending })}</p>}
          {!practice && untried.length > 0 && (
            <div>
              <button type="button" className="tiwi-btn tiwi-btn-primary" onClick={() => setPractice(untried)}>
                {fmt(t.mockExam.workUntried, { n: untried.length })}
              </button>
            </div>
          )}
          <h2 className="kb-heading">{t.mockExam.breakdown}</h2>
          {Array.from(new Set(items.map((i) => i.chapterId))).map((chId) => {
            const subset = items.map((it, idx) => ({ it, idx })).filter((x) => x.it.chapterId === chId);
            const ok = subset.filter((x) => outcomes[x.idx] === 'right').length;
            const pct = Math.round((100 * ok) / subset.length);
            return (
              <div key={chId} className="kb-stack kb-tight">
                <div className="kb-row kb-split kb-nowrap">
                  <span>{String(subset[0].it.chapterNum).padStart(2, '0')}. {subset[0].it.chapterTitle}</span>
                  <span className="kb-caption kb-num">{ok}/{subset.length}</span>
                </div>
                <div className="tiwi-course-progress">
                  <i style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
          <p className="kb-caption kb-flat">{t.mockExam.shortNote}</p>
        </div>
      )}

      {practice ? (
        <div className="kb-stack kb-measure">
          <div className="kb-row kb-split">
            <h2 className="kb-heading">{fmt(t.mockExam.untriedTitle, { n: practice.filter(offered).length })}</h2>
            <button type="button" className="kb-link kb-tap" onClick={() => setPractice(null)}>{t.mockExam.seeCopy}</button>
          </div>
          {practice.filter(offered).map((idx) => {
            const { chapterId, question } = items[idx];
            return (
              <QuizCard
                key={idx}
                question={question}
                index={idx + 1}
                report={<ItemActions courseId={course.id} chapterId={chapterId} id={question.id} kind="quiz" />}
                onGrade={(ok) => recordQuizAnswer(course.id, chapterId, question.id, ok)}
              />
            );
          })}
        </div>
      ) : (
      <div className="kb-stack kb-measure">
        {items.map((item, idx) => {
          const q = item.question;
          const isGraded = phase === 'graded';
          const outcome = outcomes[idx];
          const blank = isGraded && outcome === 'blank';
          // A blank shows nothing of the answer, so that working on it later is not copying
          const shown = isGraded && !blank;
          const isMulti = q.type === 'mcq' && Array.isArray(q.answer);
          const correction = isGraded && (
            <div className="tiwi-correction tiwi-callout tiwi-note">
              <RichContent markdown={q.explain} />
              {outcome !== 'right' && (
                <a className="kb-link kb-tap" href={routeToHash({
                  name: 'chapter', courseId: course.id, chapterId: item.chapterId, tab: 'study',
                  section: sectionForQuestion(course.chapters.find((ch) => ch.id === item.chapterId)!, q),
                })}>{t.chapter.revisit}</a>
              )}
            </div>
          );

          return (
            <article key={`${item.chapterId}-${q.id}-${idx}`} id={`mock-q-${idx}`} tabIndex={-1} className="tiwi-check">
              <div className="kb-row kb-split kb-caption">
                <span>
                  <span className="kb-num">#{idx + 1}</span> · {t.common.chapterShort} {String(item.chapterNum).padStart(2, '0')} ·{' '}
                  {q.type === 'mcq' ? (isMulti ? t.mockExam.badgeMulti : t.mockExam.badgeMcq) : q.type === 'tf' ? t.mockExam.badgeTf : t.mockExam.badgeShort}
                </span>
                {isGraded && (
                  <Chip
                    tone={outcome === 'right' ? 'ok' : outcome === 'wrong' ? 'err' : 'warn'}
                    icon={outcome === 'right' ? 'corrected' : outcome === 'wrong' ? 'error' : 'todo'}
                  >
                    {{ right: t.chapter.passed, wrong: t.chapter.needsReview, blank: t.mockExam.untried, pending: t.mockExam.toAssess }[outcome]}
                  </Chip>
                )}
              </div>

              <RichContent markdown={q.q} />

              {q.type === 'mcq' && (
                <div className="kb-options">
                  {q.options.map((opt, optIdx) => {
                    const chosen = mcqAnswers[idx] ?? [];
                    const isSelected = chosen.includes(optIdx);
                    const expected = Array.isArray(q.answer) ? q.answer : [q.answer];
                    return (
                      <button
                        key={optIdx}
                        type="button"
                        disabled={isGraded}
                        className="tiwi-option"
                        data-state={shown ? (expected.includes(optIdx) ? 'correct' : isSelected ? 'incorrect' : undefined) : undefined}
                        aria-pressed={isSelected}
                        onClick={() => {
                          setMcqAnswers((prev) => {
                            const curr = prev[idx] ?? [];
                            if (isMulti) {
                              return { ...prev, [idx]: curr.includes(optIdx) ? curr.filter((x) => x !== optIdx) : [...curr, optIdx] };
                            }
                            return { ...prev, [idx]: [optIdx] };
                          });
                        }}
                      >
                        <span className="kb-num">{String.fromCharCode(65 + optIdx)}.</span>
                        <span><RichInline text={opt} /></span>
                        {shown && verdict(expected.includes(optIdx), isSelected)}
                      </button>
                    );
                  })}
                </div>
              )}

              {q.type === 'tf' && (
                <div className="kb-options">
                  {[true, false].map((val) => {
                    const active = tfAnswers[idx] === val;
                    return (
                      <button
                        key={String(val)}
                        type="button"
                        disabled={isGraded}
                        className="tiwi-option"
                        data-state={shown ? (val === q.answer ? 'correct' : active ? 'incorrect' : undefined) : undefined}
                        aria-pressed={active}
                        onClick={() => setTfAnswers((prev) => ({ ...prev, [idx]: val }))}
                      >
                        <span />
                        <span>{val ? t.common.trueLabel : t.common.falseLabel}</span>
                        {shown && verdict(val === q.answer, active)}
                      </button>
                    );
                  })}
                </div>
              )}

              {q.type === 'short' && (
                <>
                  <textarea
                    className="tiwi-input kb-textarea"
                    disabled={isGraded}
                    placeholder={t.mockExam.shortPlaceholder}
                    value={shortDrafts[idx] ?? ''}
                    onChange={(e) => setShortDrafts((prev) => ({ ...prev, [idx]: e.target.value }))}
                  />
                  {shown && (
                    <div className="tiwi-correction kb-stack">
                      <strong className="kb-caption">{t.mockExam.modelAnswer}</strong>
                      <RichContent markdown={q.answer} />
                      <div className="tiwi-filters">
                        {[true, false].map((value) => (
                          <button
                            key={String(value)}
                            type="button"
                            aria-pressed={shortSelfGrade[idx]?.correct === value}
                            onClick={() => gradeShort(idx, item, value)}
                          >
                            <StatusIcon name={value ? 'corrected' : 'error'} />
                            {value ? t.mockExam.countCorrect : t.mockExam.countMissed}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {blank ? (
                <details className="tiwi-disclosure">
                  <summary>{t.mockExam.seeCorrection}</summary>
                  {q.type === 'short' ? (
                    <>
                      <p className="kb-flat"><strong>{t.mockExam.rightAnswer}</strong></p>
                      <RichContent markdown={q.answer} />
                    </>
                  ) : (
                    <p className="kb-flat">
                      <strong>{t.mockExam.rightAnswer}</strong>{' '}
                      <RichInline text={q.type === 'tf' ? (q.answer ? t.common.trueLabel : t.common.falseLabel) : [q.answer].flat().map((i) => q.options[i]).join(', ')} />
                    </p>
                  )}
                  {correction}
                </details>
              ) : (
                correction
              )}
            </article>
          );
        })}
      </div>
      )}

      {phase === 'active' && asking && (
        <ConfirmDialog
          stacked
          title={counts.blank === 1 ? t.mockExam.blankTitleOne : fmt(t.mockExam.blankTitle, { n: counts.blank })}
          confirmLabel={t.mockExam.submitAnyway}
          cancelLabel={t.mockExam.backToFirst}
          onCancel={() => { setAsking(false); setGoTo(firstBlank); }}
          onConfirm={handIn}
        >
          <p className="kb-caption">{counts.blank === 1 ? t.mockExam.blankNoteOne : t.mockExam.blankNote}</p>
        </ConfirmDialog>
      )}

      {phase === 'active' && (
        <div className="kb-row kb-measure">
          <button type="button" className="tiwi-btn tiwi-btn-primary" onClick={submit}>
            {t.mockExam.submitExam}
          </button>
          <button type="button" className="kb-link kb-tap" onClick={abandon}>
            <Glyph name="close" />
            <span>{t.mockExam.abandon}</span>
          </button>
        </div>
      )}
    </>
  );
}
