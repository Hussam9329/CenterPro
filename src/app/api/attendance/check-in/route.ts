import type { NextResponse } from 'next/server';
import { z } from 'zod';
import { getOpenWorkday, isExpected } from '@/lib/attendance';
import { SCAN_TICKET_MS } from '@/lib/attendance-link';
import type { CheckInProblem } from '@/lib/server-contract';
import { baghdadDate, readSessionToken, stampAuditMetadata, withReadState, withState, type ReadContext, type StateContext } from '@/server/auth';
import { issueScanTicket, qrMayBeCurrent, readScanTicket, verifyQr } from '@/server/auth-crypto';
import { bumpRevision, saveData } from '@/server/db/repository';
import { isScanTicketUsed, recordQrAttendance } from '@/server/domain';
import { apiRoute, jsonResponse, readJson } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.union([z.strictObject({ code: z.string().min(1).max(64) }), z.strictObject({ resume: z.literal(true) })]);
type Input = z.infer<typeof schema>;

const PROBLEMS: Record<CheckInProblem, [status: number, message: string]> = {
  LOGIN_REQUIRED: [401, 'سجّل دخولك حتى يكتمل تسجيل حضورك.'],
  EXPIRED: [400, 'الرمز تغيّر، وجّه الكاميرا على الشاشة مرة ثانية.'],
  NO_OPEN_DAY: [400, 'ماكو يوم حضور مفتوح هسه. راجع الإدارة.'],
  ARCHIVED_MONTH: [400, 'هذا الشهر مؤرشف وما يقبل تسجيل حضور. راجع الإدارة.'],
  EXEMPT: [400, 'أنت مستثنى من دوام اليوم، ما تحتاج تسجل حضور.'],
  NOT_EMPLOYEE: [403, 'هذا حساب إدارة. تسجيل الحضور من حساب الموظف فقط.'],
};

/** `ticket`: undefined keeps the cookie, null clears it, a string stores a new one. */
interface Outcome { status: number; body: unknown; ticket?: string | null }
function problem(code: CheckInProblem, ticket?: string | null): Outcome {
  const [status, error] = PROBLEMS[code];
  return { status, body: { error, code }, ticket };
}

// Only this route ever needs the ticket, so no other request carries it.
const TICKET_COOKIE = 'centerpro_scan';
const TICKET_PATH = '/api/attendance/check-in';
function ticketFrom(request: Request, now: Date) {
  const value = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${TICKET_COOKIE}=`))?.slice(TICKET_COOKIE.length + 1);
  return value ? readScanTicket(value, now.getTime()) : null;
}
function setTicket(response: NextResponse, value: string | null) {
  response.cookies.set(TICKET_COOKIE, value ?? '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: TICKET_PATH, maxAge: value ? SCAN_TICKET_MS / 1000 : 0 });
}

type DayContext = Pick<ReadContext<'workdays' | 'months'>, 'data' | 'now'>;
function openDayAt(context: DayContext, at: Date) {
  const day = getOpenWorkday(context.data.workdays);
  return day?.date === baghdadDate(at) ? day : undefined;
}
const monthClosed = (context: DayContext, date: string) => context.data.months.some(month => month.month === date.slice(0, 7) && month.state !== 'OPEN');

/** Signed out: nothing is recorded. A valid scan is remembered so signing in completes it. */
function signedOut(request: Request, input: Input, context: DayContext): Outcome {
  if ('resume' in input) return ticketFrom(request, context.now) ? problem('LOGIN_REQUIRED') : problem('EXPIRED', null);
  const day = openDayAt(context, context.now);
  if (!day) return problem('NO_OPEN_DAY');
  if (!verifyQr(input.code, day, context.now.getTime())) return problem('EXPIRED');
  if (monthClosed(context, day.date)) return problem('ARCHIVED_MONTH');
  return problem('LOGIN_REQUIRED', issueScanTicket(day.id, context.now.getTime()));
}

async function signedIn(request: Request, input: Input, context: StateContext): Promise<Outcome> {
  const { data, now } = context; const actor = context.identity!.actor;
  if (actor.role !== 'EMPLOYEE' || !actor.employeeId) return problem('NOT_EMPLOYEE', null);
  const ticket = 'resume' in input ? ticketFrom(request, now) : null;
  const day = openDayAt(context, ticket ? new Date(ticket.scannedAt) : now);
  if (!day) return problem('NO_OPEN_DAY', null);
  const previous = data.attendance.find(row => row.workdayId === day.id && row.employeeId === actor.employeeId);
  // Checked before the code: reopening an old tab should reassure, not report an expired code.
  if (previous?.status === 'PRESENT' && previous.checkIn) return { status: 200, body: { checkIn: previous.checkIn, duplicate: true, name: actor.name }, ticket: null };
  const accepted = 'code' in input ? verifyQr(input.code, day, now.getTime()) : ticket?.workdayId === day.id && !isScanTicketUsed(data, ticket.id);
  if (!accepted) return problem('EXPIRED', null);
  if (monthClosed(context, day.date)) return problem('ARCHIVED_MONTH', null);
  const employee = data.employees.find(row => row.id === actor.employeeId);
  if (!employee || !isExpected(employee, day) || previous?.status === 'EXEMPT') return problem('EXEMPT', null);
  const after = recordQrAttendance(data, actor, day.id, now, ticket ? { at: new Date(ticket.scannedAt), ticketId: ticket.id } : undefined);
  stampAuditMetadata(request, data, after);
  await saveData(context.tx, data, after);
  await bumpRevision(context.tx);
  const record = after.attendance.find(row => row.workdayId === day.id && row.employeeId === actor.employeeId)!;
  return { status: 200, body: { checkIn: record.checkIn, duplicate: false, name: actor.name }, ticket: null };
}

/** The only way to record self check-in. Opening the scanned link (GET /c/…) records nothing. */
export async function POST(request: Request) {
  return apiRoute(async () => {
    const input = await readJson(request, schema, 1024);
    let outcome: Outcome;
    if (readSessionToken(request)) {
      outcome = await withState(request, context => context.identity ? signedIn(request, input, context) : Promise.resolve(signedOut(request, input, context)));
    } else if ('code' in input && !qrMayBeCurrent(input.code)) outcome = problem('EXPIRED');
    else outcome = await withReadState(request, ['workdays', 'months'], async context => signedOut(request, input, context));
    const response = jsonResponse(outcome.body, outcome.status);
    if (outcome.ticket !== undefined) setTicket(response, outcome.ticket);
    return response;
  });
}
