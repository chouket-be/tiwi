import { Chapter, QuizQuestion } from '../types/course';

const STOP = new Set('the and for with that this from are what which when have has not does its into than then they each only you your can will one two more most true false statement about between because how why all any also but use used using was were their there these those would'.split(' '));
const words = (s: string) => (s.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []).filter((w) => !STOP.has(w)).map((w) => w.replace(/s$/, ''));
const textOf = (q: QuizQuestion) => [q.q, q.explain, q.type === 'mcq' ? q.options.join(' ') : q.type === 'short' ? q.answer : ''].join(' ');

const cache = new WeakMap<Chapter, Record<string, QuizQuestion[]>>();

export function sectionForQuestion(chapter: Chapter, question: QuizQuestion) {
  const groups = questionsBySection(chapter);
  // By id: a handed-in exam holds copies of its questions, read back from storage
  return chapter.sections.find((s) => groups[s.id].some((x) => x.id === question.id))?.id;
}

/** Reports section references that are not a unique list of the chapter's own IDs. Accepts unvalidated JSON. */
export function checkSectionRefs(ch: { sections?: unknown; quiz?: unknown; exercises?: unknown; simulatorIds?: unknown }, prefix: string, errors: string[]) {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  type Item = { id?: unknown } | null;
  const known = {
    questionIds: new Set((list(ch.quiz) as Item[]).map((q) => q?.id)),
    exerciseIds: new Set((list(ch.exercises) as Item[]).map((e) => e?.id)),
    simulatorIds: new Set(list(ch.simulatorIds)),
  };
  for (const section of list(ch.sections)) {
    const s = section as Record<string, unknown> | null;
    for (const [field, own] of Object.entries(known)) {
      const refs = s?.[field];
      if (refs === undefined) continue;
      if (!Array.isArray(refs) || refs.some((id) => typeof id !== 'string' || !own.has(id)) || new Set(refs).size !== refs.length) {
        errors.push(`[${prefix}:section:${String(s?.id ?? '?')}] "${field}" must list unique IDs from this chapter.`);
      }
    }
  }
}

/**
 * The questions of the quiz about each section: its `questionIds` if given, otherwise the unassigned questions
 * that match it, best match first (words in common, rare words count more).
 */
export function questionsBySection(ch: Chapter): Record<string, QuizQuestion[]> {
  const known = cache.get(ch);
  if (known) return known;
  const byId = new Map(ch.quiz.map((q) => [q.id, q]));
  const explicit = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  if (ch.sections.every((s) => s.questionIds)) {
    const out = Object.fromEntries(ch.sections.map((s) => [s.id, explicit(s.questionIds!)]));
    cache.set(ch, out);
    return out;
  }
  const bags = ch.sections.map((s) => {
    const bag = new Map<string, number>();
    for (const w of words(`${`${s.title} `.repeat(4)}${s.markdown} ${(s.keyPoints ?? []).join(' ')}`)) bag.set(w, (bag.get(w) ?? 0) + 1);
    return bag;
  });
  const idf = (w: string) => Math.log((bags.length + 0.5) / (bags.filter((b) => b.has(w)).length || bags.length));
  const found = ch.sections.map(() => [] as { q: QuizQuestion; score: number }[]);
  const assigned = new Set(ch.sections.flatMap((s) => s.questionIds ?? []));
  for (const q of ch.quiz) {
    if (assigned.has(q.id)) continue;
    const own = [...new Set(words(textOf(q)))];
    const scores = bags.map((b, i) => {
      if (ch.sections[i].questionIds) return 0;
      const size = [...b.values()].reduce((a, n) => a + n, 0);
      return own.reduce((a, w) => a + (b.has(w) ? idf(w) * (1 + Math.log(b.get(w)!)) : 0), 0) / Math.pow(size || 1, 0.25);
    });
    const best = scores.indexOf(Math.max(...scores));
    if (scores[best] > 0) found[best].push({ q, score: scores[best] });
  }
  const out = Object.fromEntries(
    ch.sections.map((s, i) => [s.id, s.questionIds ? explicit(s.questionIds) : found[i].sort((a, b) => b.score - a.score).map((x) => x.q)])
  );
  cache.set(ch, out);
  return out;
}
