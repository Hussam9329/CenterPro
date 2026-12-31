import { test, expect, type Page } from '@playwright/test';
import { createInitialData, createTestData } from '../../src/lib/mock-data';
import type { CorrectionPapers } from '../../src/lib/evaluations/correction-papers';
import type { MutationRequest, RemoteSnapshot } from '../../src/lib/server-contract';
import type { DemoData, DemoSession } from '../../src/lib/types';
import { applyMutation } from '../../src/server/domain';
import { projectData } from '../../src/server/projection';

const owner: DemoSession = { kind: 'SYSTEM', role: 'SUPER_ADMIN', name: 'مدير النظام' };
const now = new Date('2026-12-31T11:00:00.000Z');
const stamp = now.toISOString();
const exams = [{ ids: ['w1', 'w2'], name: 'الامتحان السابع (ش)', date: '2026-12-30' }, { ids: ['s1'], name: 'فاينل (ص)', date: '2026-12-26' }];

/** Synthetic HTTP around the real mutation rules and projection. */
async function transport(page: Page, examName = 'الامتحان السابع (ش)') {
  const seeded = createTestData();
  const department = { ...seeded.departments[0], name: 'التصحيح' };
  const people = ['مريم عصام جاسم', 'هبة محمد', 'علي محمد حسن', 'علي محمد كريم'].map((name, index) => ({ ...seeded.employees[index], id: `P${index + 1}`, code: `CP-000${index + 1}`, username: `P${index + 1}`, name, departmentId: department.id, role: 'EMPLOYEE' as const, active: true }));
  let data: DemoData = { ...createInitialData(), departments: [department], employees: people };
  data.evaluationSeasons = [{ id: 'season', name: 'الموسم', startDate: '2026-12-01', state: 'OPEN', openedAt: stamp, openedBy: owner.name }];
  data.evaluationCycles = [{ id: 'cycle', seasonId: 'season', name: 'Drive', state: 'OPEN', openedAt: stamp, openedBy: owner.name }];
  data.evaluationExams = [{ id: 'exam', cycleId: 'cycle', name: examName, date: '2026-12-29', state: 'OPEN', note: '', createdBy: owner.name, createdAt: stamp }];
  data.examEvaluations = [{ id: 'old', examId: 'exam', employeeId: 'P2', papers: 40, paperBatches: [30, 10], correctionErrors: 3, behaviorErrors: 1, note: '', createdBy: owner.name, createdAt: stamp, updatedBy: owner.name, updatedAt: stamp }];
  let revision = 5; let fail = false; const reads: string[] = []; const commands: MutationRequest[] = [];
  const snapshot = (): RemoteSnapshot => ({ data: projectData(data, owner), session: owner, revision, ready: true, remembered: false, systemConfigured: true, systemUsername: 'owner', qrDisplayConfigured: false, qrDisplayUsername: '', qrDisplayActive: false, today: '2026-12-31', month: '2026-12', serverTime: stamp, backend: 'neon', pendingImport: false });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/state') return route.fulfill({ json: snapshot() });
    if (url.pathname === '/api/todos') return route.fulfill({ json: [] });
    if (url.pathname === '/api/correction-stats') {
      const wanted = url.searchParams.get('exams') ?? ''; reads.push(wanted);
      if (fail) return route.fulfill({ status: 502, json: { error: 'تعذر جلب الأعداد من نظام التصحيح.' } });
      const result: CorrectionPapers = { exams, correctors: wanted ? [{ key: 'id:4', name: 'مريم عصام', papers: 566 }, { key: 'id:3', name: 'هبة محمد', papers: 446 }, { key: 'id:9', name: 'علي محمد', papers: 12 }, { key: 'id:8', name: 'بلا أوراق', papers: 0 }] : null };
      return route.fulfill({ json: result });
    }
    const command = route.request().postDataJSON() as MutationRequest;
    commands.push(command); data = applyMutation(data, owner, command, now); revision += 1;
    return route.fulfill({ json: snapshot() });
  });
  await page.goto('/evaluations/exam');
  return { reads, commands, evaluation: (id: string) => data.examEvaluations.find(item => item.employeeId === id), failNext: (value: boolean) => { fail = value; } };
}
const openFill = (page: Page) => page.getByRole('button', { name: 'تعبئة الأوراق من التصحيح' }).click();

test('fills matched correctors, keeps their errors and asks about an unclear name', async ({ page }) => {
  const server = await transport(page);
  await openFill(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: /الامتحان السابع/ })).toBeChecked();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'مريم عصام' }).first()).toContainText('تأكد من الاسم');
  await expect(dialog.getByRole('listitem').filter({ hasText: '446' })).toContainText('بدل 40');
  await expect(dialog.getByText('بلا أوراق')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'تعبئة 2' })).toBeEnabled();
  await dialog.getByLabel('الموظف المقابل لـ علي محمد').selectOption('P4');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await dialog.getByRole('button', { name: 'تعبئة 3' }).click();
  await expect(dialog).toBeHidden();
  expect(server.commands).toHaveLength(1);
  expect(server.evaluation('P1')).toMatchObject({ papers: 566, paperBatches: [566], correctionErrors: null });
  expect(server.evaluation('P2')).toMatchObject({ id: 'old', papers: 446, paperBatches: [446], correctionErrors: 3, behaviorErrors: 1 });
  expect(server.evaluation('P4')?.papers).toBe(12);
  expect(server.evaluation('P3')).toBeUndefined();
  await expect(page.getByRole('article', { name: 'تدقيق هبة محمد' }).locator('[data-paper-total]')).toContainText('446');
  // The next press remembers the exam and the chosen name, in one request.
  await openFill(page);
  await expect(dialog.getByLabel('الموظف المقابل لـ علي محمد')).toHaveValue('P4');
  await expect(dialog.getByRole('button', { name: 'الأعداد مطابقة' })).toBeDisabled();
  expect(server.reads).toEqual(['', 'w1,w2', 'w1,w2']);
});

test('lets the user choose when no exam matches, and a failed read changes nothing', async ({ page }) => {
  const server = await transport(page, 'اسم مختلف');
  await openFill(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('اختر الامتحان من القائمة')).toBeVisible();
  server.failNext(true);
  await dialog.getByRole('checkbox', { name: /فاينل/ }).check();
  await expect(dialog.getByRole('alert')).toContainText('تعذر جلب الأعداد');
  server.failNext(false);
  await dialog.getByRole('button', { name: 'إعادة المحاولة' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(3);
  await dialog.getByRole('button', { name: 'إلغاء' }).click();
  expect(server.commands).toHaveLength(0);
});
