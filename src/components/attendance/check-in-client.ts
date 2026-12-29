import { apiRequest, ApiRequestError } from '@/lib/api-client';
import { QR_GRACE_MS, SCAN_TICKET_MS } from '@/lib/attendance-link';
import type { CheckInProblem, CheckInRecorded } from '@/lib/server-contract';

export type CheckInFailure = Exclude<CheckInProblem, 'LOGIN_REQUIRED'> | 'NETWORK' | 'OTHER';
export type CheckInResult =
  | { kind: 'success' | 'duplicate'; name: string; checkIn: string }
  | { kind: 'login' }
  | { kind: 'problem'; reason: CheckInFailure; message?: string };

export const CHECK_IN_MESSAGES: Record<CheckInFailure, { title: string; message: string }> = {
  EXPIRED: { title: 'الرمز تغيّر', message: 'وجّه الكاميرا على الشاشة مرة ثانية.' },
  NO_OPEN_DAY: { title: 'ماكو يوم حضور مفتوح', message: 'راجع الإدارة حتى تفتح يوم الحضور.' },
  ARCHIVED_MONTH: { title: 'هذا الشهر مؤرشف', message: 'ما يقبل تسجيل حضور. راجع الإدارة.' },
  EXEMPT: { title: 'أنت مستثنى من دوام اليوم', message: 'ما تحتاج تسجل حضور.' },
  NOT_EMPLOYEE: { title: 'هذا حساب إدارة', message: 'تسجيل الحضور من حساب الموظف فقط.' },
  NETWORK: { title: 'النت ضعيف', message: 'ما وصل الطلب للسيرفر. تأكد من النت وجرّب مرة ثانية.' },
  OTHER: { title: 'ما تسجل حضورك', message: 'جرّب مرة ثانية، وإذا بقت المشكلة راجع الإدارة.' },
};

const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_EVERY_MS = 2_000;
/** The longest a code on screen can still be accepted; the server has the final word. */
const CODE_RETRY_MS = 60_000 + QR_GRACE_MS;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Sends the scan (or, with no code, the scan remembered before signing in). A dropped
 * connection is retried quietly for as long as the scan can still be accepted. */
export async function submitCheckIn(code: string | null, options: { cancelled: () => boolean; onRetry: () => void }): Promise<CheckInResult> {
  const deadline = Date.now() + (code ? CODE_RETRY_MS : SCAN_TICKET_MS);
  while (true) {
    try {
      const saved = await apiRequest<CheckInRecorded>('/api/attendance/check-in', code ? { code } : { resume: true }, REQUEST_TIMEOUT_MS);
      return { kind: saved.duplicate ? 'duplicate' : 'success', name: saved.name, checkIn: saved.checkIn };
    } catch (cause) {
      const failure = cause instanceof ApiRequestError ? cause : new ApiRequestError('', 0);
      if (failure.code === 'LOGIN_REQUIRED') return { kind: 'login' };
      if (failure.code && failure.code in CHECK_IN_MESSAGES) return { kind: 'problem', reason: failure.code as CheckInFailure };
      if (failure.status > 0 && failure.status < 500) return { kind: 'problem', reason: 'OTHER', message: failure.message };
      if (options.cancelled() || Date.now() + RETRY_EVERY_MS >= deadline) return { kind: 'problem', reason: 'NETWORK' };
      options.onRetry();
      await wait(RETRY_EVERY_MS);
      if (options.cancelled()) return { kind: 'problem', reason: 'NETWORK' };
    }
  }
}
