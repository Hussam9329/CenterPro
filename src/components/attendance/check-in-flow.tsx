'use client';

import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Brand } from '@/components/brand';
import { useDemo } from '@/components/demo-provider';
import { SCAN_LOGIN_PATH } from '@/lib/attendance-link';
import { submitCheckIn } from './check-in-client';
import { CheckInDialog, type ShownCheckIn } from './check-in-dialog';
import { usePreviewCheckIn } from './use-preview-check-in';
import styles from './check-in.module.css';

/** A browser may prepare a page before it is really opened; a scan counts only once it is. */
function whenShown(run: () => void): () => void {
  if (!(document as Document & { prerendering?: boolean }).prerendering) {
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }
  document.addEventListener('prerenderingchange', run, { once: true });
  return () => document.removeEventListener('prerenderingchange', run);
}

/** The page behind the QR. Loading it records nothing: the POST below does, from this phone's
 * own session. `code` is null when returning from the login page with a remembered scan. */
export function CheckInFlow({ code }: { code: string | null }) {
  const { backend, ready, session, refresh } = useDemo();
  const router = useRouter();
  const preview = usePreviewCheckIn();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [result, setResult] = useState<ShownCheckIn | null>(null);
  const local = backend === 'local';
  const canStart = !local || ready;
  const latest = useRef({ preview, refresh });
  useEffect(() => { latest.current = { preview, refresh }; });

  useEffect(() => {
    if (!canStart) return;
    let cancelled = false;
    const cancelStart = whenShown(() => {
      void (async () => {
        const next = local
          ? await latest.current.preview(code ?? undefined)
          : await submitCheckIn(code, { cancelled: () => cancelled, onRetry: () => { if (!cancelled) setRetrying(true); } });
        if (cancelled) return;
        setRetrying(false);
        if (next.kind === 'login') { router.replace(SCAN_LOGIN_PATH); return; }
        setResult(next);
        if (next.kind === 'success') void latest.current.refresh().catch(() => {});
      })();
    });
    return () => { cancelled = true; cancelStart(); };
  }, [attempt, canStart, code, local, router]);

  const offline = result?.kind === 'problem' && result.reason === 'NETWORK';
  function done() {
    if (offline) { setResult(null); setAttempt(value => value + 1); return; }
    router.replace(!session ? '/login' : session.role === 'EMPLOYEE' ? '/employee' : session.role === 'QR_DISPLAY' ? '/attendance-display' : '/dashboard');
  }
  return <main className={styles.page} id="main-content">
    <Brand/>
    {!result && <div className={styles.progress} role="status"><LoaderCircle className="spin" size={40} aria-hidden="true"/><span>جاري تسجيل حضورك</span>{retrying && <small>النت ضعيف، نعيد المحاولة تلقائياً</small>}</div>}
    <CheckInDialog result={result} onDone={done} doneLabel={offline ? 'جرّب مرة ثانية' : undefined}/>
  </main>;
}
