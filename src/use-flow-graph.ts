import { useMemo, useRef } from 'react';
import { Position } from '@xyflow/react';
import { DEFAULT_ANSWER_SIZE, DEFAULT_INTERACTIVE_SIZE, DEFAULT_MULTI_INTERACTIVE_SIZE, DEFAULT_MULTI_MODEL_SIZE, multiModelGenerationKind } from './session.ts';
import type { ConversationEdge, ConversationNode } from './session.ts';
import { conversationThreadRootId } from './conversation-thread.ts';
import { visibleLayoutGraph } from './visible-layout-graph.ts';
export { visibleLayoutGraph };
import { useStore } from './store.ts';
import { KNOWLEDGE_BUNDLE_HEIGHT } from './knowledge-bundle.ts';
import { placementNodeDimensions } from './node-placement.ts';

type FlowNodeCache = {
  source: ConversationNode;
  zIndex: number;
  docked: boolean;
  active: boolean;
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
  return placementNodeDimensions(node, fallback);
}

function nodeHandles(node: ConversationNode, docked: boolean): ConversationNode['handles'] {
  const { width, height } = nodeSize(node);
  if (node.type === 'knowledge-bundle') {
    return [{ id: 'right', type: 'source', position: Position.Right, x: width - 6, y: KNOWLEDGE_BUNDLE_HEIGHT / 2 - 6, width: 12, height: 12 }];
  }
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

export function useFlowGraph(nodes: ConversationNode[], edges: ConversationEdge[]): {
  flowNodes: ConversationNode[];
  flowEdges: ConversationEdge[];
} {
  const nodeCache = useRef(new Map<string, FlowNodeCache>());
  const edgeCache = useRef(new Map<string, FlowEdgeCache>());
  const pinnedNodeId = useStore(state => state.pinnedNodeId);
  const activeNodeId = useStore(state => state.activeNodeId);
  const conversationRootIds = useStore(state => state.conversationRootIds);

  return useMemo(() => {
    const graph = visibleLayoutGraph(nodes, edges, pinnedNodeId, conversationRootIds);
    const nodeLayers = new Map<string, number>();
    const nextNodeCache = new Map<string, FlowNodeCache>();
    const flowNodes = graph.nodes.map((node, index) => {
      const zIndex = node.type === 'knowledge-bundle' ? 4 * graph.nodes.length + 2 : 2 * (index + 1 + (node.selected ? graph.nodes.length : 0));
      nodeLayers.set(node.id, zIndex);
      const docked = node.id === pinnedNodeId || node.data.threadRootId === pinnedNodeId;
      const active = node.id === activeNodeId;
      const previous = nodeCache.current.get(node.id);
      const cached = node.type !== 'thread' && previous?.source === node && previous.zIndex === zIndex && previous.docked === docked && previous.active === active ? previous : null;
      const value = cached?.value ?? {
        ...node,
        handles: node.handles ?? nodeHandles(node, docked),
        draggable: !docked && (node.draggable ?? true),
        deletable: node.data.knowledgeGroupId && node.data.knowledgeSources?.length ? false : node.deletable,
        dragHandle: node.dragHandle ?? '.node-drag-edge, .question-collapsed-mark',
        className: active ? `${node.className ?? ''} is-active`.trim() : node.className,
        zIndex,
      };
      nextNodeCache.set(node.id, cached ?? { source: node, zIndex, docked, active, value });
      return value;
    });
    const nextEdgeCache = new Map<string, FlowEdgeCache>();
    const flowEdges = graph.edges.flatMap(edge => {
      if (pinnedNodeId && (edge.target === pinnedNodeId || conversationThreadRootId(edge.target) === pinnedNodeId)) return [];
      const sourceLayer = edge.data.knowledgeLink ? 0 : nodeLayers.get(edge.source) ?? 2;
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
  }, [nodes, edges, pinnedNodeId, activeNodeId, conversationRootIds]);
}
