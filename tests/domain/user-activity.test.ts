import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Activity = typeof import('@/lib/user-activity');

class FakeDocument extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
}

const MINUTE = 60_000;
let win: EventTarget;
let doc: FakeDocument;

async function load(): Promise<Activity> {
  vi.resetModules();
  return import('@/lib/user-activity');
}

function setHidden(hidden: boolean) {
  doc.visibilityState = hidden ? 'hidden' : 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
}

function touch(name = 'pointerdown') { win.dispatchEvent(new Event(name)); }

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-29T09:00:00.000Z'));
  win = new EventTarget();
  doc = new FakeDocument();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('user activity: away and return', () => {
  it('is away while the tab is hidden and present again when it is shown', async () => {
    const { isAway, onReturn } = await load();
    const returned = vi.fn();
    onReturn(returned);
    expect(isAway()).toBe(false);
    setHidden(true);
    expect(isAway()).toBe(true);
    setHidden(false);
    expect(isAway()).toBe(false);
    expect(returned).toHaveBeenCalledTimes(1);
  });

  it('is away after 15 untouched minutes and returns on any interaction', async () => {
    const { isAway, onReturn, IDLE_AFTER_MS } = await load();
    const returned = vi.fn();
    onReturn(returned);
    vi.advanceTimersByTime(IDLE_AFTER_MS - 1);
    expect(isAway()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isAway()).toBe(true);
    touch('keydown');
    expect(isAway()).toBe(false);
    expect(returned).toHaveBeenCalledTimes(1);
  });

  it('counts pointer, keyboard, wheel, touch and scroll as activity without firing a return', async () => {
    const { isAway, onReturn } = await load();
    const returned = vi.fn();
    onReturn(returned);
    for (const name of ['pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) {
      vi.advanceTimersByTime(14 * MINUTE);
      touch(name);
    }
    expect(isAway()).toBe(false);
    expect(returned).not.toHaveBeenCalled();
  });

  it('stops calling a handler once it unsubscribes', async () => {
    const { onReturn } = await load();
    const returned = vi.fn();
    onReturn(returned)();
    setHidden(true);
    setHidden(false);
    expect(returned).not.toHaveBeenCalled();
  });
});

describe('pollWhilePresent', () => {
  it('checks every interval while present and stops entirely while idle', async () => {
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => true);
    pollWhilePresent(check, MINUTE);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60 * MINUTE);
    // Checks at 0..14 minutes; at 15 the person is away and the cycle stops.
    expect(check).toHaveBeenCalledTimes(15);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('makes no request while hidden, checks once on return when due, then resumes the cycle', async () => {
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => true);
    pollWhilePresent(check, MINUTE);
    setHidden(true);
    vi.advanceTimersByTime(30 * MINUTE);
    expect(check).toHaveBeenCalledTimes(1);
    setHidden(false);
    expect(check).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(MINUTE);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('skips the return check when the last one is recent', async () => {
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => true);
    pollWhilePresent(check, MINUTE);
    setHidden(true);
    vi.advanceTimersByTime(10_000);
    setHidden(false);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MINUTE);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('does not check on load when the tab opens hidden, and loads when it is shown', async () => {
    doc.visibilityState = 'hidden';
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => true);
    pollWhilePresent(check, MINUTE);
    expect(check).not.toHaveBeenCalled();
    setHidden(false);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('keeps a skipped check due so the return still checks', async () => {
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => false);
    pollWhilePresent(check, MINUTE);
    setHidden(true);
    vi.advanceTimersByTime(1_000);
    setHidden(false);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('checks right away when the window regains focus, once even if that focus is also a return', async () => {
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => true);
    pollWhilePresent(check, MINUTE);
    vi.advanceTimersByTime(10_000);
    win.dispatchEvent(new Event('focus'));
    expect(check).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30 * MINUTE);
    const calls = check.mock.calls.length;
    win.dispatchEvent(new Event('focus'));
    expect(check).toHaveBeenCalledTimes(calls + 1);
  });

  it('stops for good when the caller stops it', async () => {
    const { pollWhilePresent } = await load();
    const check = vi.fn(() => true);
    pollWhilePresent(check, MINUTE)();
    vi.advanceTimersByTime(5 * MINUTE);
    setHidden(true);
    setHidden(false);
    expect(check).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('repeatUntilIdle (attendance QR display)', () => {
  const QR_IDLE = 90 * MINUTE;
  const ROTATE = 44_000;

  async function startQr() {
    const activity = await load();
    const step = vi.fn(async () => ROTATE);
    const pausedChanges: boolean[] = [];
    const stop = activity.repeatUntilIdle(QR_IDLE, step, paused => { pausedChanges.push(paused); });
    await vi.advanceTimersByTimeAsync(0);
    return { ...activity, step, pausedChanges, stop };
  }

  it('reports idleFor regardless of the tab being hidden', async () => {
    const { idleFor } = await load();
    setHidden(true);
    expect(idleFor(QR_IDLE)).toBe(false);
    vi.advanceTimersByTime(QR_IDLE);
    expect(idleFor(QR_IDLE)).toBe(true);
  });

  it('keeps fetching while the tab is hidden and within 90 minutes of the last activity', async () => {
    const { step, pausedChanges } = await startQr();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(89 * MINUTE);
    expect(step.mock.calls.length).toBe(1 + Math.floor((89 * MINUTE) / ROTATE));
    expect(pausedChanges).toEqual([]);
  });

  it('stops fetching after 90 minutes without activity', async () => {
    const { step, pausedChanges } = await startQr();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(QR_IDLE + ROTATE);
    const calls = step.mock.calls.length;
    expect(pausedChanges).toEqual([true]);
    await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE);
    expect(step.mock.calls.length).toBe(calls);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('activity inside the window pushes the 90 minutes back', async () => {
    const { step, pausedChanges } = await startQr();
    await vi.advanceTimersByTimeAsync(80 * MINUTE);
    touch('touchstart');
    await vi.advanceTimersByTimeAsync(80 * MINUTE);
    expect(pausedChanges).toEqual([]);
    expect(step.mock.calls.length).toBeGreaterThan(Math.floor((160 * MINUTE) / ROTATE));
  });

  it('fetches right away on the next activity, then keeps rotating', async () => {
    const { step, pausedChanges } = await startQr();
    await vi.advanceTimersByTimeAsync(QR_IDLE + ROTATE);
    const calls = step.mock.calls.length;
    touch('pointermove');
    await vi.advanceTimersByTimeAsync(0);
    expect(step.mock.calls.length).toBe(calls + 1);
    expect(pausedChanges).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(ROTATE);
    expect(step.mock.calls.length).toBe(calls + 2);
  });

  it('fetches right away when the tab is shown again after the pause', async () => {
    const { step, pausedChanges } = await startQr();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(QR_IDLE + ROTATE);
    const calls = step.mock.calls.length;
    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(step.mock.calls.length).toBe(calls + 1);
    expect(pausedChanges).toEqual([true, false]);
  });

  it('ignores returns while it is still running, and everything after stop', async () => {
    const { step, stop } = await startQr();
    setHidden(true);
    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(step).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(QR_IDLE * 2);
    touch();
    await vi.advanceTimersByTimeAsync(0);
    expect(step).toHaveBeenCalledTimes(1);
  });
});

describe('which screens pause when the person is away', () => {
  const source = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');

  it('the shared state poll goes through pollWhilePresent and has no timer of its own', () => {
    const hook = source('components/data-provider/use-remote-snapshot.ts');
    expect(hook).toMatch(/pollWhilePresent\(/);
    expect(hook).toMatch(/from '@\/lib\/user-activity'/);
    expect(hook).not.toMatch(/setInterval|setTimeout|visibilitychange/);
  });

  it('the attendance QR rotation runs until 90 minutes idle and the display says when it paused', () => {
    const qr = source('components/attendance/use-attendance-qr.ts');
    expect(qr).toMatch(/QR_IDLE_MS = 90 \* 60_000/);
    expect(qr).toMatch(/repeatUntilIdle\(QR_IDLE_MS, rotate,/);
    expect(qr).not.toMatch(/setTimeout\(rotate|isAway|pollWhilePresent/);
    const page = source('app/attendance-display/page.tsx');
    expect(page).toMatch(/paused \? <div role="status"/);
  });
});
