/** The person is away while the tab is hidden or nobody touched the page for this long. */
export const IDLE_AFTER_MS = 15 * 60_000;

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll', 'focus'] as const;

let installed = false;
let lastActivity = 0;
let hiddenSinceActivity = false;
const returnHandlers = new Set<() => void>();

function idle(now: number): boolean { return now - lastActivity >= IDLE_AFTER_MS; }

function present() {
  const now = Date.now();
  const returning = hiddenSinceActivity || idle(now);
  lastActivity = now;
  hiddenSinceActivity = false;
  if (returning) for (const handler of [...returnHandlers]) handler();
}

function install() {
  if (installed) return;
  installed = true;
  lastActivity = Date.now();
  hiddenSinceActivity = document.visibilityState === 'hidden';
  // Capture so non-bubbling events (scroll, focus) on any element are seen too.
  for (const name of ACTIVITY_EVENTS) window.addEventListener(name, present, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenSinceActivity = true;
    else present();
  });
}

export function isAway(): boolean {
  install();
  return document.visibilityState === 'hidden' || idle(Date.now());
}

/** True when nobody touched the page for `ms`, whether the tab is visible or not. */
export function idleFor(ms: number): boolean {
  install();
  return Date.now() - lastActivity >= ms;
}

/** Runs `handler` each time the person comes back after being away. Returns an unsubscribe. */
export function onReturn(handler: () => void): () => void {
  install();
  returnHandlers.add(handler);
  return () => { returnHandlers.delete(handler); };
}

/**
 * Calls `check` now, every `everyMs` while the person is present, and when the window
 * regains focus. While away the cycle stops; on return it checks once if a check is due,
 * then restarts the cycle.
 * `check` returns false when it skipped (nothing was sent), so the next one stays due.
 */
export function pollWhilePresent(check: () => boolean, everyMs: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastCheck = -Infinity;
  const run = () => { if (check()) lastCheck = Date.now(); };
  const schedule = () => {
    clearTimeout(timer);
    timer = isAway() ? undefined : setTimeout(tick, everyMs);
  };
  const tick = () => {
    if (!isAway()) run();
    schedule();
  };
  const resume = () => {
    if (Date.now() - lastCheck >= everyMs) run();
    schedule();
  };
  // Coming back to this window always refreshes; skip it if this same focus already counted as a return.
  const refocus = () => {
    if (lastCheck !== Date.now()) run();
    schedule();
  };
  const unsubscribe = onReturn(resume);
  window.addEventListener('focus', refocus);
  tick();
  return () => {
    unsubscribe();
    window.removeEventListener('focus', refocus);
    clearTimeout(timer);
  };
}

/**
 * Runs `step` now and again after the delay it resolves to, even while the tab is hidden,
 * until nobody touched the page for `idleMs`. It then pauses; the next return runs `step`
 * right away and carries on. `step` must not reject; `idleMs` must be at least IDLE_AFTER_MS.
 */
export function repeatUntilIdle(idleMs: number, step: () => Promise<number>, onPausedChange: (paused: boolean) => void): () => void {
  let stopped = false;
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = async () => {
    if (idleFor(idleMs)) {
      paused = true;
      onPausedChange(true);
      return;
    }
    const delay = await step();
    if (!stopped) timer = setTimeout(() => { void next(); }, delay);
  };
  const unsubscribe = onReturn(() => {
    if (!paused || stopped) return;
    paused = false;
    onPausedChange(false);
    void next();
  });
  void next();
  return () => {
    stopped = true;
    unsubscribe();
    clearTimeout(timer);
  };
}
