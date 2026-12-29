import { createHash, createHmac, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { CHECK_IN_CODE, QR_GRACE_MS, SCAN_TICKET_MS } from '@/lib/attendance-link';
import { AUTH_PASSWORD_KDF, type StoredCredential } from '@/lib/local-auth';
import { passwordProblem } from '@/lib/password-policy';
import type { Workday } from '@/lib/types';

const derive = promisify(pbkdf2);
const dummy: StoredCredential = { salt: Buffer.alloc(16).toString('base64'), hash: Buffer.alloc(32).toString('base64'), version: 1, updatedAt: '2026-01-01T00:00:00.000Z' };

export function serverSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error('Server authentication is not configured.');
  return secret;
}

export async function verifyServerPassword(password: string, credential?: StoredCredential | null): Promise<boolean> {
  const stored = credential ?? dummy;
  const expected = Buffer.from(stored.hash, 'base64');
  const salt = Buffer.from(stored.salt, 'base64');
  // All usernames, including unknown and inactive accounts, do the same KDF.
  const actual = await derive(password, salt.length === 16 ? salt : Buffer.alloc(16), AUTH_PASSWORD_KDF.iterations, AUTH_PASSWORD_KDF.derivedKeyBytes, 'sha256');
  return timingSafeEqual(actual, expected.length === 32 ? expected : Buffer.alloc(32)) && !!credential && salt.length === 16 && expected.length === 32;
}

export async function createServerCredential(password: string, previousVersion = 0, now = new Date()): Promise<StoredCredential> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  if (!Number.isSafeInteger(previousVersion) || previousVersion < 0 || previousVersion >= Number.MAX_SAFE_INTEGER) throw new Error('تعذر تحديث إصدار كلمة المرور.');
  const salt = randomBytes(AUTH_PASSWORD_KDF.saltBytes);
  const hash = await derive(password, salt, AUTH_PASSWORD_KDF.iterations, AUTH_PASSWORD_KDF.derivedKeyBytes, 'sha256');
  return { salt: salt.toString('base64'), hash: hash.toString('base64'), version: previousVersion + 1, updatedAt: now.toISOString() };
}

export function hashSessionToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
export function newSessionToken(): string { return randomBytes(32).toString('base64url'); }
export function rateLimitKey(kind: 'account' | 'account-day' | 'ip', value: string): string {
  return `${kind}:${createHmac('sha256', serverSecret()).update(`login:${kind}:${value}`).digest('hex')}`;
}

/** Identity of the attendance session a code belongs to. Per-employee overrides are left
 * out on purpose: exempting one person must not kill the QR that everyone else is scanning. */
export function workdayFingerprint(workday: Workday): string { return createHash('sha256').update(JSON.stringify([workday.id, workday.date, workday.startTime])).digest('hex'); }

const QR_MAC_BYTES = 12;
/** Longest display period plus a little clock difference between server instances. */
const QR_MAX_AHEAD_MS = 65_000;
function qrMac(expiry: Buffer, workday: Workday): Buffer {
  return createHmac('sha256', serverSecret()).update('centerpro-qr-v2:').update(expiry).update(workdayFingerprint(workday)).digest().subarray(0, QR_MAC_BYTES);
}

/** The whole code is 16 bytes (22 characters): the second its display period ends plus a
 * 96-bit MAC. Short enough that the link stays a small, easily scanned QR. */
export function issueQr(workday: Workday, interval: number, now = Date.now()): { code: string; expiresAt: number; serverTime: number; workdayId: string } {
  const expirySeconds = Math.floor(now / 1000) + Math.min(60, Math.max(30, Math.floor(interval)));
  const expiry = Buffer.alloc(4); expiry.writeUInt32BE(expirySeconds);
  return { code: Buffer.concat([expiry, qrMac(expiry, workday)]).toString('base64url'), expiresAt: expirySeconds * 1000, serverTime: now, workdayId: workday.id };
}

function decodeQr(code: string): Buffer | null {
  if (!CHECK_IN_CODE.test(code)) return null;
  const bytes = Buffer.from(code, 'base64url');
  // One canonical spelling per code: reject altered padding bits.
  return bytes.length === 4 + QR_MAC_BYTES && bytes.toString('base64url') === code ? bytes : null;
}

function withinQrWindow(bytes: Buffer, now: number): boolean {
  const expiresAt = bytes.readUInt32BE(0) * 1000;
  return now < expiresAt + QR_GRACE_MS && expiresAt - now <= QR_MAX_AHEAD_MS;
}

/** Cheap rejection of malformed or stale codes before any database work. */
export function qrMayBeCurrent(code: string, now = Date.now()): boolean {
  const bytes = decodeQr(code);
  return !!bytes && withinQrWindow(bytes, now);
}

export function verifyQr(code: string, workday: Workday, now = Date.now()): boolean {
  const bytes = decodeQr(code);
  if (!bytes) return false;
  return timingSafeEqual(bytes.subarray(4), qrMac(bytes.subarray(0, 4), workday)) && withinQrWindow(bytes, now);
}

/** Proof that this browser scanned a valid code while signed out. `id` makes it single use. */
export interface ScanTicket { workdayId: string; scannedAt: number; id: string }
function ticketMac(body: string): Buffer { return createHmac('sha256', serverSecret()).update(`centerpro-scan-ticket-v1:${body}`).digest(); }

export function issueScanTicket(workdayId: string, scannedAt: number): string {
  const ticket: ScanTicket = { workdayId, scannedAt, id: randomBytes(12).toString('base64url') };
  const body = Buffer.from(JSON.stringify(ticket)).toString('base64url');
  return `${body}.${ticketMac(body).toString('base64url')}`;
}

export function readScanTicket(value: string, now = Date.now()): ScanTicket | null {
  if (value.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const [body, signature] = value.split('.');
  const actual = Buffer.from(signature, 'base64url'); const expected = ticketMac(body);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  // Only this server can have signed the body, so its shape is known.
  const ticket = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ScanTicket;
  return ticket.scannedAt <= now && now - ticket.scannedAt < SCAN_TICKET_MS ? ticket : null;
}
