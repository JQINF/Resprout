import { useEffect } from 'react';
import type { RefObject } from 'react';

export function useFocusOnVisible(ref: RefObject<HTMLTextAreaElement | null>, active = true): void {
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const focus = (): void => {
      const input = ref.current;
      if (!input) return;
      if (getComputedStyle(input).visibility !== 'visible') {
        frame = requestAnimationFrame(focus);
        return;
      }
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [active, ref]);
}
