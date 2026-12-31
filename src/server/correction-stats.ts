import { z } from 'zod';
import type { CorrectionExam, CorrectionPapers } from '@/lib/evaluations/correction-papers';
import { baghdadDate } from '@/server/auth';
import { ApiError } from '@/server/http';

const STATS_URL = 'https://correction-iota.vercel.app/api/achievement-stats';
const TIMEOUT_MS = 20_000;
const statsSchema = z.object({
  filters: z.object({ cycles: z.array(z.object({ exams: z.array(z.object({ id: z.string(), name: z.string(), createdAt: z.string().nullable() })) })) }),
  selection: z.object({ examIds: z.array(z.string()) }),
  correctors: z.array(z.object({ userId: z.string().nullable(), name: z.string(), corrected: z.number().int().nonnegative() })).nullable(),
});

/** Correction keeps one copy of an exam per course; copies share the name and creation time. */
function groupExams(stats: z.infer<typeof statsSchema>): CorrectionExam[] {
  const groups = new Map<string, CorrectionExam & { createdAt: number }>();
  for (const exam of stats.filters.cycles.flatMap(cycle => cycle.exams)) {
    const createdAt = Date.parse(exam.createdAt ?? '');
    const known = Number.isFinite(createdAt);
    const key = JSON.stringify([exam.name.trim(), known ? createdAt : exam.id]);
    const group = groups.get(key);
    if (group) group.ids.push(exam.id);
    else groups.set(key, { ids: [exam.id], name: exam.name.trim(), date: known ? baghdadDate(new Date(createdAt)) : null, createdAt: known ? createdAt : 0 });
  }
  return [...groups.values()].sort((a, b) => b.createdAt - a.createdAt).map(({ ids, name, date }) => ({ ids, name, date }));
}

/** The numbers of Correction's «إحصائيات الإنجاز» page. The key stays on the server and is never logged. */
export async function readCorrectionPapers(examIds: readonly string[]): Promise<CorrectionPapers> {
  const key = process.env.CORRECTION_STATS_API_KEY?.trim();
  if (!key) throw new ApiError(503, 'الربط مع نظام التصحيح غير مفعّل بعد. أضف مفتاح الربط إلى إعدادات الخادم.');
  const url = new URL(STATS_URL);
  if (examIds.length) url.searchParams.set('exams', examIds.join(','));
  let body: unknown;
  try {
    const response = await fetch(url, { headers: { 'X-Api-Key': key }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    body = await response.json();
  } catch { throw new ApiError(502, 'تعذر جلب الأعداد من نظام التصحيح. حاول مرة أخرى.'); }
  const parsed = statsSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(502, 'وصلت بيانات غير متوقعة من نظام التصحيح. لم يتغير أي عدد.');
  const exams = groupExams(parsed.data);
  // An exam deleted in Correction would silently lower everyone's numbers.
  if (examIds.some(id => !parsed.data.selection.examIds.includes(id))) return { exams, correctors: null };
  return { exams, correctors: parsed.data.correctors?.map(item => ({ key: item.userId === null ? `name:${item.name}` : `id:${item.userId}`, name: item.name, papers: item.corrected })) ?? null };
}
