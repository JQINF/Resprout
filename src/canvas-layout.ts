import type { Viewport, XYPosition } from '@xyflow/react';
import { visibleLayoutGraph } from './visible-layout-graph.ts';
import { conversationThreadId } from './conversation-thread.ts';
import { positionKnowledgeResults, projectKnowledgeBundle } from './knowledge-bundle.ts';
import { placementNodeDimensions } from './node-placement.ts';
import { tidyLayout } from './tidy-layout.ts';
import { DEFAULT_ANSWER_SIZE, DEFAULT_INTERACTIVE_SIZE, DEFAULT_MULTI_INTERACTIVE_SIZE, DEFAULT_MULTI_MODEL_SIZE, multiModelGenerationKind } from './session.ts';
import type { ConversationEdge, ConversationNode as ConversationFlowNode } from './session.ts';
import type { CanvasSnapshotState } from './store.ts';

export type CanvasLayoutState = Pick<CanvasSnapshotState,
  'nodes' | 'edges' | 'session' | 'conversationRootIds' | 'pinnedRestore'>;

type PinnedRestoreEntry = NonNullable<CanvasLayoutState['pinnedRestore']>['nodes'][number];
type SizedNode = Pick<ConversationFlowNode, 'data' | 'measured' | 'style'>;

export function canvasNodeSize(node: SizedNode): { width: number; height: number } {
  const fallback = node.data.role === 'interactive' ? DEFAULT_INTERACTIVE_SIZE
    : node.data.role === 'assistant' ? DEFAULT_ANSWER_SIZE
      : node.data.nodeType === 'multi' ? (multiModelGenerationKind(node.data) === 'interactive' ? DEFAULT_MULTI_INTERACTIVE_SIZE : DEFAULT_MULTI_MODEL_SIZE) : { width: 280, height: 120 };
  return placementNodeDimensions(node, fallback);
}

export function isPinnedLayoutNode(node: ConversationFlowNode, pinnedId: string | null): boolean {
  return Boolean(pinnedId && (node.id === pinnedId || node.id === conversationThreadId(pinnedId)));
}

function restoreEntry(state: Pick<CanvasLayoutState, 'pinnedRestore'>, id: string | null): PinnedRestoreEntry | undefined {
  return id ? state.pinnedRestore?.nodes.find(node => node.id === id) : undefined;
}

export function prepareCanvasLayout(state: CanvasLayoutState, pinnedId: string | null, restoreId: string | null = pinnedId) {
  const saved = restoreEntry(state, restoreId);
  const normalizedNodes = saved
    ? state.nodes.map((node): ConversationFlowNode => node.id === saved.id ? {
      ...node,
      position: { x: saved.x, y: saved.y },
      style: { ...node.style, width: saved.width, height: saved.height },
      measured: { width: saved.width, height: saved.height },
    } : node)
    : state.nodes;
  const projected = projectKnowledgeBundle(normalizedNodes, state.edges, state.session, pinnedId);
  const graph = visibleLayoutGraph(projected.nodes, projected.edges, pinnedId, state.conversationRootIds);
  return {
    normalizedNodes,
    graph,
    graphNodes: graph.nodes.filter(node => node.type !== 'knowledge-bundle'),
    graphEdges: graph.edges.filter(edge => !edge.data.knowledgeLink),
  };
}

export function tidyCanvasLayout(
  state: CanvasLayoutState,
  pinnedId: string | null,
  prepared: ReturnType<typeof prepareCanvasLayout> = prepareCanvasLayout(state, pinnedId),
  anchorId: string | null = pinnedId,
  focus: LayoutFocus | null = null,
) {
  const { normalizedNodes, graph, graphNodes, graphEdges } = prepared;
  const bundle = graph.nodes.find(node => node.type === 'knowledge-bundle');
  const results = graphNodes.filter(node => node.data.knowledgeGroupId);
  const originals = graphNodes.filter(node => !node.data.knowledgeGroupId);
  const tidied = bundle && state.session.knowledgeGroups
    ? positionKnowledgeResults([
      ...(bundle.data.knowledgeBundle?.collapsed ? normalizedNodes.filter(node => !node.data.knowledgeGroupId) : tidyLayout(originals, graphEdges)),
      ...tidyLayout(results, graphEdges),
    ], state.session.knowledgeGroups, state.session.knowledgeBundleNodeIds)
    : tidyLayout(graphNodes, graphEdges);
  const byId = new Map(tidied.map(node => [node.id, node]));
  const resolveLayoutNode = (id: string) => byId.get(id) ?? byId.get(conversationThreadId(id))
    ?? tidied.find(node => node.data.threadMessageIds?.includes(id));
  const savedAnchor = restoreEntry(state, anchorId);
  const tidyAnchor = anchorId ? resolveLayoutNode(anchorId) : undefined;
  let offset = savedAnchor && tidyAnchor
    ? { x: savedAnchor.x - tidyAnchor.position.x, y: savedAnchor.y - tidyAnchor.position.y }
    : { x: 0, y: 0 };
  let focusBounds: CanvasBounds | null = null;
  if (focus) {
    const tidiedFocusNodes = focus.nodeIds.map(resolveLayoutNode).filter(node => node !== undefined);
    const tidiedFocusBounds = canvasNodesBounds(tidiedFocusNodes);
    if (tidiedFocusBounds) {
      offset = {
        x: focus.bounds.x + focus.bounds.width / 2 - tidiedFocusBounds.x - tidiedFocusBounds.width / 2,
        y: focus.bounds.y + focus.bounds.height / 2 - tidiedFocusBounds.y - tidiedFocusBounds.height / 2,
      };
      focusBounds = {
        ...tidiedFocusBounds,
        x: tidiedFocusBounds.x + offset.x,
        y: tidiedFocusBounds.y + offset.y,
      };
    }
  }
  const baseNodes = pinnedId ? state.nodes : normalizedNodes;
  const positionedNodes = baseNodes.map((node): ConversationFlowNode => {
    if (pinnedId && node.id === pinnedId) return node;
    const positioned = byId.get(node.id) ?? byId.get(conversationThreadId(node.id));
    if (!positioned) return node;
    return {
      ...node,
      position: { x: positioned.position.x + offset.x, y: positioned.position.y + offset.y },
    };
  });
  return {
    ...prepared,
    nodes: positionedNodes,
    focusNodes: graph.nodes.filter(node => !isPinnedLayoutNode(node, pinnedId)),
    focusBounds,
  };
}

export function restorePinnedCanvas(state: CanvasLayoutState, pinnedId: string | null) {
  const restore = state.pinnedRestore;
  if (!restore) return null;
  const anchorId = pinnedId ?? restore.pinnedId;
  if (!anchorId) return null;
  const tidied = tidyCanvasLayout(state, null, prepareCanvasLayout(state, null, anchorId), anchorId);
  const anchorNode = tidied.nodes.find(node => node.id === anchorId);
  const anchor = anchorNode
    ? { id: anchorId, position: anchorNode.position, ...canvasNodeSize(anchorNode) }
    : null;
  return { nodes: tidied.nodes, anchor };
}

export function normalizedCanvasNodes(state: CanvasSnapshotState): ConversationFlowNode[] {
  if (!state.pinnedRestore) return state.nodes;
  return restorePinnedCanvas(state, state.pinnedRestore.pinnedId)?.nodes ?? state.nodes;
}

function centeredViewport(
  anchor: { position: XYPosition; width: number; height: number },
  zoom: number,
  bounds: { width: number; height: number },
): Viewport {
  return {
    x: bounds.width / 2 - (anchor.position.x + anchor.width / 2) * zoom,
    y: bounds.height / 2 - (anchor.position.y + anchor.height / 2) * zoom,
    zoom,
  };
}

export function pinnedExitViewport(
  state: Pick<CanvasLayoutState, 'nodes' | 'pinnedRestore'> & { pinnedNodeId: string | null },
  bounds: { width: number; height: number } | null,
): Viewport | null {
  const restore = state.pinnedRestore;
  const anchorId = restore?.pinnedId ?? state.pinnedNodeId;
  const saved = restoreEntry({ pinnedRestore: restore }, anchorId);
  if (!restore || !saved || !bounds || !state.nodes.some(node => node.id === saved.id)) return null;
  return centeredViewport(
    { position: { x: saved.x, y: saved.y }, width: saved.width, height: saved.height },
    restore.viewport.zoom,
    bounds,
  );
}


export interface CanvasBounds { x: number; y: number; width: number; height: number }
export interface LayoutFocus { nodeIds: readonly string[]; bounds: CanvasBounds }

export function canvasNodesBounds(nodes: readonly ConversationFlowNode[]): CanvasBounds | null {
  if (!nodes.length) return null;
  const boxes = nodes.map(node => ({ x: node.position.x, y: node.position.y, ...canvasNodeSize(node) }));
  const minX = Math.min(...boxes.map(box => box.x));
  const minY = Math.min(...boxes.map(box => box.y));
  const maxX = Math.max(...boxes.map(box => box.x + box.width));
  const maxY = Math.max(...boxes.map(box => box.y + box.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function viewportForFocus(
  bounds: CanvasBounds,
  zoom: number,
  host: { width: number; height: number },
  leftInset = 0,
): Viewport {
  return {
    x: leftInset + (host.width - leftInset) / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: host.height / 2 - (bounds.y + bounds.height / 2) * zoom,
    zoom,
  };
}

export function chooseLayoutFocus(
  graph: { nodes: ConversationFlowNode[]; edges: ConversationEdge[] },
  viewport: Viewport,
  host: { left: number; top: number; width: number; height: number },
  pinnedId: string | null,
  pinnedPanelWidth: number | null,
): LayoutFocus | null {
  const leftInset = pinnedId ? pinnedPanelWidth ?? 0 : 0;
  const available = {
    left: host.left + leftInset,
    top: host.top,
    right: host.left + host.width,
    bottom: host.top + host.height,
  };
  const center = {
    x: available.left + (available.right - available.left) / 2,
    y: available.top + (available.bottom - available.top) / 2,
  };
  const graphNodes = graph.nodes.filter(node => node.type !== 'knowledge-bundle' && !isPinnedLayoutNode(node, pinnedId));
  const selected = graphNodes.filter(node => node.selected);
  if (selected.length) {
    const bounds = canvasNodesBounds(selected);
    return bounds ? { nodeIds: selected.map(node => node.id), bounds } : null;
  }
  const visible = graphNodes.filter(node => {
    const size = canvasNodeSize(node);
    const left = host.left + viewport.x + node.position.x * viewport.zoom;
    const top = host.top + viewport.y + node.position.y * viewport.zoom;
    return left < available.right && left + size.width * viewport.zoom > available.left
      && top < available.bottom && top + size.height * viewport.zoom > available.top;
  });
  if (!visible.length) return null;
  const visibleIds = new Set(visible.map(node => node.id));
  const indexById = new Map(visible.map((node, index) => [node.id, index]));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!visibleIds.has(edge.source) || !visibleIds.has(edge.target)) continue;
    if (!parentOf.has(edge.target)) parentOf.set(edge.target, edge.source);
    const children = childrenOf.get(edge.source) ?? [];
    children.push(edge.target);
    childrenOf.set(edge.source, children);
  }
  const candidates: LayoutFocus[] = [];
  for (const seed of visible) {
    const parentId = parentOf.get(seed.id);
    const children = (childrenOf.get(seed.id) ?? []).sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
    const addCandidate = (nodeIds: string[]) => {
      const ids = [...new Set(nodeIds)];
      const bounds = canvasNodesBounds(ids.map(id => visible.find(node => node.id === id)).filter(node => node !== undefined));
      if (bounds) candidates.push({ nodeIds: ids, bounds });
    };
    addCandidate([seed.id]);
    if (parentId) {
      addCandidate([parentId, seed.id]);
      if (children.length) addCandidate([parentId, seed.id, children[0]!]);
      else {
        const sibling = (childrenOf.get(parentId) ?? []).filter(id => id !== seed.id)[0];
        if (sibling) addCandidate([parentId, seed.id, sibling]);
      }
    } else if (children.length) {
      addCandidate([seed.id, children[0]!]);
      if (children.length > 1) addCandidate([seed.id, children[0]!, children[1]!]);
    }
  }
  const scored = candidates.map(focus => {
    const bounds = focus.bounds;
    const point = {
      x: host.left + viewport.x + (bounds.x + bounds.width / 2) * viewport.zoom,
      y: host.top + viewport.y + (bounds.y + bounds.height / 2) * viewport.zoom,
    };
    const index = Math.min(...focus.nodeIds.map(id => indexById.get(id) ?? 0));
    return { focus, distance: Math.hypot(point.x - center.x, point.y - center.y), index };
  });
  scored.sort((a, b) => a.distance - b.distance
    || b.focus.nodeIds.length - a.focus.nodeIds.length || a.index - b.index);
  return scored[0]?.focus ?? null;
}
