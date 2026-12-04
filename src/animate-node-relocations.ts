import type { XYPosition } from '@xyflow/react';
import type { IdentifiedPlacementNode } from './node-placement.ts';

interface AnimatedPositionNode extends IdentifiedPlacementNode {
  dragging?: boolean;
  resizing?: boolean;
}

const relocationAnimations = new WeakMap<HTMLElement, Animation>();

export function animateNodeRelocations(relocations: ReadonlyMap<string, XYPosition>): void {
  if (!relocations.size || typeof window === 'undefined' || typeof document === 'undefined'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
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
export function animateNodePositionChanges(
  previousNodes: readonly AnimatedPositionNode[],
  nextNodes: readonly AnimatedPositionNode[],
  excludedIds?: ReadonlySet<string>,
): void {
  if (previousNodes === nextNodes) return;
  const previousById = new Map(previousNodes.map(node => [node.id, node]));
  const relocations = new Map<string, XYPosition>();
  for (const node of nextNodes) {
    const previous = previousById.get(node.id);
    if (!previous || excludedIds?.has(node.id)) continue;
    if (previous.position.x === node.position.x && previous.position.y === node.position.y) continue;
    if (previous.dragging || node.dragging || previous.resizing || node.resizing) continue;
    relocations.set(node.id, node.position);
  }
  animateNodeRelocations(relocations);
}
