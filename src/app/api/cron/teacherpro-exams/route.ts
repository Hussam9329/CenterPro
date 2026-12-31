import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError, apiRoute, jsonResponse } from '@/server/http';
import { syncTeacherProExams } from '@/server/teacherpro-exams';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Vercel sends CRON_SECRET with each scheduled call (vercel.json). Nobody else may start it. */
export async function GET(request: Request) {
  return apiRoute(async () => {
    const secret = process.env.CRON_SECRET?.trim() ?? '';
    const authorization = request.headers.get('authorization') ?? '';
    if (secret.length < 16 || !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))) throw new ApiError(401, 'غير مصرح بتشغيل هذه المهمة.');
    try { return jsonResponse(await syncTeacherProExams(new Date())); }
    catch (error) {
      // The reason only: database errors can carry row values.
      console.error(`[centerpro] TeacherPro exam check failed: ${error instanceof ApiError ? error.message : 'database or validation error'}`);
      throw error;
    }
  });
}
