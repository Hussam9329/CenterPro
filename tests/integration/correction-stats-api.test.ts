import { readFile } from 'node:fs/promises';
import { pbkdf2Sync } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db, DbExecutor } from '@/server/db/connection';
import type { AuthStore } from '@/lib/local-auth';
import type { DemoData } from '@/lib/types';
import { createInitialData } from '@/lib/mock-data';
import { createSystemBackup } from '@/lib/system-backup';
import { createPopulatedTestData } from '../fixtures/populated-data';
import * as schema from '@/server/db/schema';
import { importBackup } from '@/server/db/import-backup';
import { POST as login } from '@/app/api/auth/login/route';
import { GET as getStats } from '@/app/api/correction-stats/route';

// Real routes, sessions and SQL constraints against embedded PostgreSQL with the production migrations.
const holder = vi.hoisted(() => ({ db: null as unknown as Db }));
vi.mock('@/server/db/connection', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/db/connection')>(),
  withDatabase: <T>(operation: (db: Db) => Promise<T>) => operation(holder.db),
}));

const origin = 'https://center.example';
const password = 'fixture-password-only';
const KEY = 'synthetic-correction-key';
const upstream = vi.fn<typeof fetch>();
const copy = (id: string, createdAt: string | null = '2026-12-30T22:30:00.000Z', name = 'الامتحان السابع') => ({ id, name, createdAt });
const stats = (examIds: string[] = [], correctors: unknown = null) => ({ ok: true, filters: { cycles: [{ id: 'c1', name: 'شتوية', exams: [copy('e1')] }, { id: 'c2', name: 'شتوية ٢', exams: [copy('old', '2026-12-01T10:00:00.000Z', 'الأول'), copy('e2')] }] }, selection: { cycleIds: [], examIds }, correctors, reviewers: [{ name: 'مراجع' }], totals: null });
let client: PGlite;
let database: ReturnType<typeof drizzle<typeof schema>>;
let fixture: DemoData;
beforeEach(async () => {
  vi.stubEnv('SESSION_SECRET', 'synthetic-integration-secret-at-least-32-bytes');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('VERCEL', '');
  client = new PGlite();
  for (const migration of ['0001_centerpro.sql', '0002_qr_display_account.sql', '0003_game_plays.sql', '0004_todos.sql']) {
    await client.exec(await readFile(new URL(`../../drizzle/${migration}`, import.meta.url), 'utf8'));
  }
  database = drizzle(client, { schema }); holder.db = database as unknown as Db;
  const populated = createPopulatedTestData();
  fixture = { ...createInitialData(), departments: populated.departments, employees: populated.employees.slice(0, 3) };
  fixture.employees[1].role = 'ADMIN';
  fixture.employees[0].permissions = { AUDIT_REVIEW: { view: true, create: true, edit: false, delete: false } };
  fixture.employees[2].permissions = { AUDIT_REVIEW: { view: true, create: false, edit: false, delete: false } };
  fixture.employees[2].role = 'EMPLOYEE';
  vi.stubEnv('CORRECTION_STATS_API_KEY', KEY);
  upstream.mockReset(); upstream.mockImplementation(async () => Response.json(stats()));
  vi.stubGlobal('fetch', upstream);
  const salt = Buffer.alloc(16, 42);
  const credential = { salt: salt.toString('base64'), hash: pbkdf2Sync(password, salt, 150_000, 32, 'sha256').toString('base64'), version: 7, updatedAt: '2026-10-12T12:00:00.000Z' };
  const auth: AuthStore = { schema: 1, system: { ...credential, username: 'test-owner' }, qrDisplay: { ...credential, username: 'test-screen', active: true }, employees: Object.fromEntries(fixture.employees.map(employee => [employee.id, { ...credential }])) };
  const backup = await createSystemBackup({ data: fixture, auth, theme: null, revision: 10, origin });
  await database.transaction(tx => importBackup(tx as unknown as DbExecutor, backup));
}, 60_000);
afterEach(async () => { await client?.close(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function request(path: string, body?: unknown, cookie?: string): Request {
  return new Request(`${origin}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function signIn(username: string) {
  const response = await login(request('/api/auth/login', { username, password, remember: false }));
  expect(response.status, await response.clone().text()).toBe(200);
  return response.headers.get('set-cookie')!.split(';')[0];
}
const read = (cookie?: string, query = '') => getStats(request(`/api/correction-stats${query}`, undefined, cookie));

describe('paper counts from Correction', () => {
  it('is only for accounts that may enter audit numbers', async () => {
    expect((await read()).status).toBe(401);
    expect((await read(await signIn(fixture.employees[1].username))).status).toBe(403);
    expect((await read(await signIn(fixture.employees[2].username))).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    expect((await read(await signIn(fixture.employees[0].username))).status).toBe(200);
    expect((await read(await signIn('test-owner'))).status).toBe(200);
  }, 60_000);

  it('joins the copies of one exam, uses the Baghdad day and returns only what the screen needs', async () => {
    const owner = await signIn('test-owner');
    expect(await (await read(owner)).json()).toEqual({ exams: [{ ids: ['e1', 'e2'], name: 'الامتحان السابع', date: '2026-12-31' }, { ids: ['old'], name: 'الأول', date: '2026-12-01' }], correctors: null });
    upstream.mockImplementation(async () => Response.json(stats(['e1', 'e2'], [{ userId: '4', name: 'مريم', active: true, corrected: 566 }, { userId: null, name: 'قديم', active: true, corrected: 2 }])));
    const response = await read(owner, '?exams=e1,e2');
    const text = await response.text();
    expect(JSON.parse(text).correctors).toEqual([{ key: 'id:4', name: 'مريم', papers: 566 }, { key: 'name:قديم', name: 'قديم', papers: 2 }]);
    expect(text).not.toContain(KEY);
    const [url, init] = upstream.mock.calls.at(-1)!;
    expect(String(url)).toBe('https://correction-iota.vercel.app/api/achievement-stats?exams=e1%2Ce2');
    expect(init?.headers).toEqual({ 'X-Api-Key': KEY });
  }, 60_000);

  it('never returns partial or broken numbers', async () => {
    const owner = await signIn('test-owner');
    upstream.mockImplementation(async () => Response.json(stats(['e1'], [{ userId: '4', name: 'مريم', corrected: 5 }])));
    expect((await (await read(owner, '?exams=e1,deleted')).json()).correctors).toBeNull();
    upstream.mockImplementation(async () => Response.json({ ok: true }));
    expect((await read(owner)).status).toBe(502);
    upstream.mockImplementation(async () => Response.json({ error: KEY }, { status: 401 }));
    const refused = await read(owner);
    expect(refused.status).toBe(502); expect(await refused.text()).not.toContain(KEY);
    upstream.mockRejectedValue(new Error('timeout'));
    expect((await read(owner)).status).toBe(502);
    const before = upstream.mock.calls.length;
    expect((await read(owner, '?exams=a%26b')).status).toBe(400);
    vi.stubEnv('CORRECTION_STATS_API_KEY', '');
    expect((await read(owner)).status).toBe(503);
    expect(upstream.mock.calls.length).toBe(before);
  }, 60_000);
});
