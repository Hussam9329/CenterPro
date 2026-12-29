/** `status` is 0 when no answer arrived; `code` is the server's machine-readable reason, if any. */
export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

/** Same-origin, non-cached requests. No credentials live in browser storage. */
export async function apiRequest<T>(url: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin', cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Same limit as the state requests: a hung connection fails instead of spinning forever.
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => { throw new ApiRequestError('تعذر الاتصال بالخادم. تحقق من اتصالك وحاول مرة أخرى.', 0); });
  const result = await response.json().catch(() => { throw new ApiRequestError('تعذر الاتصال بالخادم. حاول مرة أخرى.', response.ok ? 0 : response.status); });
  if (!response.ok) throw new ApiRequestError(typeof result.error === 'string' ? result.error : 'تعذر الاتصال بالخادم. حاول مرة أخرى.', response.status, typeof result.code === 'string' ? result.code : undefined);
  return result as T;
}
