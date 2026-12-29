/** What the attendance QR carries: `${origin}/c/<code>`. Shared by the display, the phone page and the in-app scanner. */
export const CHECK_IN_CODE = /^[A-Za-z0-9_-]{22}$/;
export const CHECK_IN_PATH = '/c';
/** Where a signed-out scan goes. Fixed here, never read from an address: no open redirect. */
export const SCAN_LOGIN_PATH = '/login?scan=1';
/** A code stays accepted this long after its display period, so a slow network never costs a check-in. */
export const QR_GRACE_MS = 20_000;
/** A person who scanned while signed out has this long to sign in and keep the original scan time. */
export const SCAN_TICKET_MS = 10 * 60_000;

export function checkInLink(origin: string, code: string): string { return `${origin}${CHECK_IN_PATH}/${code}`; }

/** Accepts only this site's own link (or the bare code); any other QR in front of the camera is ignored. */
export function parseCheckInCode(text: string, origin: string): string | null {
  const value = text.trim();
  if (CHECK_IN_CODE.test(value)) return value;
  const prefix = `${origin}${CHECK_IN_PATH}/`;
  if (!value.startsWith(prefix)) return null;
  const code = value.slice(prefix.length);
  return CHECK_IN_CODE.test(code) ? code : null;
}

/** Browser-local preview only: a code with the same shape that no server ever accepts. */
export function previewCheckInCode(expiresAt: number): string { return `preview_${expiresAt.toString(36).padStart(14, '0')}`; }
export function previewCodeExpiry(code: string): number | null {
  const match = /^preview_0*([a-z0-9]+)$/.exec(code);
  return match ? parseInt(match[1], 36) : null;
}
