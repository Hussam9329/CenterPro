import { describe, expect, it } from 'vitest';
import { buildEvaluationCycleSnapshot, getCycleLeaderboard, getSeasonLeaderboard } from '../../src/lib/evaluations';
import { createInitialData } from '../../src/lib/mock-data';
import { projectData } from '../../src/server/projection';
import type { DemoData, DemoSession, ExamEvaluation } from '../../src/lib/types';
import { createPopulatedTestData } from '../fixtures/populated-data';

const stamp = '2026-10-12T11:00:00.000Z';
const own = 'CP-0001'; const colleague = 'CP-0002'; const newcomer = 'CP-0003'; const auditor = 'CP-0004';
const owner: DemoSession = { kind: 'SYSTEM', role: 'SUPER_ADMIN', name: 'مدير النظام' };
const session = (data: DemoData, id: string): DemoSession => ({ kind: 'EMPLOYEE', role: 'EMPLOYEE', employeeId: id, name: data.employees.find(item => item.id === id)!.name });
const row = (examId: string, employeeId: string, papers: number): ExamEvaluation => ({ id: `${examId}-${employeeId}`, examId, employeeId, papers, correctionErrors: 0, behaviorErrors: 0, note: '', createdAt: stamp, createdBy: '', updatedAt: stamp, updatedBy: '' });

/** One archived drive (own 100, colleague 200) and one open drive with a closed and an
 * unpublished exam. `newcomer` joined after the first drive, so only the open one knows them. */
function state(archivedDrive = true): DemoData {
  const populated = createPopulatedTestData(); const data = createInitialData();
  data.departments = populated.departments; data.employees = populated.employees.slice(0, 4);
  data.evaluationSeasons = [{ id: 'season', name: 'الموسم', startDate: '2026-10-01', state: 'OPEN', openedAt: stamp, openedBy: '' }];
  const exam = (id: string, cycleId: string, open = false) => ({ id, cycleId, name: id, date: '2026-10-05', note: '', state: open ? 'OPEN' as const : 'CLOSED' as const, createdBy: '', createdAt: stamp });
  if (archivedDrive) {
    data.evaluationCycles.push({ id: 'old', seasonId: 'season', name: 'درايف 1', state: 'OPEN', openedAt: stamp, openedBy: '' });
    data.evaluationExams.push(exam('old-exam', 'old'));
    data.examEvaluations.push(row('old-exam', own, 100), row('old-exam', colleague, 200));
    const before = { ...data, employees: data.employees.filter(item => item.id !== newcomer) };
    Object.assign(data.evaluationCycles[0], { snapshot: buildEvaluationCycleSnapshot(before, 'old'), state: 'ARCHIVED', closedAt: stamp });
  }
  data.evaluationCycles.push({ id: 'open', seasonId: 'season', name: 'درايف 2', state: 'OPEN', openedAt: stamp, openedBy: '' });
  data.evaluationExams.push(exam('published', 'open'), exam('auditing', 'open', true));
  data.examEvaluations.push(row('published', own, 31), row('auditing', own, 47111), row('published', colleague, 58222), row('auditing', colleague, 58333), row('published', newcomer, 69444));
  data.audit = [colleague, own].flatMap(id => ['old-exam', 'published', 'auditing'].map(examId => ({ id: `audit-${examId}-${id}`, actor: 'مدقق', role: 'EMPLOYEE' as const, action: 'تعديل', entity: 'examEvaluations', entityId: `${examId}-${id}`, employeeId: id, oldValues: {}, newValues: { ...row(examId, id, 1) }, timestamp: stamp })));
  return data;
}
const openDriveSecrets = ['58222', '58333', '69444', '47111', newcomer];

describe('open drive privacy for correctors', () => {
  it('sends a corrector only their own open-drive results and nothing that identifies or ranks a colleague', () => {
    const data = state(); const projected = projectData(data, session(data, own)); const serialized = JSON.stringify(projected);
    for (const secret of [...openDriveSecrets, data.employees[2].name]) expect(serialized).not.toContain(secret);
    expect(projected.employees.map(item => item.id)).toEqual([own]);
    expect(projected.examEvaluations.filter(item => item.examId === 'published')).toMatchObject([{ employeeId: own, papers: 31 }]);
    expect(projected.examEvaluations.some(item => item.examId === 'auditing')).toBe(false);
    // Archived drives alone account for every remaining mention of a colleague.
    const { snapshot } = projected.evaluationCycles.find(item => item.id === 'old')!;
    expect(snapshot).toEqual(data.evaluationCycles[0].snapshot);
    const stripped = { ...projected, evaluationCycles: projected.evaluationCycles.filter(item => item.id !== 'old'), examEvaluations: projected.examEvaluations.filter(item => item.examId !== 'old-exam'), serverEvaluation: undefined };
    expect(JSON.stringify(stripped)).not.toContain(colleague); expect(JSON.stringify(stripped)).not.toContain(data.employees[1].name);
    expect(getCycleLeaderboard(projected, 'open', { publishedOnly: true })).toMatchObject([{ employeeId: own, papers: 31, score: 31 }]);
  });

  it('counts archived drives only in the season, so open standings cannot be worked out by subtraction', () => {
    const data = state(); const projected = projectData(data, session(data, own));
    expect(projected.serverEvaluation!.seasons.season).toMatchObject([{ employeeId: colleague, score: 200, cyclesEvaluated: 1 }, { employeeId: own, score: 100, cyclesEvaluated: 1 }]);
    const changed = structuredClone(data); changed.examEvaluations.filter(item => item.examId !== 'old-exam' && item.employeeId !== own).forEach(item => { item.papers = 1; });
    expect(projectData(changed, session(changed, own))).toEqual(projected);
  });

  it('counts season attendance only up to the last archived drive', () => {
    const data = state();
    for (const date of ['2026-10-11', '2026-10-12', '2026-10-14']) {
      data.workdays.push({ id: date, date, startTime: '14:00:00', state: 'CLOSED', departmentIds: ['dept-correction'], overrides: {} });
      data.attendance.push({ id: `a-${date}`, employeeId: own, workdayId: date, status: 'PRESENT', checkIn: `${date}T11:00:00.000Z`, latenessSeconds: 0, source: 'QR', reason: '', updatedAt: stamp });
    }
    expect(getSeasonLeaderboard(data, 'season', { archivedOnly: true }).find(item => item.employeeId === own)).toMatchObject({ attendanceDays: 2, averagePapersPerDay: 50 });
    expect(getSeasonLeaderboard(data, 'season').find(item => item.employeeId === own)).toMatchObject({ attendanceDays: 3 });
  });

  it('returns an empty season, not zeros, until the first drive is archived', () => {
    const data = state(false); const projected = projectData(data, session(data, own));
    expect(projected.serverEvaluation!.seasons.season).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain(colleague);
  });

  it('filters open-drive numbers out of the audit log for a corrector who may read it', () => {
    const data = state(); data.employees[0].permissions = { AUDIT_LOG: { view: true, create: false, edit: false, delete: false } };
    expect(projectData(data, session(data, own)).audit.map(item => item.id).sort()).toEqual([`audit-old-exam-${colleague}`, `audit-old-exam-${own}`, `audit-published-${own}`].sort());
  });

  it('leaves auditors and administrators exactly what they had', () => {
    const data = state(); const audited = projectData(data, session(data, auditor));
    expect(audited.examEvaluations).toHaveLength(data.examEvaluations.length);
    expect(audited.employees.map(item => item.id).sort()).toEqual([own, colleague, newcomer, auditor]);
    expect(audited.serverEvaluation!.seasons.season).toEqual(getSeasonLeaderboard(data, 'season'));
    expect(projectData(data, owner)).toEqual(data);
  });
});
