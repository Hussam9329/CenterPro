import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialData } from '@/lib/mock-data';
import type { DemoData, DemoSession } from '@/lib/types';
import type { Db, DbExecutor } from '@/server/db/connection';
import { bumpRevision, loadData, saveData } from '@/server/db/repository';
import * as schema from '@/server/db/schema';
import { applyMutation } from '@/server/domain';
import { GET } from '@/app/api/cron/teacherpro-exams/route';

const holder = vi.hoisted(() => ({ db: null as unknown as Db, opened: 0 }));
vi.mock('@/server/db/connection', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/db/connection')>(),
  withDatabase: <T>(operation: (db: Db) => Promise<T>) => { holder.opened += 1; return operation(holder.db); },
}));

const SECRET = 'synthetic-cron-secret';
const TOKEN = 'synthetic-exams-token-of-more-than-32-characters';
const NOW = '2027-01-02T13:10:00.000Z';
const owner: DemoSession = { kind: 'SYSTEM', role: 'SUPER_ADMIN', name: 'المدير' };
const upstream = vi.fn<typeof fetch>();
const exam = (values: Record<string, unknown> = {}) => ({ id: 'cmtest1', name: 'الفصل الثالث - الامتحان الثامن (ش)', date: '2027-01-02', openedAt: '2027-01-02T13:00:00.000Z', createdAt: '2027-01-02T11:30:00.000Z', ...values });
let exams: unknown[];
let client: PGlite;
const db = () => holder.db as unknown as DbExecutor;

async function change(edit: (data: DemoData) => void) {
  const before = await loadData(db()); const after = structuredClone(before); edit(after);
  await saveData(db(), before, after); await bumpRevision(db());
}
const openCycle = (id = 'c1') => change(data => { data.evaluationCycles.push({ id, seasonId: 's1', name: 'Drive 1', state: 'OPEN', openedAt: NOW, openedBy: 'المدير' }); });
const run = (secret: string | null = SECRET) => GET(new Request('https://center.example/api/cron/teacherpro-exams', { headers: secret === null ? {} : { Authorization: `Bearer ${secret}` } }));
const changed = async () => { const response = await run(); expect(response.status).toBe(200); return (await response.json()).changed as number; };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  vi.stubEnv('CRON_SECRET', SECRET); vi.stubEnv('TEACHERPRO_EXAMS_TOKEN', TOKEN);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  client = new PGlite();
  for (const migration of ['0001_centerpro.sql', '0002_qr_display_account.sql', '0003_game_plays.sql', '0004_todos.sql']) await client.exec(await readFile(new URL(`../../drizzle/${migration}`, import.meta.url), 'utf8'));
  holder.db = drizzle(client, { schema }) as unknown as Db;
  await change(data => { Object.assign(data, createInitialData()); data.evaluationSeasons = [{ id: 's1', name: 'موسم', startDate: '2026-12-01', state: 'OPEN', openedAt: NOW, openedBy: 'المدير' }]; });
  holder.opened = 0; exams = [exam()];
  upstream.mockReset(); upstream.mockImplementation(async () => Response.json({ ok: true, exams }));
  vi.stubGlobal('fetch', upstream);
}, 60_000);
afterEach(async () => { await client?.close(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('exams added from TeacherPro', () => {
  it('runs only with the scheduled job secret', async () => {
    expect((await run(null)).status).toBe(401);
    expect((await run('wrong')).status).toBe(401);
    vi.stubEnv('CRON_SECRET', '');
    expect((await run('')).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('adds an opened exam once, with its name, date and audit entry', async () => {
    await openCycle();
    expect(await changed()).toBe(1);
    expect(await changed()).toBe(0);
    const data = await loadData(db());
    expect(data.evaluationExams).toEqual([{ id: 'teacherpro-cmtest1', cycleId: 'c1', name: exam().name, date: '2027-01-02', note: '', state: 'OPEN', createdBy: 'TeacherPro', createdAt: NOW }]);
    expect(data.audit.map(entry => [entry.actor, entry.action, entry.entityId])).toEqual([['TeacherPro', 'إضافة امتحان', 'teacherpro-cmtest1']]);
    const [url, init] = upstream.mock.calls[0];
    expect(String(url)).toBe('https://teacherpro-eight.vercel.app/api/integrations/centerpro/exams');
    expect(init?.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
  }, 60_000);

  it('waits for an open Drive, then adds what is waiting', async () => {
    expect(await changed()).toBe(0);
    await openCycle();
    expect(await changed()).toBe(1);
  }, 60_000);

  it('leaves out older exams and exams already added by hand', async () => {
    await openCycle();
    await change(data => { data.evaluationExams.push({ id: 'hand', cycleId: 'c1', name: 'الفصل الثالث – الإمتحان الثامن ( ش )', date: '2027-01-01', note: '', state: 'OPEN', createdBy: 'المدير', createdAt: NOW }); });
    exams = [exam(), exam({ id: 'old', name: 'السابع', createdAt: '2026-12-30T12:29:51.247Z' }), exam({ id: 'unknown', name: 'قديم', createdAt: null })];
    expect(await changed()).toBe(0);
  }, 60_000);

  it('never brings back a deleted exam', async () => {
    await openCycle(); await changed();
    const before = await loadData(db());
    const after = applyMutation(before, owner, { revision: 0, changes: [], deletion: { collection: 'evaluationExams', id: 'teacherpro-cmtest1', reason: 'تجربة الحذف', confirmation: 'حذف' } as never }, new Date());
    await saveData(db(), before, after);
    expect((await loadData(db())).evaluationExams).toEqual([]);
    expect(await changed()).toBe(0);
  }, 60_000);

  it('follows a new name or date until someone edits or closes the exam here', async () => {
    await openCycle(); await changed();
    exams = [exam({ name: 'الثامن المعدل', date: '2027-01-03' })];
    expect(await changed()).toBe(1);
    const before = await loadData(db());
    expect(before.evaluationExams[0]).toMatchObject({ name: 'الثامن المعدل', date: '2027-01-03', state: 'OPEN' });
    await saveData(db(), before, applyMutation(before, owner, { revision: 0, changes: [{ collection: 'evaluationExams', upsert: [{ ...before.evaluationExams[0], name: 'اسم المدير' }] }] }, new Date()));
    exams = [exam({ name: 'اسم ثالث' })];
    expect(await changed()).toBe(0);
    expect((await loadData(db())).evaluationExams[0].name).toBe('اسم المدير');
  }, 60_000);

  it('is scheduled for Thursday and Sunday at 3 PM in Baghdad only', async () => {
    const { crons } = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
    expect(crons).toEqual([{ path: '/api/cron/teacherpro-exams', schedule: '0 12 * * 0,4' }]);
  });

  it('adds every exam opened since the last run, and tries again after a short outage', async () => {
    await openCycle();
    vi.setSystemTime(new Date('2027-01-07T12:00:20.000Z'));
    exams = [exam(), exam({ id: 'cmtest2', name: 'الفصل الخامس - الامتحان الاول (ص)' }), exam({ id: 'cmtest3', name: 'الفصل الثالث - الامتحان التاسع (ش)', date: '2027-01-06', openedAt: '2027-01-06T13:00:00.000Z' })];
    upstream.mockImplementationOnce(async () => new Response('x', { status: 503 }));
    vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce(((callback: () => void) => { queueMicrotask(callback); return 0; }) as never);
    expect(await changed()).toBe(3);
    expect(upstream).toHaveBeenCalledTimes(2);
  }, 60_000);

  it('changes nothing when TeacherPro is down, not set up or sends something else', async () => {
    await openCycle(); holder.opened = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void) => { queueMicrotask(callback); return 0; }) as never);
    for (const answer of [() => new Response('x', { status: 500 }), () => Response.json({ ok: true, exams: [exam({ date: '2027-02-31' })] }), () => { throw new Error('network'); }]) {
      upstream.mockImplementation(async () => answer());
      const response = await run();
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain(TOKEN);
    }
    vi.stubEnv('TEACHERPRO_EXAMS_TOKEN', '');
    expect((await run()).status).toBe(503);
    expect(holder.opened).toBe(0);
  }, 60_000);
});
