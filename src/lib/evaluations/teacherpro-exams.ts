import type { AuditEntry, EvaluationCycle, EvaluationExam } from '../types';
import { examKey } from './correction-papers';

export interface TeacherProExam { id: string; name: string; date: string; openedAt: string; createdAt: string | null }

/** Written as the creator and in the audit log for everything added automatically. */
export const TEACHERPRO_ACTOR = 'TeacherPro';
/** 31 December 2026 in Baghdad: older exams were entered by hand and are never brought in. */
const FIRST_CREATED_AT = Date.parse('2026-12-31T00:00:00+03:00');
/** People sometimes type the day before or after; the same name within a week is the same exam. */
const SAME_EXAM_DAYS = 7;

export function isAutomaticExam(exam: TeacherProExam): boolean {
  return Boolean(exam.name.trim()) && Date.parse(exam.createdAt ?? '') >= FIRST_CREATED_AT;
}
/** One TeacherPro exam always gets the same id here, so a repeated run cannot add it twice. */
export function teacherProExamId(id: string): string { return `teacherpro-${id}`; }

function daysApart(left: string, right: string): number { return Math.abs(Date.parse(left) - Date.parse(right)) / 86_400_000; }

type AuditTrail = Pick<AuditEntry, 'entity' | 'entityId' | 'actor'>;
interface Current { evaluationCycles: readonly EvaluationCycle[]; evaluationExams: readonly EvaluationExam[]; audit: readonly AuditTrail[] }

/** What to write: new exams for the open Drive, and a new name or date for exams nobody touched here. */
export function planTeacherProExams(current: Current, incoming: readonly TeacherProExam[]): Array<Omit<EvaluationExam, 'createdAt' | 'createdBy'>> {
  const cycle = current.evaluationCycles.find(item => item.state === 'OPEN');
  if (!cycle) return [];
  const exams = [...current.evaluationExams];
  const changes: Array<Omit<EvaluationExam, 'createdAt' | 'createdBy'>> = [];
  for (const source of [...incoming].filter(isAutomaticExam).sort((a, b) => a.openedAt.localeCompare(b.openedAt))) {
    const id = teacherProExamId(source.id);
    const name = source.name.trim().slice(0, 300);
    const trail = current.audit.filter(entry => entry.entity === 'evaluationExams' && entry.entityId === id);
    const existing = exams.find(exam => exam.id === id);
    if (existing) {
      const untouched = existing.cycleId === cycle.id && existing.state === 'OPEN' && trail.every(entry => entry.actor === TEACHERPRO_ACTOR);
      if (untouched && (existing.name !== name || existing.date !== source.date)) changes.push({ ...existing, name, date: source.date });
      continue;
    }
    // It was added before and someone deleted it: the deletion stands.
    if (trail.length) continue;
    // Someone already added it by hand, in this Drive or an archived one.
    if (exams.some(exam => examKey(exam.name) === examKey(name) && daysApart(exam.date, source.date) <= SAME_EXAM_DAYS)) continue;
    const exam = { id, cycleId: cycle.id, name, date: source.date, note: '', state: 'OPEN' as const };
    changes.push(exam);
    exams.push({ ...exam, createdBy: TEACHERPRO_ACTOR, createdAt: source.openedAt });
  }
  return changes;
}
