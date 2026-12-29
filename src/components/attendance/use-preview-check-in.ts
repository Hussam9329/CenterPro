import { useDemo } from '@/components/demo-provider';
import { getLatenessSeconds, getOpenWorkday, isExpected } from '@/lib/attendance';
import { previewCodeExpiry } from '@/lib/attendance-link';
import type { CheckInResult } from './check-in-client';

/** Browser-local preview only: the server's check-in rules replayed on this browser's sample data. */
export function usePreviewCheckIn() {
  const { data, session, updateData } = useDemo();
  return async function check(code?: string): Promise<CheckInResult> {
    const employee = data.employees.find(item => item.id === session?.employeeId);
    const day = getOpenWorkday(data.workdays);
    if (!session) return { kind: 'login' };
    if (session.role !== 'EMPLOYEE' || !employee?.active) return { kind: 'problem', reason: 'NOT_EMPLOYEE' };
    if (!day) return { kind: 'problem', reason: 'NO_OPEN_DAY' };
    const attendance = data.attendance.find(item => item.employeeId === employee.id && item.workdayId === day.id);
    if (attendance?.status === 'PRESENT' && attendance.checkIn) return { kind: 'duplicate', name: employee.name, checkIn: attendance.checkIn };
    if (code !== undefined && (previewCodeExpiry(code) ?? 0) < Date.now()) return { kind: 'problem', reason: 'EXPIRED' };
    if (data.months.some(item => item.month === day.date.slice(0, 7) && item.state !== 'OPEN')) return { kind: 'problem', reason: 'ARCHIVED_MONTH' };
    if (!isExpected(employee, day) || attendance?.status === 'EXEMPT') return { kind: 'problem', reason: 'EXEMPT' };
    const checkIn = `${day.date}T14:17:43+03:00`;
    await updateData(draft => {
      const existing = draft.attendance.find(item => item.employeeId === employee.id && item.workdayId === day.id);
      if (existing?.status === 'PRESENT') return;
      const next = { id: existing?.id || crypto.randomUUID(), employeeId: employee.id, workdayId: day.id, status: 'PRESENT' as const, checkIn, latenessSeconds: getLatenessSeconds(checkIn, day.date, day.startTime), source: 'QR' as const, reason: 'محاكاة حضور في معاينة الواجهة', updatedAt: new Date().toISOString() };
      if (existing) Object.assign(existing, next); else draft.attendance.push(next);
    }, { action: 'محاكاة تسجيل حضور QR', entity: 'الحضور', entityId: attendance?.id || day.id, employeeId: employee.id, newValues: { status: 'PRESENT', checkIn, preview: true } });
    return { kind: 'success', name: employee.name, checkIn };
  };
}
