import { getLatenessSeconds, isExpected } from './attendance';
import type { AttendanceRecord, AttendanceStatus, AuditInput, DemoData, Employee, Workday } from './types';

export type QuickReviewAction = 'NO_CHANGE' | 'SAVE' | 'DETAILS' | 'CONFIRM_REMOVAL';

/** Avoid replacing a real check-in with a guessed time or skipping the removal confirmation. */
export function getQuickReviewAction(current: AttendanceStatus, target: AttendanceStatus): QuickReviewAction {
  if (current === target) return 'NO_CHANGE';
  if (target === 'EXCUSED' || target === 'UNEXCUSED') return 'DETAILS';
  if (current === 'PRESENT' && target === 'UNRESOLVED') return 'CONFIRM_REMOVAL';
  return 'SAVE';
}

/** Without a recorded time, quick manual presence uses the displayed workday start time,
 * not the user's current clock (which could be on an entirely different date).
 * The source and explanatory note make the assumption visible to administrators. */
export function getQuickPresentTime(record: AttendanceRecord, day: Workday): string {
  if (!record.checkIn) return day.startTime;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(record.checkIn));
}

export const QUICK_PRESENT_NOTE = 'تسجيل سريع بوقت بدء الدوام';

/** Expected people whose status nobody has decided yet: the only ones «الكل حاضر» may touch. */
export function unresolvedExpected(data: DemoData, day: Workday): Employee[] {
  const status = new Map(data.attendance.filter(record => record.workdayId === day.id).map(record => [record.employeeId, record.status]));
  return data.employees.filter(employee => isExpected(employee, day) && (status.get(employee.id) ?? 'UNRESOLVED') === 'UNRESOLVED');
}

/** The same record a quick single «حاضر» would save, for each unresolved person in `only`. */
export function bulkPresentRecords(data: DemoData, day: Workday, stamp: string, newId: () => string, only: ReadonlySet<string>): AttendanceRecord[] {
  const startTime = day.startTime.length === 5 ? `${day.startTime}:00` : day.startTime;
  const checkIn = new Date(`${day.date}T${startTime}+03:00`).toISOString();
  return unresolvedExpected(data, day).filter(employee => only.has(employee.id)).map(employee => ({
    id: data.attendance.find(record => record.workdayId === day.id && record.employeeId === employee.id)?.id ?? newId(),
    employeeId: employee.id, workdayId: day.id, status: 'PRESENT', checkIn, latenessSeconds: getLatenessSeconds(checkIn, day.date, day.startTime),
    source: 'MANUAL', reason: QUICK_PRESENT_NOTE, updatedAt: stamp,
  }));
}

export const bulkPresentAudit = (dayId: string): AuditInput => ({ action: 'تغيير سريع لحالة الحضور', entity: 'الحضور', entityId: dayId, newValues: { status: 'PRESENT', reason: QUICK_PRESENT_NOTE } });
