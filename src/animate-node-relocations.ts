import type { XYPosition } from '@xyflow/react';

const relocationAnimations = new WeakMap<HTMLElement, Animation>();

export function animateNodeRelocations(relocations: ReadonlyMap<string, XYPosition>): void {
  if (!relocations.size || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const items: { element: HTMLElement; from: string }[] = [];
  for (const id of relocations.keys()) {
    const element = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
    if (!element) continue;
    relocationAnimations.get(element)?.cancel();
    const from = getComputedStyle(element).transform;
    if (from !== 'none') items.push({ element, from });
  }
  if (!items.length) return;
  requestAnimationFrame(() => {
    for (const { element, from } of items) {
      if (!element.isConnected) continue;
      const to = element.style.transform;
      if (!to) continue;
      const animation = element.animate([{ transform: from }, { transform: to }], {
        duration: 180,
        easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      });
      relocationAnimations.set(element, animation);
      animation.addEventListener('finish', () => {
        if (relocationAnimations.get(element) === animation) relocationAnimations.delete(element);
      }, { once: true });
    }
  });
}
