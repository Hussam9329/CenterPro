import { z } from 'zod';
import { requireIdentity, stampAuditMetadata, withState } from '@/server/auth';
import { bumpRevision, saveData } from '@/server/db/repository';
import { markUnresolvedPresent } from '@/server/domain';
import { ApiError, apiRoute, jsonResponse, readJson } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const schema = z.strictObject({ workdayId: z.string().min(1).max(500), employeeIds: z.array(z.string().min(1).max(500)).min(1).max(5000) });

/** Marks the confirmed, still-unresolved people present in one transaction. It decides from
 * the locked records rather than the caller's revision, so scans arriving at the same moment
 * neither block the manager nor get overwritten. */
export async function POST(request: Request) {
  return apiRoute(async () => {
    const input = await readJson(request, schema, 1024 * 1024);
    return jsonResponse(await withState(request, async context => {
      const { actor } = requireIdentity(context);
      if (actor.role === 'QR_DISPLAY') throw new ApiError(403, 'حساب شاشة الحضور مخصص لعرض رمز QR فقط.');
      let result: ReturnType<typeof markUnresolvedPresent>;
      try { result = markUnresolvedPresent(context.data, actor, input.workdayId, input.employeeIds, context.revision, context.now); }
      catch (error) { throw new ApiError(400, error instanceof Error ? error.message : 'تعذر تسجيل الحضور.'); }
      if (result.count) {
        stampAuditMetadata(request, context.data, result.after);
        await saveData(context.tx, context.data, result.after);
        await bumpRevision(context.tx);
      }
      return { count: result.count };
    }));
  });
}
