import { randomUUID } from 'node:crypto';
import { bulkPresentAudit, bulkPresentRecords } from '@/lib/attendance-quick-review';
import { assertEvaluationMutation } from '@/lib/evaluations';
import { getMonthPayroll } from '@/lib/payroll';
import { hasEmployeePermission } from '@/lib/permissions';
import type { MutationRequest } from '@/lib/server-contract';
import type { DemoData, DemoSession } from '@/lib/types';
import { applyAttendanceChanges } from './domain/attendance';
import { audit, auditChanges, auditPaidPayrollChanges } from './domain/audit';
import { applyDeletionMutation } from './domain/deletion';
import { applyEvaluationChanges } from './domain/evaluations';
import { applyPayrollChanges } from './domain/payroll';
import { applyPeopleChanges } from './domain/people';
import { parseMutationChanges } from './domain/schemas';
import { assertActor, assertSafePayroll, baghdadDate, editableMonth, fail, reasonFrom, requireAdmin, same, validateState, type MutationContext, type RecordValue } from './domain/shared';

// Preserve the public server boundary used by routes and domain/integration tests.
export { baghdadDate } from './domain/shared';
export { isScanTicketUsed, recordQrAttendance } from './domain/attendance';

/** Called only with database-canonical data and a freshly authenticated actor,
 * inside the API's revision-checked transaction. Client records express intent;
 * protected calculations, actors, audit and timestamps are reconstructed here. */
export function applyMutation(before: DemoData, actor: DemoSession, request: MutationRequest, now: Date): DemoData {
  if (actor.role === 'QR_DISPLAY') fail('حساب شاشة الحضور مخصص لعرض رمز QR فقط.');
  assertActor(before, actor);
  if (request.deletion) return applyDeletionMutation(before, actor, request, now);
  const after = structuredClone(before); delete after.serverEvaluation;
  const stamp = now.toISOString(); const today = baghdadDate(now); const reason = reasonFrom(request);
  const { upserts, used } = parseMutationChanges(before, actor, request);
  const context: MutationContext = { before, after, actor, request, stamp, today, reason, upserts };

  // Keep this order explicit: a feature may rely on canonical data produced by
  // an earlier stage (day/attendance cascades and cycle/exam closure in particular).
  applyPeopleChanges(context);
  applyAttendanceChanges(context);
  applyPayrollChanges(context);
  applyEvaluationChanges(context);

  validateState(after); assertEvaluationMutation(before, after, actor);
  // Protect financial arithmetic from unsafe integer overflow before commit.
  if ([...used].some(collection => ['departments', 'employees', 'attendance', 'deductions', 'bonuses'].includes(collection))) {
    const months = new Set([...after.workdays.map(item => item.date.slice(0, 7)), ...after.deductions.map(item => item.date.slice(0, 7)), ...after.bonuses.map(item => item.date.slice(0, 7)), today.slice(0, 7)]);
    for (const value of months) getMonthPayroll(after, value).forEach(assertSafePayroll);
  }
  auditChanges(before, after, actor, now, reason ? { reason } : {});
  if (!same(before.settings, after.settings)) audit(after, actor, now, 'تعديل إعدادات النظام', 'settings', 'center-settings', before.settings, after.settings);
  if (request.password) audit(after, actor, now, 'تغيير كلمة مرور الموظف', 'employee', request.password.employeeId, {}, { passwordChanged: true, sessionsInvalidated: true }, request.password.employeeId);
  auditPaidPayrollChanges(before, after, actor, now, reason);
  return after;
}

/** «الكل حاضر»: one ordinary mutation, so permissions, month protection, notes and audit are
 * exactly those of the quick single edit. Only people the manager confirmed AND who are still
 * unresolved right now are touched; anyone who scanned meanwhile keeps their real time. */
export function markUnresolvedPresent(before: DemoData, actor: DemoSession, workdayId: string, confirmed: readonly string[], revision: number, now: Date): { after: DemoData; count: number } {
  assertActor(before, actor);
  const day = before.workdays.find(item => item.id === workdayId);
  if (!day || day.state !== 'OPEN') fail('يوم الحضور مو مفتوح.');
  if (actor.role === 'EMPLOYEE') {
    if (!hasEmployeePermission(before.employees.find(row => row.id === actor.employeeId), 'ATTENDANCE', 'edit')) fail('ليس لديك صلاحية إدارة الحضور.');
  } else requireAdmin(actor);
  editableMonth(before, actor, day.date.slice(0, 7));
  const upsert = bulkPresentRecords(before, day, now.toISOString(), randomUUID, new Set(confirmed));
  if (!upsert.length) return { after: before, count: 0 };
  const after = applyMutation(before, actor, { revision, changes: [{ collection: 'attendance', upsert: upsert as unknown as RecordValue[] }], audit: bulkPresentAudit(day.id) }, now);
  return { after, count: upsert.length };
}
