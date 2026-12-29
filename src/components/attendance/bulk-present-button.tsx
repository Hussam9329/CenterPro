'use client';

import { useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { useDemo, useToast } from '@/components/demo-provider';
import { useAsyncMutation } from '@/components/use-async-mutation';
import { Button, Dialog } from '@/components/ui';
import { apiRequest } from '@/lib/api-client';
import { bulkPresentAudit, bulkPresentRecords, unresolvedExpected } from '@/lib/attendance-quick-review';
import { time } from '@/lib/format';
import type { Employee, Workday } from '@/lib/types';
import styles from './attendance.module.css';

/** «الكل حاضر»: the quick single «حاضر» for everyone still unresolved, after showing exactly who. */
export function BulkPresentButton({ day, disabled }: { day: Workday; disabled: boolean }) {
  const { data, backend, updateData, refresh } = useDemo();
  const toast = useToast();
  const { mutate, pending } = useAsyncMutation(toast);
  const [error, setError] = useState('');
  // Frozen when the dialog opens: what the manager reads is exactly what gets confirmed.
  const [confirming, setConfirming] = useState<Employee[] | null>(null);
  const waiting = unresolvedExpected(data, day);

  async function confirm(people: Employee[]) {
    let count = 0;
    const ids = people.map(employee => employee.id);
    const saved = await mutate(async () => {
      if (backend === 'neon') {
        count = (await apiRequest<{ count: number }>('/api/attendance/bulk-present', { workdayId: day.id, employeeIds: ids })).count;
        await refresh().catch(() => { /* Saved already; the page shows its own connection notice. */ });
        return;
      }
      await updateData(draft => {
        for (const record of bulkPresentRecords(draft, day, new Date().toISOString(), () => crypto.randomUUID(), new Set(ids))) {
          count += 1;
          const index = draft.attendance.findIndex(item => item.id === record.id);
          if (index < 0) draft.attendance.push(record); else draft.attendance[index] = record;
        }
      }, bulkPresentAudit(day.id));
    }, setError);
    if (!saved) return;
    setConfirming(null);
    toast(count ? `تم تسجيل حضور ${count} موظف بوقت بدء الدوام.` : 'الكل محسوم من قبل، ما تغيّر شي.');
  }

  return <>
    <Button variant="secondary" disabled={disabled || pending || !waiting.length} onClick={() => { setError(''); setConfirming(waiting); }}><CheckCheck size={18} />الكل حاضر</Button>
    <Dialog open={Boolean(confirming)} onClose={() => { if (!pending) setConfirming(null); }} title="تسجيل الكل حاضر؟" description={confirming ? `${confirming.length} موظف غير محسوم ينسجلون حاضرين بوقت بدء الدوام. الباقي ما يتغير عليهم شي.` : undefined}>
      {confirming && <div className="stack">
        <p className={styles.bulkTime}>وقت الحضور <b dir="ltr">{time(day.startTime)}</b></p>
        <ul className={styles.bulkNames} aria-label="الموظفون غير المحسومين" tabIndex={0}>{confirming.map(employee => <li key={employee.id}>{employee.name}</li>)}</ul>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="form-actions"><Button loading={pending} onClick={() => { void confirm(confirming); }}>سجّل {confirming.length} حاضر</Button><Button variant="secondary" disabled={pending} onClick={() => setConfirming(null)}>إلغاء</Button></div>
      </div>}
    </Dialog>
  </>;
}
