'use client';

import { useRef, useState } from 'react';
import { DownloadCloud } from 'lucide-react';
import { useDemo, useToast } from '@/components/demo-provider';
import { useAsyncMutation } from '@/components/use-async-mutation';
import { Button, Dialog, Select } from '@/components/ui';
import { apiRequest } from '@/lib/api-client';
import { getCorrectionEmployees, getExamEvaluation } from '@/lib/evaluations';
import { linkCorrectors, papersByEmployee, suggestCorrectionExam, type CorrectionExam, type CorrectionPapers } from '@/lib/evaluations/correction-papers';
import { date } from '@/lib/format';
import type { EvaluationExam } from '@/lib/types';
import styles from './correction-fill.module.css';

const STORAGE_KEY = 'centerpro-correction-links-v1';
interface Remembered { people: Record<string, string>; exams: Record<string, string[]> }

/** Past choices, for this browser only. They are a convenience: losing them just means choosing again. */
function readRemembered(): Remembered {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Remembered> | null;
    return { people: { ...value?.people }, exams: { ...value?.exams } };
  } catch { return { people: {}, exams: {} }; }
}
function remember(value: Remembered) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch { /* Private mode or a full store. */ }
}

export function CorrectionFill({ exam, canCreate, canEdit }: { exam: EvaluationExam; canCreate: boolean; canEdit: boolean }) {
  const { data, updateData } = useDemo();
  const toast = useToast();
  const { mutate, pending } = useAsyncMutation(toast);
  const request = useRef(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exams, setExams] = useState<CorrectionExam[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [correctors, setCorrectors] = useState<CorrectionPapers['correctors']>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [guessed, setGuessed] = useState<string[]>([]);
  const employees = getCorrectionEmployees(data);

  async function load(ids: string[], suggest: boolean) {
    const turn = ++request.current;
    setChosen(ids); setCorrectors(null); setError(''); setLoading(true);
    const read = (wanted: string[]) => apiRequest<CorrectionPapers>(`/api/correction-stats${wanted.length ? `?exams=${encodeURIComponent(wanted.join(','))}` : ''}`);
    try {
      let wanted = ids;
      let result = await read(wanted);
      if (turn !== request.current) return;
      setExams(result.exams);
      if (suggest && !result.correctors) {
        wanted = suggestCorrectionExam(exam, result.exams)?.ids ?? [];
        setChosen(wanted);
        if (wanted.length) result = await read(wanted);
        if (turn !== request.current) return;
      }
      if (wanted.length && !result.correctors) throw new Error('تغيّرت الامتحانات في نظام التصحيح. اختر الامتحان من جديد.');
      const found = (result.correctors ?? []).filter(item => item.papers > 0);
      const matched = linkCorrectors(found, employees, readRemembered().people);
      setCorrectors(wanted.length ? found : null);
      setLinks(Object.fromEntries(Object.entries(matched).map(([key, link]) => [key, link.employeeId])));
      setGuessed(Object.keys(matched).filter(key => !matched[key].exact));
    } catch (failure) {
      if (turn === request.current) setError(failure instanceof Error ? failure.message : 'تعذر جلب الأعداد من نظام التصحيح.');
    } finally { if (turn === request.current) setLoading(false); }
  }
  function start() {
    setOpen(true); setExams([]);
    const saved = readRemembered().exams[exam.id];
    void load(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [], true);
  }
  function close() { if (pending) return; request.current += 1; setOpen(false); }
  function toggle(item: CorrectionExam, on: boolean) {
    void load(on ? [...chosen, ...item.ids] : chosen.filter(id => !item.ids.includes(id)), false);
  }

  const totals = papersByEmployee(correctors ?? [], links);
  const rowState = (employeeId: string) => {
    const current = getExamEvaluation(data, exam.id, employeeId);
    const papers = totals.get(employeeId)!;
    if (current?.papers === papers) return { save: false, text: 'مطابق' };
    if (!(current ? canEdit : canCreate)) return { save: false, text: 'لا صلاحية' };
    return { save: true, text: current?.papers ? `بدل ${current.papers}` : 'جديد' };
  };
  const toSave = [...totals].filter(([employeeId]) => rowState(employeeId).save);
  const unlinked = (correctors ?? []).filter(item => !links[item.key]).length;

  async function fill() {
    const next = new Map(toSave);
    const saved = await mutate(() => updateData((draft, session) => {
      if (!session) throw new Error('انتهت الجلسة. سجّل الدخول مجدداً.');
      const now = new Date().toISOString();
      for (const [employeeId, papers] of next) {
        const existing = getExamEvaluation(draft, exam.id, employeeId);
        const target = existing ?? { id: crypto.randomUUID(), examId: exam.id, employeeId, papers: null, correctionErrors: null, behaviorErrors: null, note: '', createdBy: session.name, createdAt: now, updatedBy: session.name, updatedAt: now };
        target.papers = papers; target.paperBatches = [papers]; target.updatedBy = session.name; target.updatedAt = now;
        if (!existing) draft.examEvaluations.push(target);
      }
    }, { action: 'تعبئة أوراق المصححين من نظام التصحيح', entity: 'evaluation-exam', entityId: exam.id, newValues: { papers: Object.fromEntries(next) } }), setError);
    if (!saved) return;
    const past = readRemembered();
    remember({ people: { ...past.people, ...Object.fromEntries(Object.entries(links).filter(([, employeeId]) => employeeId)) }, exams: { ...past.exams, [exam.id]: chosen } });
    setOpen(false);
    toast(`تمت تعبئة أوراق ${next.size} من المصححين.`);
  }

  const isChosen = (item: CorrectionExam) => item.ids.some(id => chosen.includes(id));
  // The likely exams first; the rest stay newest first.
  const ordered = [...exams].sort((a, b) => Number(b.date === exam.date) - Number(a.date === exam.date));
  return <>
    <Button variant="secondary" onClick={start}><DownloadCloud size={17}/>تعبئة الأوراق من التصحيح</Button>
    <Dialog open={open} onClose={close} title="تعبئة الأوراق من نظام التصحيح" description={`${exam.name} — ${date(exam.date)}`} wide>
      <div className="stack">
        {exams.length > 0 && <fieldset className={styles.exams} disabled={pending}><legend>الامتحان في نظام التصحيح</legend><div className={styles.examOptions}>
          {ordered.map(item => <label key={item.ids[0]} className={styles.examOption}><input type="checkbox" checked={isChosen(item)} onChange={event => toggle(item, event.target.checked)}/><span>{item.name}</span>{item.date && <small dir="ltr">{date(item.date)}</small>}</label>)}
        </div></fieldset>}
        {loading && <p className="muted" role="status">جارٍ جلب الأعداد من نظام التصحيح…</p>}
        {error && <p className="text-danger" role="alert">{error}</p>}
        {!loading && !error && !chosen.length && <p className="muted">اختر الامتحان من القائمة لعرض أعداد المصححين.</p>}
        {correctors && !correctors.length && <p className="muted">لا توجد أوراق مصححة لهذا الامتحان بعد.</p>}
        {correctors && correctors.length > 0 && <ul className={styles.rows} aria-label="أعداد المصححين">{correctors.map(item => {
          const employeeId = links[item.key] ?? '';
          return <li key={item.key} className={styles.row}>
            <div className={styles.person}><strong>{item.name}</strong><span><bdi dir="ltr">{item.papers}</bdi> ورقة</span></div>
            <Select aria-label={`الموظف المقابل لـ ${item.name}`} value={employeeId} disabled={pending} onChange={event => { const value = event.target.value; setLinks(previous => ({ ...previous, [item.key]: value })); setGuessed(previous => previous.filter(key => key !== item.key)); }}>
              <option value="">لا تُعبّأ</option>{employees.map(employee => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
            </Select>
            <span className={styles.state}>{!employeeId ? 'غير مربوط' : guessed.includes(item.key) ? `${rowState(employeeId).text} · تأكد من الاسم` : rowState(employeeId).text}</span>
          </li>;
        })}</ul>}
        {unlinked > 0 && <div className="notice notice-warning">{unlinked} من المصححين بلا موظف مقابل. اختر الموظف حتى تُعبّأ أوراقه.</div>}
        <div className="form-actions"><Button variant="secondary" disabled={pending} onClick={close}>إلغاء</Button>{error && !correctors ? <Button onClick={() => void load(chosen, true)}>إعادة المحاولة</Button> : <Button loading={pending} disabled={loading || !toSave.length} onClick={() => void fill()}>{correctors?.length && !toSave.length && !unlinked ? 'الأعداد مطابقة' : `تعبئة ${toSave.length || ''}`.trim()}</Button>}</div>
      </div>
    </Dialog>
  </>;
}
