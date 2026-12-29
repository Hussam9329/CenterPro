import { readFile } from 'node:fs/promises';
import { pbkdf2Sync } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db, DbExecutor } from '@/server/db/connection';
import type { AuthStore } from '@/lib/local-auth';
import type { DemoData, Employee } from '@/lib/types';
import type { RemoteSnapshot } from '@/lib/server-contract';
import { QUICK_PRESENT_NOTE } from '@/lib/attendance-quick-review';
import { createInitialData } from '@/lib/mock-data';
import { createSystemBackup } from '@/lib/system-backup';
import { createPopulatedTestData } from '../fixtures/populated-data';
import * as schema from '@/server/db/schema';
import { importBackup } from '@/server/db/import-backup';
import { loadData } from '@/server/db/repository';
import { GET as getState } from '@/app/api/state/route';
import { POST as login } from '@/app/api/auth/login/route';
import { GET as getQr } from '@/app/api/qr/route';
import * as checkInRoute from '@/app/api/attendance/check-in/route';
import { POST as bulkPresent } from '@/app/api/attendance/bulk-present/route';

const holder = vi.hoisted(() => ({ db: null as unknown as Db, transactions: 0 }));
vi.mock('@/server/db/connection', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/db/connection')>(),
  withDatabase: <T>(operation: (db: Db) => Promise<T>) => { holder.transactions += 1; return operation(holder.db); },
}));

const origin = 'https://center.example';
const password = 'synthetic-check-in-password';
const start = Date.parse('2026-10-14T11:10:00.000Z');
const today = '2026-10-14';
let client: PGlite;
let database: ReturnType<typeof drizzle<typeof schema>>;
let fixture: DemoData;
let auth: AuthStore;
let own: Employee; let second: Employee; let third: Employee; let outsider: Employee; let manager: Employee;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: start });
  vi.stubEnv('SESSION_SECRET', 'synthetic-check-in-integration-secret-32-bytes');
  vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('VERCEL', '');
  client = new PGlite();
  for (const migration of ['0001_centerpro.sql', '0002_qr_display_account.sql', '0003_game_plays.sql']) {
    await client.exec(await readFile(new URL(`../../drizzle/${migration}`, import.meta.url), 'utf8'));
  }
  database = drizzle(client, { schema }); holder.db = database as unknown as Db;
  const populated = createPopulatedTestData();
  fixture = { ...createInitialData(), departments: populated.departments, employees: populated.employees.slice(0, 5) };
  [own, second, third, outsider, manager] = fixture.employees; manager.role = 'ADMIN';
  fixture.workdays = [{ id: 'day', date: today, startTime: '14:00:00', departmentIds: ['dept-correction'], overrides: {}, state: 'OPEN' }];
  const salt = Buffer.alloc(16, 47);
  const credential = { salt: salt.toString('base64'), hash: pbkdf2Sync(password, salt, 150_000, 32, 'sha256').toString('base64'), version: 1, updatedAt: '2026-10-01T00:00:00.000Z' };
  auth = { schema: 1, system: { ...credential, username: 'owner' }, employees: Object.fromEntries(fixture.employees.map(employee => [employee.id, { ...credential }])) };
}, 60_000);
afterEach(async () => { vi.useRealTimers(); await client?.close(); vi.unstubAllEnvs(); });

const at = (seconds: number) => vi.setSystemTime(start + seconds * 1000);
function request(path: string, body?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return new Request(`${origin}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function seed() {
  const backup = await createSystemBackup({ data: fixture, auth, theme: null, revision: 10, origin });
  await database.transaction(tx => importBackup(tx as unknown as DbExecutor, backup));
}
async function signIn(username: string) {
  const response = await login(request('/api/auth/login', { username, password, remember: true }));
  expect(response.status, await response.clone().text()).toBe(200);
  return response.headers.get('set-cookie')!.split(';')[0];
}
async function currentCode(cookie: string) {
  const response = await getQr(request('/api/qr', undefined, cookie)); expect(response.status).toBe(200);
  return (await response.json() as { code: string }).code;
}
async function checkIn(body: unknown, cookie?: string, headers?: Record<string, string>) {
  const response = await checkInRoute.POST(request('/api/attendance/check-in', body, cookie, headers));
  const setCookie = response.headers.get('set-cookie');
  return { status: response.status, body: await response.json() as Record<string, unknown>, setCookie, ticket: setCookie?.split(';')[0] ?? '' };
}
const stored = () => loadData(database as unknown as DbExecutor);
const iso = (seconds: number) => new Date(start + seconds * 1000).toISOString();

describe('check-in by scanned link', () => {
  it('records the signed-in employee, accepts the grace period, and answers a repeat with the original time', async () => {
    await seed(); const owner = await signIn('owner'); const employee = await signIn(own.username); const other = await signIn(second.username);
    const code = await currentCode(owner);
    at(45 + 19);
    expect(await checkIn({ code }, employee)).toMatchObject({ status: 200, body: { duplicate: false, name: own.name, checkIn: iso(64) } });
    at(45 + 20);
    expect(await checkIn({ code }, other)).toMatchObject({ status: 400, body: { code: 'EXPIRED' } });
    at(900);
    // Even from an old tab whose code has long expired.
    expect(await checkIn({ code }, employee)).toMatchObject({ status: 200, body: { duplicate: true, checkIn: iso(64) } });
    const data = await stored();
    expect(data.attendance).toMatchObject([{ employeeId: own.id, status: 'PRESENT', source: 'QR', checkIn: iso(64), latenessSeconds: 664 }]);
    expect(data.audit).toHaveLength(1);
  }, 60_000);

  it('has no GET handler, and refuses other origins and malformed bodies, so a link preview can record nothing', async () => {
    expect(checkInRoute).not.toHaveProperty('GET');
    await seed(); const owner = await signIn('owner'); const employee = await signIn(own.username); const code = await currentCode(owner);
    expect((await checkIn({ code }, employee, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await checkIn({ code }, employee, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    for (const body of [{}, { code, employeeId: second.id }, { code, resume: true }, { resume: false }, { code: 'x'.repeat(65) }]) expect((await checkIn(body, employee)).status).toBe(400);
    expect((await stored()).attendance).toEqual([]);
  }, 60_000);

  it('explains every refusal with its own reason', async () => {
    fixture.workdays[0].overrides[third.id] = 'EXCLUDE';
    await seed(); const owner = await signIn('owner'); const code = await currentCode(owner);
    expect(await checkIn({ code: `${code.slice(0, -4)}AAAA` }, await signIn(own.username))).toMatchObject({ status: 400, body: { code: 'EXPIRED' } });
    expect(await checkIn({ code }, await signIn(third.username))).toMatchObject({ status: 400, body: { code: 'EXEMPT' } });
    expect(await checkIn({ code }, await signIn(outsider.username))).toMatchObject({ status: 400, body: { code: 'EXEMPT' } });
    for (const username of ['owner', manager.username]) expect(await checkIn({ code }, await signIn(username))).toMatchObject({ status: 403, body: { code: 'NOT_EMPLOYEE' } });
    await database.update(schema.workdays).set({ status: 'CLOSED', record: { ...fixture.workdays[0], state: 'CLOSED' } });
    expect(await checkIn({ code }, await signIn(own.username))).toMatchObject({ status: 400, body: { code: 'NO_OPEN_DAY' } });
    expect(await checkIn({ code })).toMatchObject({ status: 400, body: { code: 'NO_OPEN_DAY' }, setCookie: null });
    expect((await stored()).attendance).toEqual([]);
  }, 60_000);

  it('refuses an archived month', async () => {
    fixture.months = [{ id: 'oct', month: '2026-10', state: 'ARCHIVED', archivedAt: iso(0), snapshots: {} }];
    await seed(); const { issueQr } = await import('@/server/auth-crypto'); const { code } = issueQr(fixture.workdays[0], 45);
    expect(await checkIn({ code }, await signIn(own.username))).toMatchObject({ status: 400, body: { code: 'ARCHIVED_MONTH' } });
    expect(await checkIn({ code })).toMatchObject({ status: 400, body: { code: 'ARCHIVED_MONTH' }, setCookie: null });
  }, 60_000);
});

describe('scanning while signed out', () => {
  it('remembers the scan, records its original time after login, and clears the ticket', async () => {
    await seed(); const code = await currentCode(await signIn('owner'));
    at(20);
    const scan = await checkIn({ code });
    expect(scan).toMatchObject({ status: 401, body: { code: 'LOGIN_REQUIRED' } });
    for (const part of ['centerpro_scan=', 'HttpOnly', 'Secure', 'SameSite=lax', 'Max-Age=600', 'Path=/api/attendance/check-in']) expect(scan.setCookie).toContain(part);
    expect((await stored()).attendance).toEqual([]);
    at(300);
    const employee = await signIn(own.username);
    const done = await checkIn({ resume: true }, `${employee}; ${scan.ticket}`);
    expect(done).toMatchObject({ status: 200, body: { duplicate: false, name: own.name, checkIn: iso(20) } });
    expect(done.setCookie).toContain('Max-Age=0');
    const data = await stored();
    expect(data.attendance).toMatchObject([{ employeeId: own.id, checkIn: iso(20), latenessSeconds: 620, updatedAt: iso(300) }]);
    expect(data.audit[0]).toMatchObject({ timestamp: iso(300), newValues: { scanTicketId: expect.any(String) } });
  }, 60_000);

  it('lets one scan record one person only, even if the cookie is copied', async () => {
    await seed(); const code = await currentCode(await signIn('owner')); const { ticket } = await checkIn({ code });
    expect((await checkIn({ resume: true }, `${await signIn(own.username)}; ${ticket}`)).status).toBe(200);
    expect(await checkIn({ resume: true }, `${await signIn(second.username)}; ${ticket}`)).toMatchObject({ status: 400, body: { code: 'EXPIRED' } });
    expect((await stored()).attendance).toHaveLength(1);
  }, 60_000);

  it('expires after ten minutes, never works for another workday, and needs a valid scan to exist', async () => {
    await seed(); const owner = await signIn('owner'); const employee = await signIn(own.username);
    const { ticket } = await checkIn({ code: await currentCode(owner) });
    expect(await checkIn({ code: 'A'.repeat(22) })).toMatchObject({ body: { code: 'EXPIRED' }, setCookie: null });
    expect(await checkIn({ resume: true }, employee)).toMatchObject({ body: { code: 'EXPIRED' } });
    await database.update(schema.workdays).set({ id: 'other-day', record: { ...fixture.workdays[0], id: 'other-day' } });
    expect(await checkIn({ resume: true }, `${employee}; ${ticket}`)).toMatchObject({ status: 400, body: { code: 'EXPIRED' } });
    await database.update(schema.workdays).set({ id: 'day', record: fixture.workdays[0] });
    at(600);
    expect(await checkIn({ resume: true }, `${employee}; ${ticket}`)).toMatchObject({ status: 400, body: { code: 'EXPIRED' } });
    expect(await checkIn({ resume: true }, ticket)).toMatchObject({ status: 400, body: { code: 'EXPIRED' } });
    at(599);
    expect((await checkIn({ resume: true }, `${employee}; ${ticket}`)).status).toBe(200);
  }, 60_000);

  it('drops the ticket without recording anyone when an administrator signs in', async () => {
    await seed(); const owner = await signIn('owner'); const { ticket } = await checkIn({ code: await currentCode(owner) });
    const outcome = await checkIn({ resume: true }, `${owner}; ${ticket}`);
    expect(outcome).toMatchObject({ status: 403, body: { code: 'NOT_EMPLOYEE' } }); expect(outcome.setCookie).toContain('Max-Age=0');
    expect((await stored()).attendance).toEqual([]);
  }, 60_000);
});

describe('mark everyone present', () => {
  const everyone = () => fixture.employees.map(employee => employee.id);
  async function bulk(cookie: string | undefined, employeeIds = everyone(), workdayId = 'day', headers?: Record<string, string>) {
    const response = await bulkPresent(request('/api/attendance/bulk-present', { workdayId, employeeIds }, cookie, headers));
    return { status: response.status, body: await response.json() as { count?: number; error?: string } };
  }

  it('touches only unresolved expected people, in one transaction, with the quick-present note and audit', async () => {
    fixture.employees.push({ ...own, id: 'CP-0050', code: 'CP-0050', username: 'extra', name: 'موظف إضافي' }, { ...own, id: 'CP-0051', code: 'CP-0051', username: 'exempt', name: 'موظف مستثنى' });
    fixture.workdays[0].overrides = { 'CP-0051': 'EXCLUDE' };
    const record = { workdayId: 'day', checkIn: null, latenessSeconds: 0, source: null, reason: '', updatedAt: iso(0) };
    fixture.attendance = [
      { ...record, id: 'a-own', employeeId: own.id, status: 'UNRESOLVED' },
      { ...record, id: 'a-second', employeeId: second.id, status: 'PRESENT', checkIn: iso(5), latenessSeconds: 605, source: 'QR' },
      { ...record, id: 'a-third', employeeId: third.id, status: 'EXCUSED', reason: 'عذر' },
      { ...record, id: 'a-exempt', employeeId: 'CP-0051', status: 'EXEMPT' },
    ];
    await seed(); const cookie = await signIn('owner'); const before = await stored();
    holder.transactions = 0;
    expect(await bulk(cookie, [...everyone(), 'unknown'])).toEqual({ status: 200, body: { count: 2 } });
    expect(holder.transactions).toBe(1);
    const after = await stored(); const find = (id: string) => after.attendance.find(item => item.employeeId === id);
    const present = { status: 'PRESENT', checkIn: `${today}T11:00:00.000Z`, latenessSeconds: 0, source: 'MANUAL', reason: QUICK_PRESENT_NOTE };
    expect(find(own.id)).toMatchObject({ id: 'a-own', ...present }); expect(find('CP-0050')).toMatchObject(present);
    for (const id of [second.id, third.id, 'CP-0051']) expect(find(id)).toEqual(before.attendance.find(item => item.employeeId === id));
    expect(find(outsider.id)).toBeUndefined(); expect(after.workdays).toEqual(before.workdays);
    expect(after.audit).toHaveLength(2);
    expect(after.audit.every(entry => entry.entity === 'attendance' && entry.newValues.reason === QUICK_PRESENT_NOTE && entry.actor === 'مدير النظام')).toBe(true);
    const { revision } = await (await getState(request('/api/state', undefined, cookie))).json() as RemoteSnapshot; expect(revision).toBe(11);
    expect(await bulk(cookie)).toEqual({ status: 200, body: { count: 0 } });
    expect((await stored()).audit).toHaveLength(2);
  }, 60_000);

  it('marks only the people shown in the confirmation and keeps a scan that arrived meanwhile', async () => {
    await seed(); const cookie = await signIn('owner');
    expect((await checkIn({ code: await currentCode(cookie) }, await signIn(own.username))).status).toBe(200);
    expect(await bulk(cookie, [own.id, second.id])).toMatchObject({ body: { count: 1 } });
    const data = await stored();
    expect(data.attendance.find(item => item.employeeId === own.id)).toMatchObject({ source: 'QR', checkIn: iso(0) });
    expect(data.attendance.some(item => item.employeeId === third.id)).toBe(false);
  }, 60_000);

  it('follows the manual edit permissions, day state and month protection', async () => {
    fixture.employees[3].permissions = { ATTENDANCE: { view: true, create: true, edit: true, delete: false } };
    await seed();
    expect((await bulk(undefined)).status).toBe(401);
    expect((await bulk(await signIn(own.username))).status).toBe(400);
    const owner = await signIn('owner');
    expect((await bulk(owner, everyone(), 'day', { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await bulk(owner, everyone(), 'missing')).status).toBe(400);
    expect((await stored()).attendance).toEqual([]);
    expect(await bulk(await signIn(outsider.username), [own.id])).toMatchObject({ status: 200, body: { count: 1 } });
    expect(await bulk(await signIn(manager.username), [second.id])).toMatchObject({ status: 200, body: { count: 1 } });
    await database.update(schema.workdays).set({ status: 'CLOSED', record: { ...fixture.workdays[0], state: 'CLOSED' } });
    expect((await bulk(owner)).status).toBe(400);
    await database.update(schema.workdays).set({ status: 'OPEN', record: fixture.workdays[0] });
    await database.insert(schema.months).values({ id: 'oct', month: '2026-10', status: 'ARCHIVED', position: 0, record: { id: 'oct', month: '2026-10', state: 'ARCHIVED', archivedAt: iso(0), snapshots: {} } });
    expect((await bulk(owner)).status).toBe(400);
    expect((await stored()).attendance).toHaveLength(2);
  }, 60_000);
});
