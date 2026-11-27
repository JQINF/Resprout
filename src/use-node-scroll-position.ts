import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { useStore } from './store.ts';

type NodeScrollPosition = { top: number; left: number };

function readPosition(key: string): NodeScrollPosition | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    if (!('top' in value) || !('left' in value)) return null;
    const { top, left } = value;
    if (typeof top !== 'number' || !Number.isFinite(top) || typeof left !== 'number' || !Number.isFinite(left)) return null;
    return { top: Math.max(0, top), left: Math.max(0, left) };
  } catch {
    return null;
  }
}

function writePosition(key: string, position: NodeScrollPosition): void {
  try {
    localStorage.setItem(key, JSON.stringify(position));
  } catch {}
}

export function useNodeScrollPosition(
  id: string,
  ref: RefObject<HTMLElement | null>,
  enabled = true,
  restoreKey: unknown = null,
): void {
  const sessionId = useStore(state => state.session.id);
  const storageKey = `resprout.node-scroll.v1.${sessionId}.${id}`;

  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    let saved = readPosition(storageKey);
    let restored = saved === null;
    let frame: number | null = null;
    let ignoreScroll = false;

    const restore = () => {
      if (restored || !saved) return;
      if (element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth) return;
      restored = true;
      ignoreScroll = true;
      element.scrollTop = saved.top;
      element.scrollLeft = saved.left;
      frame = requestAnimationFrame(() => {
        frame = null;
        ignoreScroll = false;
      });
    };
    const onScroll = () => {
      if (ignoreScroll) return;
      restored = true;
      saved = { top: element.scrollTop, left: element.scrollLeft };
      writePosition(storageKey, saved);
    };

    restore();
    const observer = new ResizeObserver(restore);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
      if (restored) writePosition(storageKey, { top: element.scrollTop, left: element.scrollLeft });
    };
  }, [enabled, ref, restoreKey, storageKey]);
}
