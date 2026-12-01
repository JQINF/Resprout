import type { Viewport } from '@xyflow/react';

const VIEWPORT_STORAGE_PREFIX = 'resprout.canvas-viewport.v1.';

export function readCanvasViewport(sessionId: string): Viewport | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`${VIEWPORT_STORAGE_PREFIX}${sessionId}`) ?? 'null');
    if (typeof value !== 'object' || value === null
      || !('x' in value) || typeof value.x !== 'number' || !Number.isFinite(value.x)
      || !('y' in value) || typeof value.y !== 'number' || !Number.isFinite(value.y)
      || !('zoom' in value) || typeof value.zoom !== 'number' || !Number.isFinite(value.zoom)) return null;
    return { x: value.x, y: value.y, zoom: Math.max(0.2, Math.min(2, value.zoom)) };
  } catch {
    return null;
  }
}

export function saveCanvasViewport(sessionId: string, viewport: Viewport): void {
  try {
    localStorage.setItem(`${VIEWPORT_STORAGE_PREFIX}${sessionId}`, JSON.stringify(viewport));
  } catch {}
}

const viewportTransitions = new Map<string, Promise<void>>();

export function enqueueViewportTransition(sessionId: string, transition: () => Promise<unknown> | unknown): Promise<void> {
  const previous = viewportTransitions.get(sessionId) ?? Promise.resolve();
  const queued = previous
    .catch(() => {})
    .then(() => transition())
    .then(() => undefined, () => undefined);
  viewportTransitions.set(sessionId, queued);
  void queued.then(() => {
    if (viewportTransitions.get(sessionId) === queued) viewportTransitions.delete(sessionId);
  });
  return queued;
}

export async function waitForViewportIdle(sessionId: string): Promise<void> {
  for (;;) {
    const pending = viewportTransitions.get(sessionId);
    if (!pending) return;
    await pending.catch(() => {});
    if (viewportTransitions.get(sessionId) === pending) return;
  }
}

type ViewportSettle = { finish: () => void; target?: Viewport };
const viewportSettles = new Map<string, Set<ViewportSettle>>();

export function awaitViewportOperation(sessionId: string, operation: Promise<unknown>, target?: Viewport): Promise<void> {
  return new Promise(resolve => {
    let done = false;
    const settle: ViewportSettle = {
      finish: () => {
        if (done) return;
        done = true;
        const settles = viewportSettles.get(sessionId);
        settles?.delete(settle);
        if (settles && !settles.size) viewportSettles.delete(sessionId);
        resolve();
      },
      target,
    };
    const settles = viewportSettles.get(sessionId) ?? new Set<ViewportSettle>();
    settles.add(settle);
    viewportSettles.set(sessionId, settles);
    void operation.then(settle.finish, settle.finish);
  });
}

export function settleViewportOperations(sessionId: string, actual?: Viewport): void {
  const settles = viewportSettles.get(sessionId);
  if (!settles) return;
  for (const settle of [...settles]) {
    if (actual && settle.target && (Math.abs(settle.target.x - actual.x) >= 0.01
      || Math.abs(settle.target.y - actual.y) >= 0.01
      || Math.abs(settle.target.zoom - actual.zoom) >= 0.0001)) continue;
    settle.finish();
  }
}

export function nextAnimationFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}
