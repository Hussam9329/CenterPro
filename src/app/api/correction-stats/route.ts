import { z } from 'zod';
import { hasEmployeePermission } from '@/lib/permissions';
import { requireIdentity, withReadState } from '@/server/auth';
import { readCorrectionPapers } from '@/server/correction-stats';
import { ApiError, apiRoute, jsonResponse } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const examIdsSchema = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)).max(60);

export async function GET(request: Request) {
  return apiRoute(async () => {
    const ids = examIdsSchema.safeParse((new URL(request.url).searchParams.get('exams') ?? '').split(',').filter(Boolean));
    if (!ids.success) throw new ApiError(400, 'اختيار الامتحان غير صالح.');
    // Only accounts that may enter these numbers can read them. The database is released before calling Correction.
    await withReadState(request, [], async context => {
      const { actor } = requireIdentity(context);
      const employee = context.data.employees.find(item => item.id === actor.employeeId);
      const allowed = actor.role === 'SUPER_ADMIN' || (actor.role === 'EMPLOYEE' && (hasEmployeePermission(employee, 'AUDIT_REVIEW', 'create') || hasEmployeePermission(employee, 'AUDIT_REVIEW', 'edit')));
      if (!allowed) throw new ApiError(403, 'لا يملك هذا الحساب صلاحية إدخال بيانات التدقيق.');
    });
    return jsonResponse(await readCorrectionPapers([...new Set(ids.data)]));
  });
}
