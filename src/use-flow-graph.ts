import { useMemo, useRef } from 'react';
import { Position } from '@xyflow/react';
import { DEFAULT_ANSWER_SIZE, DEFAULT_INTERACTIVE_SIZE, DEFAULT_MULTI_INTERACTIVE_SIZE, DEFAULT_MULTI_MODEL_SIZE, multiModelGenerationKind } from './session.ts';
import type { ConversationEdge, ConversationNode } from './session.ts';
import { buildConversationThreads, conversationThreadRootId } from './conversation-thread.ts';
import { useStore } from './store.ts';

type FlowNodeCache = {
  source: ConversationNode;
  zIndex: number;
  docked: boolean;
  value: ConversationNode;
};

type FlowEdgeCache = {
  sourceEdge: ConversationEdge;
  source: string;
  target: string;
  zIndex: number;
  checkpoint: boolean;
  anchor: ConversationEdge['data']['anchor'];
  highlightId: string | null | undefined;
  value: ConversationEdge;
};

function nodeSize(node: ConversationNode): { width: number; height: number } {
  const fallback = node.data.role === 'interactive' ? DEFAULT_INTERACTIVE_SIZE
    : node.data.role === 'assistant' ? DEFAULT_ANSWER_SIZE
      : node.data.nodeType === 'multi' ? (multiModelGenerationKind(node.data) === 'interactive' ? DEFAULT_MULTI_INTERACTIVE_SIZE : DEFAULT_MULTI_MODEL_SIZE) : { width: 280, height: 120 };
  return {
    width: node.measured?.width ?? (typeof node.style?.width === 'number' ? node.style.width : fallback.width),
    height: node.measured?.height ?? (typeof node.style?.height === 'number' ? node.style.height : fallback.height),
  };
}

function nodeHandles(node: ConversationNode, docked: boolean): ConversationNode['handles'] {
  const { width, height } = nodeSize(node);
  if (docked) {
    return [
      { id: null, type: 'target', position: Position.Right, x: width - 6, y: height / 2 - 6, width: 12, height: 12 },
      { id: 'right', type: 'source', position: Position.Right, x: width - 6, y: height / 2 - 6, width: 12, height: 12 },
      ...(node.data.role === 'assistant'
        ? [{ id: 'left', type: 'source' as const, position: Position.Right, x: width - 6, y: height * 0.75 - 6, width: 12, height: 12 }]
        : []),
    ];
  }
  return [
    { id: null, type: 'target', position: Position.Left, x: -6, y: height / 2 - 6, width: 12, height: 12 },
    { id: 'right', type: 'source', position: Position.Right, x: width - 6, y: height / 2 - 6, width: 12, height: 12 },
    ...(node.data.role === 'assistant'
      ? [{ id: 'left', type: 'source' as const, position: Position.Left, x: -6, y: height * 0.75 - 6, width: 12, height: 12 }]
      : []),
  ];
}

function answeredQuestionIds(nodes: ConversationNode[], edges: ConversationEdge[]): Set<string> {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  return new Set(edges
    .filter(edge => nodeById.get(edge.source)?.data.nodeType === 'question' && nodeById.get(edge.target)?.data.role === 'assistant')
    .map(edge => edge.source));
}

function pinnedSubtreeIds(nodes: ConversationNode[], edges: ConversationEdge[], pinnedId: string): Set<string> {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const incomingByTarget = new Map(edges.map(edge => [edge.target, edge]));
  const answered = answeredQuestionIds(nodes, edges);
  const virtualSource = (edge: ConversationEdge): string | null => {
    if (answered.has(edge.source) && nodeById.get(edge.target)?.data.role === 'assistant') {
      return incomingByTarget.get(edge.source)?.source ?? null;
    }
    return edge.source;
  };
  const visible = new Set([pinnedId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const edge of edges) {
      if (visible.has(edge.target)) continue;
      const source = virtualSource(edge);
      if (source !== null && visible.has(source)) {
        visible.add(edge.target);
        grew = true;
      }
    }
  }
  return visible;
}

export function visibleLayoutGraph(
  nodes: ConversationNode[],
  edges: ConversationEdge[],
  pinnedId: string | null = null,
  conversationRootIds: readonly string[] = [],
): { nodes: ConversationNode[]; edges: ConversationEdge[] } {
  if (pinnedId) {
    const visible = pinnedSubtreeIds(nodes, edges, pinnedId);
    nodes = nodes.filter(node => visible.has(node.id));
    edges = edges.filter(edge => visible.has(edge.target));
  }
  const threads = buildConversationThreads(nodes, edges, conversationRootIds);
  const threadByMember = new Map<string, (typeof threads)[number]>();
  for (const thread of threads) {
    for (const id of thread.messageIds) threadByMember.set(id, thread);
  }
  const checkpoints = answeredQuestionIds(nodes, edges);
  const incomingByTarget = new Map(edges.map(edge => [edge.target, edge]));
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const threadByRoot = new Map(threads.map(thread => [thread.rootId, thread]));
  const visibleNodes = nodes.flatMap(node => {
    if (checkpoints.has(node.id)) return [];
    const thread = threadByRoot.get(node.id);
    if (thread) return [thread.node];
    if (threadByMember.has(node.id)) return [];
    return [node];
  });
  const visibleEdges = edges.flatMap((edge): ConversationEdge[] => {
    if (checkpoints.has(edge.target)) return [];
    let source = edge.source;
    let target = edge.target;
    let data = edge.data;
    if (checkpoints.has(edge.source) && nodeById.get(edge.target)?.data.role === 'assistant') {
      const incoming = incomingByTarget.get(edge.source);
      if (!incoming) return [];
      source = incoming.source;
      data = {
        ...data,
        checkpoint: true,
        anchor: incoming.data?.anchor ?? data?.anchor,
        highlightId: incoming.data?.highlightId ?? data?.highlightId,
      };
    }
    const sourceThread = threadByMember.get(source);
    const targetThread = threadByMember.get(target);
    if (sourceThread && sourceThread === targetThread) return [];
    if (sourceThread) {
      data = { ...data, threadRootId: sourceThread.rootId, sourceMessageId: source };
      source = sourceThread.id;
    }
    if (targetThread) target = targetThread.id;
    if (source === target) return [];
    return [{ ...edge, source, target, data }];
  });
  return { nodes: visibleNodes, edges: visibleEdges };
}

export function useFlowGraph(nodes: ConversationNode[], edges: ConversationEdge[]): {
  flowNodes: ConversationNode[];
  flowEdges: ConversationEdge[];
} {
  const nodeCache = useRef(new Map<string, FlowNodeCache>());
  const edgeCache = useRef(new Map<string, FlowEdgeCache>());
  const pinnedNodeId = useStore(state => state.pinnedNodeId);
  const conversationRootIds = useStore(state => state.conversationRootIds);

  return useMemo(() => {
    const graph = visibleLayoutGraph(nodes, edges, pinnedNodeId, conversationRootIds);
    const nodeLayers = new Map<string, number>();
    const nextNodeCache = new Map<string, FlowNodeCache>();
    const flowNodes = graph.nodes.map((node, index) => {
      const zIndex = 2 * (index + 1 + (node.selected ? graph.nodes.length : 0));
      nodeLayers.set(node.id, zIndex);
      const docked = node.id === pinnedNodeId || node.data.threadRootId === pinnedNodeId;
      const previous = nodeCache.current.get(node.id);
      const cached = node.type !== 'thread' && previous?.source === node && previous.zIndex === zIndex && previous.docked === docked ? previous : null;
      const value = cached?.value ?? {
        ...node,
        handles: node.handles ?? nodeHandles(node, docked),
        draggable: !docked,
        dragHandle: '.node-drag-edge, .question-collapsed-mark',
        zIndex,
      };
      nextNodeCache.set(node.id, cached ?? { source: node, zIndex, docked, value });
      return value;
    });
    const nextEdgeCache = new Map<string, FlowEdgeCache>();
    const flowEdges = graph.edges.flatMap(edge => {
      if (pinnedNodeId && (edge.target === pinnedNodeId || conversationThreadRootId(edge.target) === pinnedNodeId)) return [];
      const sourceLayer = nodeLayers.get(edge.source) ?? 2;
      const targetLayer = nodeLayers.get(edge.target) ?? 2;
      const zIndex = Math.max(0, Math.max(sourceLayer, targetLayer) - 1);
      const checkpoint = Boolean(edge.data?.checkpoint);
      const anchor = edge.data?.anchor;
      const highlightId = edge.data?.highlightId;
      const previous = edgeCache.current.get(edge.id);
      const cached = previous?.sourceEdge === edge
        && previous.source === edge.source
        && previous.target === edge.target
        && previous.zIndex === zIndex
        && previous.checkpoint === checkpoint
        && previous.anchor === anchor
        && previous.highlightId === highlightId
        ? previous
        : null;
      const value = cached?.value ?? {
        ...edge,
        zIndex,
        data: { ...edge.data, renderLayer: zIndex },
      };
      nextEdgeCache.set(edge.id, cached ?? {
        sourceEdge: edge, source: edge.source, target: edge.target, zIndex, checkpoint, anchor, highlightId, value,
      });
      return [value];
    });
    nodeCache.current = nextNodeCache;
    edgeCache.current = nextEdgeCache;
    return { flowNodes, flowEdges };
  }, [nodes, edges, pinnedNodeId, conversationRootIds]);
}
