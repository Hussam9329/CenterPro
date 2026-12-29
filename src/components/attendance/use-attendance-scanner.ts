import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDemo } from '@/components/demo-provider';
import { getOpenWorkday } from '@/lib/attendance';
import { parseCheckInCode, SCAN_LOGIN_PATH } from '@/lib/attendance-link';
import { CHECK_IN_MESSAGES, submitCheckIn, type CheckInFailure, type CheckInResult } from './check-in-client';
import type { ShownCheckIn } from './check-in-dialog';
import { openQrCamera, type QrCamera } from './qr-camera';
import { usePreviewCheckIn } from './use-preview-check-in';

export type Scenario = 'SUCCESS' | CheckInFailure;

function cameraProblem(cause: unknown): string {
  const name = cause instanceof Error ? cause.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'الكاميرا مو مسموحة. فعّل إذن الكاميرا من إعدادات المتصفح وجرّب مرة ثانية.';
  if (name === 'NotFoundError') return 'ما لقينا كاميرا بهذا الجهاز.';
  return 'ما اشتغلت الكاميرا. سد أي تطبيق يستخدمها وجرّب مرة ثانية.';
}

/** The in-app way to scan. The camera keeps reading after an unusable code, so the person
 * only ever has to keep pointing at the screen. */
export function useAttendanceScanner() {
  const { data, session, backend, refresh } = useDemo();
  const router = useRouter();
  const preview = usePreviewCheckIn();
  const video = useRef<HTMLVideoElement>(null);
  const camera = useRef<QrCamera | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const rejected = useRef(new Set<string>());
  const [cameraActive, setCameraActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [hint, setHint] = useState('');
  const [sending, setSending] = useState(false);
  const [scenario, setScenario] = useState<Scenario>('SUCCESS');
  const [result, setResult] = useState<ShownCheckIn | null>(null);
  const day = getOpenWorkday(data.workdays);
  const attendance = data.attendance.find(item => item.employeeId === session?.employeeId && item.workdayId === day?.id);

  const stopCamera = useCallback(() => {
    generation.current += 1;
    camera.current?.stop(); camera.current = null;
    setCameraActive(false); setStarting(false);
  }, []);

  async function finish(outcome: CheckInResult) {
    if (outcome.kind === 'login') {
      stopCamera();
      // Drop the expired session first, so the login page does not take it as signed in.
      await refresh().catch(() => {});
      router.replace(SCAN_LOGIN_PATH);
      return;
    }
    if (outcome.kind === 'problem' && outcome.reason === 'EXPIRED') {
      setHint(`${CHECK_IN_MESSAGES.EXPIRED.title}، ${CHECK_IN_MESSAGES.EXPIRED.message}`);
      return;
    }
    stopCamera(); setResult(outcome);
    if (outcome.kind === 'success') void refresh().catch(() => {});
  }

  async function read(text: string) {
    if (busy.current || rejected.current.has(text)) return;
    const code = parseCheckInCode(text, window.location.origin);
    if (!code) { rejected.current.add(text); setHint('هذا مو رمز الحضور. وجّه الكاميرا على شاشة المركز.'); return; }
    busy.current = true; setSending(true); setHint('');
    const current = generation.current;
    try {
      const outcome = backend === 'neon'
        ? await submitCheckIn(code, { cancelled: () => current !== generation.current, onRetry: () => setHint('النت ضعيف، نعيد المحاولة تلقائياً') })
        : await preview(code);
      if (current !== generation.current) return;
      setHint('');
      if (outcome.kind === 'problem') rejected.current.add(text);
      await finish(outcome);
    } finally { busy.current = false; setSending(false); }
  }
  const latestRead = useRef(read);
  useEffect(() => { latestRead.current = read; });

  const activateCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setCameraError('الكاميرا مو متاحة بهذا المتصفح. افتح كاميرا تلفونك العادية ووجهها على الرمز.'); return; }
    if (!video.current) return;
    camera.current?.stop(); camera.current = null;
    const current = ++generation.current;
    rejected.current.clear();
    setStarting(true); setCameraError(''); setHint(''); setResult(null);
    try {
      const opened = await openQrCamera(video.current, text => { if (current === generation.current) void latestRead.current(text); });
      if (current !== generation.current) { opened.stop(); return; }
      camera.current = opened; setCameraActive(true);
    } catch (cause) {
      if (current === generation.current) setCameraError(cameraProblem(cause));
    } finally { if (current === generation.current) setStarting(false); }
  }, []);

  // With permission already granted there is nothing to ask: open straight away.
  useEffect(() => {
    let left = false;
    navigator.permissions?.query({ name: 'camera' as PermissionName })
      .then(permission => { if (!left && permission.state === 'granted') void activateCamera(); })
      .catch(() => { /* Browsers that cannot say keep the button. */ });
    return () => { left = true; generation.current += 1; camera.current?.stop(); camera.current = null; };
  }, [activateCamera]);

  async function simulate() {
    if (scenario === 'SUCCESS') await finish(await preview());
    else { stopCamera(); setResult({ kind: 'problem', reason: scenario }); }
  }
  function closeResult() {
    const again = result?.kind === 'problem' && (result.reason === 'NETWORK' || result.reason === 'OTHER' || result.reason === 'EXPIRED');
    setResult(null);
    if (!again) router.push('/employee');
    else if (backend === 'neon') void activateCamera();
  }

  return { video, cameraActive, starting, cameraError, hint, sending, scenario, setScenario, result, attendance, backend, stopCamera, activateCamera, simulate, closeResult };
}
