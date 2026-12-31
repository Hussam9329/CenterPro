import { inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isAutomaticExam, planTeacherProExams, TEACHERPRO_ACTOR, teacherProExamId, type TeacherProExam } from '@/lib/evaluations/teacherpro-exams';
import type { DemoSession } from '@/lib/types';
import { withDatabase } from '@/server/db/connection';
import { bumpRevision, loadCollections, loadData, lockState, saveData } from '@/server/db/repository';
import { audit } from '@/server/db/schema';
import { applyMutation } from '@/server/domain';
import { ApiError } from '@/server/http';

const EXAMS_URL = 'https://teacherpro-eight.vercel.app/api/integrations/centerpro/exams';
const TIMEOUT_MS = 20_000;
const RECENT_MS = 2 * 60 * 60 * 1000;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const examsSchema = z.object({
  ok: z.literal(true),
  exams: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), name: z.string(), date: day, openedAt: z.iso.datetime(), createdAt: z.iso.datetime().nullable() })).max(500),
});

async function readTeacherProExams(): Promise<TeacherProExam[]> {
  const token = process.env.TEACHERPRO_EXAMS_TOKEN?.trim();
  if (!token) throw new ApiError(503, 'الربط مع TeacherPro غير مفعّل بعد.');
  let body: unknown;
  try {
    const response = await fetch(EXAMS_URL, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    body = await response.json();
  } catch { throw new ApiError(502, 'تعذر جلب الامتحانات من TeacherPro.'); }
  const parsed = examsSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(502, 'وصلت بيانات غير متوقعة من TeacherPro.');
  return parsed.data.exams;
}

/** Runs every ten minutes. The database is opened only while an exam is new, and once an hour
 * for later edits, so an idle center does not keep it awake. Failed runs repeat by themselves. */
export async function syncTeacherProExams(now: Date): Promise<{ changed: number }> {
  const exams = (await readTeacherProExams()).filter(isAutomaticExam);
  const due = exams.some(exam => now.getTime() - Date.parse(exam.openedAt) < RECENT_MS) || now.getUTCMinutes() < 10;
  if (!exams.length || !due) return { changed: 0 };
  return withDatabase(async db => {
    // A small read without a lock first: almost every run ends here.
    const known = await loadCollections(db, ['evaluationCycles', 'evaluationExams']);
    const entityId = sql<string>`${audit.record}->>'entityId'`;
    const trail = await db.select({ record: audit.record }).from(audit).where(inArray(entityId, exams.map(exam => teacherProExamId(exam.id))));
    if (!planTeacherProExams({ ...known, audit: trail.map(row => row.record) }, exams).length) return { changed: 0 };
    return db.transaction(async tx => {
      const revision = await lockState(tx);
      const before = await loadData(tx);
      const upsert = planTeacherProExams(before, exams).map(exam => ({ createdAt: now.toISOString(), createdBy: TEACHERPRO_ACTOR, ...exam }));
      if (!upsert.length) return { changed: 0 };
      // The ordinary server rules, dates and audit log apply, exactly as for an exam added by hand.
      const actor: DemoSession = { kind: 'SYSTEM', role: 'SUPER_ADMIN', name: TEACHERPRO_ACTOR };
      const after = applyMutation(before, actor, { revision, changes: [{ collection: 'evaluationExams', upsert }] }, now);
      await saveData(tx, before, after);
      await bumpRevision(tx);
      return { changed: upsert.length };
    });
  });
}
