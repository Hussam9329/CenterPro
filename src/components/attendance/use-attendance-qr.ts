import { useEffect, useState } from 'react';
import { apiRequest, ApiRequestError } from '@/lib/api-client';
import { checkInLink, previewCheckInCode, QR_GRACE_MS } from '@/lib/attendance-link';
import { repeatUntilIdle } from '@/lib/user-activity';
import type { useDemo } from '@/components/demo-provider';
import type { Workday } from '@/lib/types';

/** The display stays on a screen, so it keeps rotating while hidden until this long untouched. */
const QR_IDLE_MS = 90 * 60_000;
/** The next code is fetched this long before the current one ends, and again every retry. */
const REFRESH_LEAD_MS = 4_000;
const RETRY_MS = 2_000;
/** During a network drop the last code may stay up for part of the server's grace. Whoever
 * scans it at the last moment still has the rest of the grace to finish. */
const OUTAGE_DISPLAY_MS = QR_GRACE_MS / 2;

type QrOptions = {
  interval: number;
  day?: Workday;
  backend: ReturnType<typeof useDemo>['backend'];
  ready: boolean;
  session: ReturnType<typeof useDemo>['session'];
};
interface IssuedQr { code: string; expiresAt: number; serverTime: number; workdayId: string }

/** Rotates server codes using server time; preview QR stays browser-local. */
export function useAttendanceQr({ interval, day, backend, ready, session }: QrOptions) {
  const [clock, setClock] = useState({ now: 0, issuedAt: 0 });
  const [qr, setQr] = useState<(IssuedQr & { offset: number }) | null>(null);
  const [qrError, setQrError] = useState('');
  const [paused, setPaused] = useState(false);
  const dayKey = day ? JSON.stringify(day) : null;
  const sessionRole = session?.role;
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(previous => ({ now, issuedAt: !previous.issuedAt || now - previous.issuedAt >= interval * 1000 ? now : previous.issuedAt }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [interval]);
  useEffect(() => {
    if (backend !== 'neon' || !ready || !sessionRole || sessionRole === 'EMPLOYEE' || !dayKey) return;
    let cancelled = false;
    async function rotate(): Promise<number> {
      try {
        const fresh = await apiRequest<IssuedQr>('/api/qr', undefined, 8_000);
        if (!cancelled) {
          setQr({ ...fresh, offset: fresh.serverTime - Date.now() });
          setQrError('');
        }
        return Math.max(1000, fresh.expiresAt - fresh.serverTime - REFRESH_LEAD_MS);
      } catch (cause) {
        // A refusal (day closed, access revoked) removes the code at once. A dropped
        // connection keeps it: `visible` below hides it when its time is really over.
        const refused = cause instanceof ApiRequestError && cause.status >= 400 && cause.status < 500;
        if (!cancelled) {
          if (refused) setQr(null);
          setQrError(cause instanceof Error ? cause.message : 'تعذر تحديث رمز الحضور.');
        }
        return refused ? 5000 : RETRY_MS;
      }
    }
    // The display keeps rotating while hidden, but stops once nobody touched it for 90 minutes.
    const stop = repeatUntilIdle(QR_IDLE_MS, rotate, isPaused => {
      if (isPaused) setQr(null);
      setPaused(isPaused);
    });
    return () => { cancelled = true; stop(); setPaused(false); };
  }, [backend, ready, sessionRole, dayKey, interval]);

  if (backend !== 'neon') {
    const visible = Boolean(clock.issuedAt);
    return {
      qrError, paused, visible, remaining: Math.max(0, interval - Math.floor((clock.now - clock.issuedAt) / 1000)),
      link: visible ? checkInLink(window.location.origin, previewCheckInCode(clock.issuedAt + interval * 1000)) : '',
    };
  }
  const serverNow = qr ? Math.max(qr.serverTime, clock.now + qr.offset) : 0;
  const visible = Boolean(qr && qr.workdayId === day?.id && serverNow < qr.expiresAt + OUTAGE_DISPLAY_MS);
  return {
    qrError: visible ? '' : qrError, paused, visible,
    remaining: qr ? Math.max(0, Math.ceil((qr.expiresAt - serverNow) / 1000)) : 0,
    link: qr && visible ? checkInLink(window.location.origin, qr.code) : '',
  };
}
