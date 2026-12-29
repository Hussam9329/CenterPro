# Attendance by phone camera

The QR on the attendance display is an ordinary link, `https://<site>/c/<code>`. The phone's own camera opens it, and the page records the employee signed in on that phone. No tap is needed.

## The code

- 16 bytes, 22 characters: the second its display period ends, plus a 96-bit HMAC-SHA256 (`centerpro-qr-v2`, keyed by `SESSION_SECRET`) bound to the open workday's id, date and start time. Nothing is stored.
- The production link is 59 characters: QR version 4, 33×33 modules at error correction M. Codes from the previous version are no longer accepted.
- Exempting or including one person does not change the code. Closing the day, or changing its start time, does.
- A code is accepted for 20 seconds after its display period (`QR_GRACE_MS`). During a network drop the display keeps the last code for at most 10 of those seconds, then hides it.

## Recording

`POST /api/attendance/check-in` with `{ code }` is the only way to record a self check-in. `GET /c/<code>` is read-only, so link previews and prefetching record nothing. Refusals carry a machine-readable `code`; an employee who is already present always gets the original time, even from an old tab.

## Scanning while signed out

The code is verified at once and an httpOnly, SameSite=Lax cookie remembers the workday and the scan time for ten minutes, for this one route only. The login page (`/login?scan=1`, with «ابقني مسجلاً» preselected) returns to the fixed page `/c`, which records the **original scan time**.

Shared phones: the scan belongs to the first employee who signs in after it, and the pop-up shows that name. One scan records one person: the ticket id is kept in the audit entry (`scanTicketId`) and is refused afterwards, even if the cookie is copied. A second person must scan again. Someone who knows a colleague's password can still check in for them, exactly as before; the audit log keeps the device details.

## «الكل حاضر»

`POST /api/attendance/bulk-present` marks the people shown in the confirmation who are **still** unresolved, in one transaction, through the same mutation as the quick single edit (start time, note, audit, permissions, month protection). A scan that arrives meanwhile keeps its real time.
