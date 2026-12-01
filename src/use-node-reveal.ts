import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Viewport } from '@xyflow/react';
import { useReactFlow } from '@xyflow/react';
import { canvasNodeSize } from './canvas-layout.ts';
import { projectKnowledgeBundle } from './knowledge-bundle.ts';
import { visibleLayoutGraph } from './use-flow-graph.ts';
import { consumeManualNodeCreation, useStore } from './store.ts';
import { awaitViewportOperation, enqueueViewportTransition, nextAnimationFrame } from './viewport-transitions.ts';

export function useNodeReveal(
  initialViewport: Viewport | null,
  conversationRootIds: readonly string[],
  canvasHostRef: RefObject<HTMLDivElement | null>,
): void {
  const nodes = useStore(state => state.nodes);
  const { fitView, getViewport, setViewport } = useReactFlow();
  const previousNodeIds = useRef<Set<string>>(new Set());
  const nodeIdsKey = nodes.map(node => node.id).join('|');

  useEffect(() => {
    const current = useStore.getState();
    const { nodes: currentNodes, edges: currentEdges } = current;
    const initialLoad = previousNodeIds.current.size === 0;
    const initialFitAll = initialLoad && currentNodes.length > 1;
    const addedNodes = currentNodes.filter(node => !previousNodeIds.current.has(node.id));
    let manualAddition = false;
    for (const node of addedNodes) manualAddition = consumeManualNodeCreation(node.id) || manualAddition;
    previousNodeIds.current = new Set(currentNodes.map(node => node.id));
    if (!addedNodes.length || current.knowledgeFocusId || (initialLoad && initialViewport)) return;
    if (!initialFitAll && manualAddition) return;
    const latest = addedNodes[addedNodes.length - 1];
    if (!latest) return;
    const sessionAtRequest = current.session.id;
    const pinnedAtRequest = current.pinnedNodeId;
    const projected = projectKnowledgeBundle(currentNodes, currentEdges, current.session, pinnedAtRequest);
    const layoutNodes = visibleLayoutGraph(projected.nodes, projected.edges, pinnedAtRequest, conversationRootIds).nodes;
    const latestLayout = layoutNodes.find(node => node.id === latest.id)
      ?? layoutNodes.find(node => node.data.threadMessageIds?.includes(latest.id));
    if (pinnedAtRequest && (!latestLayout || latestLayout.id === pinnedAtRequest
      || latestLayout.data.threadRootId === pinnedAtRequest)) return;
    const positionedLatest = latestLayout ?? latest;
    const focusIds = new Set([positionedLatest.id]);
    const parentEdge = currentEdges.find(edge => edge.target === latest.id);
    if (parentEdge) {
      focusIds.add(parentEdge.source);
      const question = currentNodes.find(node => node.id === parentEdge.source);
      if (latest.data.role === 'assistant') {
        for (const edge of currentEdges.filter(item => item.source === parentEdge.source)) {
          if (currentNodes.find(node => node.id === edge.target)?.data.role === 'assistant') focusIds.add(edge.target);
        }
      }
      if (latest.data.role === 'assistant' && question?.data.nodeType === 'question') {
        const sourceEdge = currentEdges.find(edge => edge.target === question.id);
        if (sourceEdge) focusIds.add(sourceEdge.source);
      }
    }
    const mappedFocusIds = new Set(Array.from(focusIds, id => layoutNodes.find(node => node.id === id)
      ?? layoutNodes.find(node => node.data.threadMessageIds?.includes(id))).filter(node => node).map(node => node!.id));
    const focusNodes = (initialFitAll ? layoutNodes.map(node => ({ id: node.id })) : Array.from(mappedFocusIds, id => ({ id })));
    if (!focusNodes.length) return;
    void enqueueViewportTransition(sessionAtRequest, async () => {
      await nextAnimationFrame();
      const latestState = useStore.getState();
      if (latestState.session.id !== sessionAtRequest || latestState.pinnedNodeId !== pinnedAtRequest) return;
      const hostBounds = canvasHostRef.current?.getBoundingClientRect();
      if (!initialFitAll && hostBounds) {
        const viewport = getViewport();
        const size = canvasNodeSize(positionedLatest);
        const left = hostBounds.left + viewport.x + positionedLatest.position.x * viewport.zoom;
        const top = hostBounds.top + viewport.y + positionedLatest.position.y * viewport.zoom;
        const right = left + size.width * viewport.zoom;
        const bottom = top + size.height * viewport.zoom;
        const margin = 24;
        if (pinnedAtRequest) {
          const panelRight = (latestState.pinnedPanelWidth ?? 0) + margin;
          const minLeft = Math.max(hostBounds.left + margin, panelRight);
          const minTop = hostBounds.top + margin;
          const maxLeft = Math.max(minLeft, hostBounds.right - margin - size.width * viewport.zoom);
          const maxTop = Math.max(minTop, hostBounds.bottom - margin - size.height * viewport.zoom);
          const dx = Math.min(Math.max(left, minLeft), maxLeft) - left;
          const dy = Math.min(Math.max(top, minTop), maxTop) - top;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
            await awaitViewportOperation(sessionAtRequest,
              setViewport({ ...viewport, x: viewport.x + dx, y: viewport.y + dy }, { duration: 250 }));
          }
          return;
        }
        if (left >= hostBounds.left + margin && top >= hostBounds.top + margin
          && right <= hostBounds.right - margin && bottom <= hostBounds.bottom - margin) return;
      }
      await awaitViewportOperation(sessionAtRequest, fitView({
        nodes: focusNodes,
        padding: 0.12,
        duration: 250,
        maxZoom: 1,
      }));
    });
  }, [nodeIdsKey, fitView, getViewport, setViewport, initialViewport, conversationRootIds, canvasHostRef]);
}
