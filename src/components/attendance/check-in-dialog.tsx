'use client';

import * as D from '@radix-ui/react-dialog';
import { Clock3 } from 'lucide-react';
import { Button } from '@/components/ui';
import { time } from '@/lib/format';
import { CHECK_IN_MESSAGES, type CheckInResult } from './check-in-client';
import styles from './check-in.module.css';

export type ShownCheckIn = Exclude<CheckInResult, { kind: 'login' }>;

function SuccessMark() {
  return <svg className={styles.mark} viewBox="0 0 120 120" aria-hidden="true"><circle className={styles.markDisc} cx="60" cy="60" r="54"/><path className={styles.markTick} pathLength={1} d="M36 62.5 53 79l32-36"/></svg>;
}
function ProblemMark() {
  return <svg className={styles.mark} viewBox="0 0 120 120" aria-hidden="true"><circle className={styles.problemDisc} cx="60" cy="60" r="54"/><path className={styles.problemLine} d="M60 34v34M60 84v.5"/></svg>;
}

/** The one answer to every scan, from the phone camera or the in-app scanner. */
export function CheckInDialog({ result, onDone, doneLabel = 'تمام' }: { result: ShownCheckIn | null; onDone: () => void; doneLabel?: string }) {
  return <D.Root open={Boolean(result)} onOpenChange={open => { if (!open) onDone(); }}><D.Portal>
    <D.Overlay className="dialog-overlay"/>
    <D.Content className={`dialog-content ${styles.dialog}`} dir="rtl" onPointerDownOutside={event => event.preventDefault()}>
      {result && (result.kind === 'problem' ? <>
        <ProblemMark/>
        <D.Title className={styles.title}>{CHECK_IN_MESSAGES[result.reason].title}</D.Title>
        <D.Description className={styles.message}>{result.message ?? CHECK_IN_MESSAGES[result.reason].message}</D.Description>
      </> : <>
        <SuccessMark/>
        <D.Title className={styles.title}>{result.kind === 'success' ? 'تم تسجيل حضورك' : 'حضورك مسجل من قبل'}</D.Title>
        <D.Description className={styles.name}>{result.name}</D.Description>
        <p className={styles.time}><Clock3 size={18} aria-hidden="true"/><span>وقت الحضور</span><strong dir="ltr">{time(result.checkIn)}</strong></p>
      </>)}
      <Button className={styles.done} onClick={onDone}>{doneLabel}</Button>
    </D.Content>
  </D.Portal></D.Root>;
}
