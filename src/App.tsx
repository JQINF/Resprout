import { lazy, Suspense, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  ElementType,
  HTMLAttributes,
  ReactNode,
} from 'react';
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  ViewportPortal,
  useNodesInitialized,
  useReactFlow,
} from '@xyflow/react';
import type { EdgeTypes, FitViewOptions, NodeProps, NodeTypes, XYPosition } from '@xyflow/react';
import { createPortal } from 'react-dom';
import ProviderSettings from './Settings.tsx';
import SessionHome from './Home.tsx';
import MultiModelNode from './MultiModelNode.tsx';
import ConversationThreadNode from './ConversationThreadNode.tsx';
import { ModelSettingsContext } from './model-settings-context.ts';
import SelectionFrame from './SelectionFrame.tsx';
import NodeCard from './NodeCard.tsx';
import KnowledgeBundlePreview from './KnowledgeBundlePreview.tsx';
import ImageNode from './ImageNode.tsx';
import PinnedPanel from './PinnedPanel.tsx';
import UpdateNotice from './UpdateNotice.tsx';

import { canvasNodeSize, chooseLayoutFocus, isPinnedLayoutNode, normalizedCanvasNodes, pinnedExitViewport, prepareCanvasLayout, restorePinnedCanvas, tidyCanvasLayout, viewportForFocus } from './canvas-layout.ts';
import { awaitViewportOperation, enqueueViewportTransition, nextAnimationFrame, readCanvasViewport, saveCanvasViewport, settleViewportOperations, waitForViewportIdle } from './viewport-transitions.ts';
import { closestElement } from './dom-utils.ts';
import { ConversationNode } from './ConversationNode.tsx';
import { DockIcon } from './DockIcon.tsx';
import { usePinnedDock } from './use-pinned-dock.ts';
import { useNodeReveal } from './use-node-reveal.ts';
import { useFlowGraph, visibleLayoutGraph } from './use-flow-graph.ts';
import { buildConversationThreads } from './conversation-thread.ts';
import { isKnowledgeBundleOriginal, KNOWLEDGE_BUNDLE_HEIGHT, knowledgeBundleId, projectKnowledgeBundle } from './knowledge-bundle.ts';
import {
  canCreateFollowupFrom,
  createSession,
  exportSessionSnapshot,
  importSession,
} from './session.ts';
import { hasSessionRecord, readSessionRecord, saveSessionSnapshot } from './session-library.ts';
import { exportSessionBackup, importSessionBackup } from './session-backup.ts';
import { buildOutlineForest } from './branch-manager.ts';
import OutlinePanel from './OutlinePanel.tsx';
import { CHAIN_COLORS, chainColorIndex } from './chain-colors.ts';
import type { ChainColor } from './chain-colors.ts';
import { cacheCurrentSession, cachedSession, setCanvasSnapshotNormalizer, useStore } from './store.ts';
import type {
  Anchor,
  ConversationEdge,
  ConversationEdgeData,
  ConversationNode as ConversationFlowNode,
} from './session.ts';

type EdgeData = ConversationEdgeData;

type MarqueeBox = { x1: number; y1: number; x2: number; y2: number };
type MarqueeState = {
  start: Anchor;
  current: Anchor;
  additive: boolean;
  base: Set<string>;
};

type ConnectionMenu = {
  sourceId: string;
  sourceHandle: string | null;
  flowPosition: XYPosition;
  left: number;
  top: number;
};

type CreateNodeMenu = {
  flowPosition: XYPosition;
  left: number;
  top: number;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ARROW_LENGTH = 13;
const ARROW_WIDTH = 11;

function horizontalThreadPath(sx: number, sy: number, tx: number, ty: number): string {
  const dx = tx - sx;
  if (Math.abs(dx) < 1) return `M ${sx},${sy} L ${tx},${ty}`;
  const direction = dx >= 0 ? 1 : -1;
  const offset = Math.max(32, Math.min(180, Math.abs(dx) * 0.45));
  return `M ${sx},${sy} C ${sx + direction * offset},${sy} ${tx - direction * offset},${ty} ${tx},${ty}`;
}

function trimPathWithArrow(rawPath: string): { path: string; arrow: string | null } {
  const match = rawPath.match(/M\s*(-?[\d.]+),(-?[\d.]+)\s*C\s*(-?[\d.]+),(-?[\d.]+)\s*(-?[\d.]+),(-?[\d.]+)\s*(-?[\d.]+),(-?[\d.]+)/);
  if (!match) return { path: rawPath, arrow: null };
  const [sx = 0, sy = 0, c1x = 0, c1y = 0, c2x = 0, c2y = 0, tx = 0, ty = 0] = match.slice(1).map(Number);
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [
      u * u * u * sx + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * tx,
      u * u * u * sy + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ty,
    ];
  };
  let t = 1;
  while (t > 0.02) {
    const [bx, by] = at(t);
    if (Math.hypot(tx - bx, ty - by) >= ARROW_LENGTH) break;
    t -= 0.02;
  }
  const [ex, ey] = at(t);
  const length = Math.hypot(tx - ex, ty - ey) || 1;
  const dx = (tx - ex) / length;
  const dy = (ty - ey) / length;
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const q1x = lerp(sx, c1x);
  const q1y = lerp(sy, c1y);
  const r2x = lerp(c1x, c2x);
  const r2y = lerp(c1y, c2y);
  const q2x = lerp(q1x, r2x);
  const q2y = lerp(q1y, r2y);
  const path = `M ${sx},${sy} C ${q1x},${q1y} ${q2x},${q2y} ${ex},${ey}`;
  const bx = tx - dx * ARROW_LENGTH;
  const by = ty - dy * ARROW_LENGTH;
  const px = -dy * (ARROW_WIDTH / 2);
  const py = dx * (ARROW_WIDTH / 2);
  const arrow = `M ${tx},${ty} L ${bx + px},${by + py} L ${bx - px},${by - py} Z`;
  return { path, arrow };
}

type ThinkingEdgeProps = {
  id: string;
  source: string;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  sourcePosition: Position;
  targetPosition: Position;
  data?: EdgeData;
  selected?: boolean;
};

function ThinkingEdge({ id, source, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: ThinkingEdgeProps) {
  const sourceNode = useStore(state => state.nodes.find(node => node.id === (data?.threadRootId ?? data?.sourceMessageId ?? source)));
  const highlightNode = useStore(state => state.nodes.find(node => node.id === (data?.sourceMessageId ?? source)));
  const edges = useStore(state => state.edges);
  const selfEdge = edges.find(edge => edge.id === id);
  const checkpointNode = useStore(state => data?.checkpoint ? state.nodes.find(node => node.id === selfEdge?.source) : null);
  const isProbe = (selfEdge?.data?.kind ?? data?.kind) === 'probe';
  let chain: ChainColor | null = null;
  if (isProbe) {
    chain = CHAIN_COLORS[chainColorIndex(edges, selfEdge)] ?? null;
  } else {
    const parentEdge = edges.find(edge => edge.target === (selfEdge?.source ?? source));
    if (parentEdge?.data?.kind === 'probe') chain = CHAIN_COLORS[chainColorIndex(edges, parentEdge)] ?? null;
  }
  const pathStyle = chain
    ? { stroke: chain.stroke, ...(isProbe ? { strokeDasharray: '7 5' } : {}) }
    : isProbe
      ? { stroke: '#9db8a4', strokeDasharray: '7 5' }
      : data?.knowledgeLink ? { stroke: '#70967b', strokeWidth: 2 } : undefined;
  const liveAnchor = highlightNode?.data.highlights?.find(highlight => highlight.id === data?.highlightId)?.anchor;
  const anchor = liveAnchor ?? data?.anchor ?? null;
  const startX = anchor && sourceNode ? sourceNode.position.x + anchor.x : sourceX;
  const startY = anchor && sourceNode ? sourceNode.position.y + anchor.y : sourceY;
  const [defaultRawPath, defaultLabelX, defaultLabelY] = getBezierPath({
    sourceX: startX,
    sourceY: startY,
    targetX,
    targetY,
    sourcePosition: anchor && sourceNode ? Position.Right : sourcePosition,
    targetPosition,
  });
  const rawPath = data?.threadRootId ? horizontalThreadPath(startX, startY, targetX, targetY) : defaultRawPath;
  const labelX = data?.threadRootId ? (startX + targetX) / 2 : defaultLabelX;
  const labelY = data?.threadRootId ? (startY + targetY) / 2 : defaultLabelY;
  const { path, arrow } = trimPathWithArrow(rawPath);

  return (
    <>
      <BaseEdge id={id} path={path} className="canvas-edge-hit-path" />
      <ViewportPortal>
        <svg className={`canvas-edge-overlay${selected ? ' selected' : ''}${data?.knowledgeLink ? ' knowledge-link-edge' : ''}`} style={{ zIndex: data?.renderLayer }} aria-hidden="true">
          <BaseEdge path={path} style={pathStyle} interactionWidth={0} />
          {arrow && <path d={arrow} className="edge-arrow" style={chain ? { fill: chain.stroke } : undefined} />}
        </svg>
      </ViewportPortal>
      {checkpointNode && (
        <EdgeLabelRenderer>
          <div
            className="edge-question-anchor"
            style={{ zIndex: data?.renderLayer, transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            <ConversationNode id={checkpointNode.id} data={checkpointNode.data} selected={checkpointNode.selected} checkpoint />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const PDFNode = lazy(() => import('./PDFNode.tsx'));
const InteractiveNode = lazy(() => import('./InteractiveNode.tsx'));

function NodeLoading({ label }: { label: string }) {
  return (
    <div className="conversation-node assistant">
      <div className="node-kind">加载中</div>
      <NodeCard className="assistant"><div className="image-status">{label}</div></NodeCard>
    </div>
  );
}

function PDFNodeLoader(props: NodeProps<ConversationFlowNode>) {
  return <Suspense fallback={<NodeLoading label="正在加载 PDF…" />}><PDFNode {...props} /></Suspense>;
}

function InteractiveNodeLoader(props: NodeProps<ConversationFlowNode>) {
  return <Suspense fallback={<NodeLoading label="正在加载交互解释…" />}><InteractiveNode {...props} /></Suspense>;
}

const OpenKnowledgeBundleContext = createContext<() => void>(() => {});

function KnowledgeBundleNode({ data, draggable }: NodeProps<ConversationFlowNode>) {
  const openPreview = useContext(OpenKnowledgeBundleContext);
  if (!data.knowledgeBundle) return null;
  const { count } = data.knowledgeBundle;
  return (
    <div className="knowledge-bundle is-collapsed">
      <button
        type="button"
        className={`knowledge-bundle-toggle nopan${draggable ? ' is-draggable' : ''}`}
        aria-haspopup="dialog"
        aria-label="查看原问答节点组"
        onClick={openPreview}
      >
        <DockIcon name="nodes" />
        <span><strong>原问答</strong><small>{count} 个节点</small></span>
        <span className="knowledge-bundle-action">查看</span>
      </button>
      <Handle id="right" type="source" position={Position.Right} isConnectable={false} style={{ top: KNOWLEDGE_BUNDLE_HEIGHT / 2 }} />
    </div>
  );
}

const nodeTypes: NodeTypes = { conversation: ConversationNode, 'knowledge-bundle': KnowledgeBundleNode, interactive: InteractiveNodeLoader, pdf: PDFNodeLoader, image: ImageNode, multi: MultiModelNode, thread: ConversationThreadNode };
const edgeTypes: EdgeTypes = { thinking: ThinkingEdge };

function outlineJumpTarget(nodes: ConversationFlowNode[], edges: ConversationEdge[], id: string, pinnedId: string | null, rootIds: readonly string[]) {
  const node = nodes.find(item => item.id === id);
  const answer = node?.data.nodeType === 'question'
    ? edges.find(edge => edge.source === id && nodes.find(item => item.id === edge.target)?.data.role === 'assistant')
    : null;
  const messageId = answer?.target ?? id;
  const layout = visibleLayoutGraph(nodes, edges, pinnedId, rootIds).nodes;
  const target = layout.find(item => item.id === messageId)
    ?? layout.find(item => item.data.threadMessageIds?.includes(messageId));
  return target && { node: target, messageId };
}

function jumpToLayoutTarget(fitView: ReturnType<typeof useReactFlow>['fitView'], target: ConversationFlowNode, messageId: string, sessionId: string): void {
  void enqueueViewportTransition(sessionId, () => awaitViewportOperation(sessionId,
    fitView({ nodes: [{ id: target.id }], padding: 0.5, duration: 260, maxZoom: 1.15 })));
  if (target.data.threadRootId) {
    window.dispatchEvent(new CustomEvent('resprout:reveal-thread-message', {
      detail: { rootId: target.data.threadRootId, messageId },
    }));
  }
}

function Canvas({ onMessage, onOpenSettings }: { onMessage: (message: string) => void; onOpenSettings: () => void }) {
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const session = useStore(state => state.session);
  const sessionId = session.id;
  const pinnedNodeId = useStore(state => state.pinnedNodeId);
  const projected = useMemo(() => projectKnowledgeBundle(nodes, edges, session, pinnedNodeId), [nodes, edges, session, pinnedNodeId]);
  const knowledgeFocusId = useStore(state => state.knowledgeFocusId);
  const nodesInitialized = useNodesInitialized();
  const conversationRootIds = useStore(state => state.conversationRootIds);
  const [initialViewport] = useState(() => readCanvasViewport(sessionId));
  const { flowNodes, flowEdges } = useFlowGraph(projected.nodes, projected.edges);
  const nodeDragging = nodes.some(node => node.dragging);
  const onNodesChange = useStore(state => state.onNodesChange);
  const onEdgesChange = useStore(state => state.onEdgesChange);
  const onConnect = useStore(state => state.onConnect);
  const { screenToFlowPosition, fitView, getViewport } = useReactFlow();
  const [connectionMenu, setConnectionMenu] = useState<ConnectionMenu | null>(null);
  const [createNodeMenu, setCreateNodeMenu] = useState<CreateNodeMenu | null>(null);
  const [knowledgePreviewOpen, setKnowledgePreviewOpen] = useState(false);
  const openKnowledgePreview = useCallback(() => {
    useStore.setState({ knowledgeFocusId: null });
    setKnowledgePreviewOpen(true);
  }, []);
  const closeKnowledgePreview = useCallback(() => {
    setKnowledgePreviewOpen(false);
    useStore.setState({ knowledgeFocusId: null });
  }, []);
  const knowledgePreviewTarget = useMemo(() => knowledgeFocusId
    ? outlineJumpTarget(nodes, edges, knowledgeFocusId, null, conversationRootIds)
    : undefined, [knowledgeFocusId, nodes, edges, conversationRootIds]);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const marqueeRef = useRef<MarqueeState | null>(null);
  const dragDepthRef = useRef(0);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  const [panning, setPanning] = useState(false);
  const [selectionGesture, setSelectionGesture] = useState(false);
  const [pdfDropActive, setPdfDropActive] = useState(false);
  const pointerGestureActive = nodeDragging || panning || selectionGesture || Boolean(marquee);

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    const blocked = (target: EventTarget | null) => closestElement(target,
      'input, textarea, select, [contenteditable="true"], .nopan, .selection-frame, .react-flow__handle, .react-flow__resize-control, .react-flow__minimap, .react-flow__controls',
    );
    const applyMarquee = (state: MarqueeState) => {
      if (Math.hypot(state.current.x - state.start.x, state.current.y - state.start.y) < 5) return;
      const topLeft = screenToFlowPosition({ x: Math.min(state.start.x, state.current.x), y: Math.min(state.start.y, state.current.y) });
      const bottomRight = screenToFlowPosition({ x: Math.max(state.start.x, state.current.x), y: Math.max(state.start.y, state.current.y) });
      const current = useStore.getState();
      const next = current.nodes.map(node => {
        if (current.session.knowledgeGroups?.length && isKnowledgeBundleOriginal(node, current.session)) return node;
        const size = canvasNodeSize(node);
        const hit = node.position.x < bottomRight.x && node.position.x + size.width > topLeft.x
          && node.position.y < bottomRight.y && node.position.y + size.height > topLeft.y;
        const selected = state.additive ? state.base.has(node.id) || hit : hit;
        return node.selected === selected ? node : { ...node, selected };
      });
      useStore.setState({ nodes: next });
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 2 || blocked(event.target)) return;
      const state: MarqueeState = {
        start: { x: event.clientX, y: event.clientY },
        current: { x: event.clientX, y: event.clientY },
        additive: event.shiftKey,
        base: new Set(useStore.getState().nodes.filter(node => node.selected).map(node => node.id)),
      };
      marqueeRef.current = state;
      setMarquee({ x1: state.start.x, y1: state.start.y, x2: state.start.x, y2: state.start.y });
    };
    const onPointerMove = (event: PointerEvent) => {
      const state = marqueeRef.current;
      if (!state) return;
      if (!(event.buttons & 2)) {
        marqueeRef.current = null;
        setMarquee(null);
        return;
      }
      state.current = { x: event.clientX, y: event.clientY };
      setMarquee({ x1: state.start.x, y1: state.start.y, x2: state.current.x, y2: state.current.y });
      applyMarquee(state);
    };
    const onPointerUp = (event: PointerEvent) => {
      const state = marqueeRef.current;
      if (!state) return;
      state.current = { x: event.clientX, y: event.clientY };
      marqueeRef.current = null;
      setMarquee(null);
      applyMarquee(state);
    };
    const onContextMenu = (event: MouseEvent) => {
      if (closestElement(event.target, '.react-flow__minimap, input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
    };
    const cancelMarquee = () => {
      marqueeRef.current = null;
      setMarquee(null);
    };
    host.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('blur', cancelMarquee);
    host.addEventListener('contextmenu', onContextMenu, true);
    return () => {
      host.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('blur', cancelMarquee);
      host.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [screenToFlowPosition]);

  useEffect(() => {
    const cancelPanning = () => setPanning(false);
    window.addEventListener('pointercancel', cancelPanning);
    window.addEventListener('blur', cancelPanning);
    return () => {
      window.removeEventListener('pointercancel', cancelPanning);
      window.removeEventListener('blur', cancelPanning);
    };
  }, []);

  useNodeReveal(initialViewport, conversationRootIds, canvasHostRef);

  useEffect(() => {
    if (!knowledgeFocusId || !nodesInitialized) return;
    const current = useStore.getState();
    if (current.knowledgeFocusId !== knowledgeFocusId) return;
    const target = knowledgePreviewTarget;
    if (!target) return;
    if (current.session.knowledgeGroups?.length && isKnowledgeBundleOriginal(target.node, current.session)) {
      setKnowledgePreviewOpen(true);
      return;
    }
    if (!flowNodes.some(node => node.id === target.node.id)) return;
    const frame = requestAnimationFrame(() => {
      if (useStore.getState().knowledgeFocusId !== knowledgeFocusId) return;
      useStore.setState({ knowledgeFocusId: null });
      if (target.node.data.knowledgeSources?.length && current.session.knowledgeGroups?.length) {
        void enqueueViewportTransition(current.session.id, () => awaitViewportOperation(current.session.id,
          fitView({ nodes: [{ id: knowledgeBundleId(current.session.id) }, { id: target.node.id }], padding: 0.18, duration: 260, maxZoom: 1 })));
      } else {
        jumpToLayoutTarget(fitView, target.node, target.messageId, current.session.id);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [knowledgeFocusId, knowledgePreviewTarget, nodesInitialized, flowNodes, fitView]);

  usePinnedDock(sessionId, canvasHostRef);

  useEffect(() => {
    if (!connectionMenu && !createNodeMenu) return;
    const close = () => {
      setConnectionMenu(null);
      setCreateNodeMenu(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!closestElement(event.target, '.connection-menu')) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
    };
  }, [connectionMenu, createNodeMenu]);

  async function dropPdfs(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepthRef.current = 0;
    setPdfDropActive(false);
    const files = Array.from(event.dataTransfer.files ?? []).filter(file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name) || ['image/png', 'image/jpeg', 'image/webp'].includes(file.type));
    if (!files.length) {
      onMessage('请拖入 PDF、PNG、JPEG 或 WebP 文件');
      return;
    }
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    try {
      for (const [index, file] of files.entries()) {
        const point = { x: position.x + index * 40, y: position.y + index * 40 };
        if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) await useStore.getState().addPdf(file, point);
        else await useStore.getState().addImage(file, point);
      }
      onMessage(`已添加 ${files.length} 个文件，选择 PDF 文字或围绕图片提问`);
    } catch (error) {
      onMessage(`文件添加失败：${errorMessage(error)}`);
    }
  }

  return (
    <div
      ref={canvasHostRef}
      className={`canvas-host${pointerGestureActive ? ' is-pointer-gesture' : ''}`}
      onPointerDownCapture={event => {
        const nodeElement = closestElement(event.target, '.react-flow__node, .pinned-panel');
        const nodeId = nodeElement?.getAttribute('data-id') ?? nodeElement?.getAttribute('data-node-id');
        if (nodeId) useStore.getState().setActiveNode(nodeId);
        else if (closestElement(event.target, '.react-flow__pane')) useStore.getState().setActiveNode(null);
      }}
      onDragEnter={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        setPdfDropActive(true);
      }}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (!dragDepthRef.current) setPdfDropActive(false);
      }}
      onDrop={dropPdfs}
    >
      <ModelSettingsContext.Provider value={onOpenSettings}>
      <OpenKnowledgeBundleContext.Provider value={openKnowledgePreview}>
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        zIndexMode="manual"
        onlyRenderVisibleElements={flowNodes.length > 30}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onConnectStart={() => {
          setConnectionMenu(null);
          setCreateNodeMenu(null);
        }}
        onMoveStart={event => {
          if (event) settleViewportOperations(sessionId);
          setPanning(true);
          setConnectionMenu(null);
          setCreateNodeMenu(null);
        }}
        onConnectEnd={(event, connectionState) => {
          if (connectionState.isValid || connectionState.toNode || connectionState.toHandle) return;
          const sourceId = connectionState.fromNode?.id;
          if (!sourceId || connectionState.fromHandle?.type !== 'source') return;
          const state = useStore.getState();
          const thread = buildConversationThreads(state.nodes, state.edges, state.conversationRootIds).find(item => item.id === sourceId);
          const sourceNode = state.nodes.find(node => node.id === (thread?.tailId ?? sourceId));
          if (!sourceNode) return;
          if (!canCreateFollowupFrom(sourceNode)) {
            onMessage('请先完善上游内容，再创建追问或交互');
            return;
          }
          const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
          if (!pointer) return;
          const flowPosition = screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY });
          setConnectionMenu({
            sourceId: thread?.tailId ?? sourceId,
            sourceHandle: connectionState.fromHandle?.id ?? null,
            flowPosition,
            left: Math.max(8, Math.min(pointer.clientX, window.innerWidth - 200)),
            top: Math.max(8, Math.min(pointer.clientY, window.innerHeight - 62)),
          });
        }}
        panOnScroll
        zoomOnPinch
        zoomOnScroll={false}
        selectionMode={SelectionMode.Partial}
        onPaneClick={event => {
          setConnectionMenu(null);
          if (event.detail !== 2) {
            setCreateNodeMenu(null);
            return;
          }
          setCreateNodeMenu({
            flowPosition: screenToFlowPosition({ x: event.clientX, y: event.clientY }),
            left: Math.max(8, Math.min(event.clientX, window.innerWidth - 210)),
            top: Math.max(8, Math.min(event.clientY, window.innerHeight - 62)),
          });
        }}
        zoomOnDoubleClick={false}
        defaultViewport={initialViewport ?? { x: 0, y: 0, zoom: 1 }}
        onMoveEnd={(_event, viewport) => {
          setPanning(false);
          const latest = getViewport();
          if (Math.abs(viewport.x - latest.x) < 0.01
            && Math.abs(viewport.y - latest.y) < 0.01
            && Math.abs(viewport.zoom - latest.zoom) < 0.0001) {
            settleViewportOperations(sessionId, viewport);
          }
          const current = useStore.getState();
          const pinnedViewport = current.pinnedRestore
            ? pinnedExitViewport(current, canvasHostRef.current?.getBoundingClientRect() ?? null)
            : null;
          saveCanvasViewport(sessionId, pinnedViewport ?? viewport);
        }}
        deleteKeyCode={['Backspace', 'Delete']}
        minZoom={0.2}
        maxZoom={2}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.5} />
        <MiniMap position="bottom-right" pannable zoomable />
        <SelectionFrame nodes={flowNodes} getSize={canvasNodeSize} onGestureChange={setSelectionGesture} />
      </ReactFlow>
      </OpenKnowledgeBundleContext.Provider>
      </ModelSettingsContext.Provider>
      <PinnedPanel />
      {knowledgePreviewOpen && (
        <ModelSettingsContext.Provider value={onOpenSettings}>
          <KnowledgeBundlePreview
            nodes={nodes}
            edges={edges}
            session={session}
            conversationRootIds={conversationRootIds}
            focusNodeId={knowledgePreviewTarget?.node.id ?? null}
            focusMessageId={knowledgePreviewTarget?.messageId ?? null}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onClose={closeKnowledgePreview}
          />
        </ModelSettingsContext.Provider>
      )}
      {pdfDropActive && (
        <div className="pdf-drop-overlay" aria-hidden="true">
          <div><strong>松开以添加 PDF 或图片</strong><span>文件保存在本机，PDF 可选字，图片可整图提问</span></div>
        </div>
      )}
      {marquee && (
        <div
          className="marquee-selection"
          style={{
            left: Math.min(marquee.x1, marquee.x2),
            top: Math.min(marquee.y1, marquee.y2),
            width: Math.abs(marquee.x2 - marquee.x1),
            height: Math.abs(marquee.y2 - marquee.y1),
          }}
        />
      )}
      {createNodeMenu && createPortal(
        <Surface
          className="connection-menu create-node-menu"
          style={{ left: createNodeMenu.left, top: createNodeMenu.top }}
          role="menu"
          aria-label="选择新建节点类型"
        >
          <button
            type="button"
            role="menuitem"
            onClick={event => {
              const flowPosition = event.detail > 0
                ? screenToFlowPosition({ x: event.clientX, y: event.clientY })
                : createNodeMenu.flowPosition;
              useStore.getState().addNode(flowPosition);
              setCreateNodeMenu(null);
            }}
          ><DockIcon name="plus" />新问题</button>
          <button
            type="button"
            role="menuitem"
            onClick={event => {
              const flowPosition = event.detail > 0
                ? screenToFlowPosition({ x: event.clientX, y: event.clientY })
                : createNodeMenu.flowPosition;
              useStore.getState().createConversation(flowPosition);
              setCreateNodeMenu(null);
            }}
          ><DockIcon name="user" />对话</button>
          <button
            type="button"
            role="menuitem"
            onClick={event => {
              const flowPosition = event.detail > 0
                ? screenToFlowPosition({ x: event.clientX, y: event.clientY })
                : createNodeMenu.flowPosition;
              useStore.getState().addMultiModelNode(flowPosition, null, null, 'answer');
              setCreateNodeMenu(null);
            }}
          ><DockIcon name="nodes" />多模型回答</button>
          <button
            type="button"
            role="menuitem"
            onClick={event => {
              const flowPosition = event.detail > 0
                ? screenToFlowPosition({ x: event.clientX, y: event.clientY })
                : createNodeMenu.flowPosition;
              useStore.getState().addMultiModelNode(flowPosition, null, null, 'interactive');
              setCreateNodeMenu(null);
            }}
          ><DockIcon name="nodes" />多模型交互</button>
        </Surface>,
        document.body,
      )}
      {connectionMenu && createPortal(
        <Surface
          className="connection-menu"
          style={{ left: connectionMenu.left, top: connectionMenu.top }}
          role="menu"
          aria-label="选择分支类型"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              useStore.getState().addNode(connectionMenu.flowPosition, connectionMenu.sourceId, connectionMenu.sourceHandle);
              setConnectionMenu(null);
            }}
          ><DockIcon name="plus" />追问</button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              useStore.getState().createConversation(connectionMenu.flowPosition, connectionMenu.sourceId, connectionMenu.sourceHandle);
              setConnectionMenu(null);
            }}
          ><DockIcon name="user" />对话</button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void useStore.getState().generateInteractive(connectionMenu.sourceId, connectionMenu.flowPosition);
              setConnectionMenu(null);
            }}
          ><DockIcon name="interactive" />生成交互</button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              useStore.getState().addMultiModelNode(connectionMenu.flowPosition, connectionMenu.sourceId, connectionMenu.sourceHandle, 'answer');
              setConnectionMenu(null);
            }}
          ><DockIcon name="nodes" />多模型回答</button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              useStore.getState().addMultiModelNode(connectionMenu.flowPosition, connectionMenu.sourceId, connectionMenu.sourceHandle, 'interactive');
              setConnectionMenu(null);
            }}
          ><DockIcon name="nodes" />多模型交互</button>
        </Surface>,
        document.body,
      )}
    </div>
  );
}

type SurfaceProps = {
  as?: ElementType;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, 'className' | 'style' | 'children'>;

function Surface({ as: Tag = 'div', className, style, children, ...props }: SurfaceProps) {
  return (
    <Tag className={`surface${className ? ` ${className}` : ''}`} style={style} {...props}>
      {children}
    </Tag>
  );
}

type BackupMenu = { left: number; bottom: number; arrowLeft: number };

function Workspace({ onHome }: { onHome: () => void }) {
  const canvasRef = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const backupButton = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState('画布已就绪');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const [backupMenu, setBackupMenu] = useState<BackupMenu | null>(null);
  const session = useStore(state => state.session);
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const knowledgePending = useStore(state => state.knowledgePending);
  const knowledgeError = useStore(state => state.knowledgeError);
  const refineKnowledge = useStore(state => state.refineKnowledge);
  const loadProviders = useStore(state => state.loadProviders);
  const webSearchEnabled = useStore(state => state.webSearchEnabled);
  const setWebSearchEnabled = useStore(state => state.setWebSearchEnabled);
  const searchConfig = useStore(state => state.searchConfig);
  const saveSearchConfig = useStore(state => state.saveSearchConfig);
  const [searchGuideOpen, setSearchGuideOpen] = useState(false);
  const [searchKeyInput, setSearchKeyInput] = useState('');
  const [searchKeySaving, setSearchKeySaving] = useState(false);
  const [searchKeyError, setSearchKeyError] = useState('');
  const { screenToFlowPosition, fitView, getViewport, setCenter, setViewport } = useReactFlow();
  const outlineForest = useMemo(() => buildOutlineForest(nodes, edges), [nodes, edges]);

  function fitAvailableNodes(targetNodes: readonly ConversationFlowNode[], padding: number, duration: number) {
    const margin = 24;
    const current = useStore.getState();
    const fitPadding: FitViewOptions['padding'] = current.pinnedNodeId && current.pinnedPanelWidth !== null
      ? { left: `${current.pinnedPanelWidth + margin}px`, right: `${margin}px`, top: `${margin}px`, bottom: `${margin}px` }
      : padding;
    return fitView({ nodes: targetNodes.map(node => ({ id: node.id })), padding: fitPadding, duration });
  }


  useEffect(() => {
    loadProviders().catch((error: unknown) => setMessage(`模型配置加载失败：${errorMessage(error)}`));
  }, [loadProviders]);

  function handleWebSearchToggle() {
    if (!webSearchEnabled && !searchConfig.available) {
      setSearchKeyError('');
      setSearchGuideOpen(true);
      return;
    }
    setWebSearchEnabled(!webSearchEnabled);
  }

  async function submitSearchKey() {
    const apiKey = searchKeyInput.trim();
    if (!apiKey || searchKeySaving) return;
    setSearchKeySaving(true);
    setSearchKeyError('');
    try {
      await saveSearchConfig({ apiKey });
      setSearchGuideOpen(false);
      setSearchKeyInput('');
      setWebSearchEnabled(true);
    } catch (error) {
      setSearchKeyError(errorMessage(error));
    } finally {
      setSearchKeySaving(false);
    }
  }

  const persistSession = useCallback(async () => {
    const current = useStore.getState();
    const nodes = normalizedCanvasNodes(current);
    if (current.pinnedRestore) {
      const viewport = pinnedExitViewport(current, canvasRef.current?.getBoundingClientRect() ?? null);
      if (viewport) saveCanvasViewport(current.session.id, viewport);
    }
    if (!nodes.length && !await hasSessionRecord(current.session.id)) return;
    await saveSessionSnapshot(exportSessionSnapshot(current.session, nodes, current.edges, current.conversationRootIds));
  }, []);
  const saveWasBlocked = useRef(false);

  useEffect(() => {
    const blocked = nodes.some(node => node.dragging || node.data.pending);
    const wasBlocked = saveWasBlocked.current;
    saveWasBlocked.current = blocked;
    if (blocked) return;
    const timeout = setTimeout(() => {
      void persistSession().catch(error => {
        setMessage(`自动保存失败：${errorMessage(error)}`);
      });
    }, wasBlocked ? 0 : 800);
    return () => clearTimeout(timeout);
  }, [session, nodes, edges, persistSession]);

  useEffect(() => {
    const flush = () => {
      void persistSession().catch(() => {});
    };
    const flushWhenHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flushWhenHidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flushWhenHidden);
    };
  }, [persistSession]);

  useEffect(() => {
    if (!backupMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (closestElement(event.target, '.backup-menu') || closestElement(event.target, '.dock-backup')) return;
      setBackupMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setBackupMenu(null);
    };
    const onResize = () => setBackupMenu(null);
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [backupMenu]);

  function toggleBackupMenu() {
    if (backupMenu) {
      setBackupMenu(null);
      return;
    }
    const rect = backupButton.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 176;
    const center = rect.left + rect.width / 2;
    const left = Math.min(Math.max(12, center - width / 2), window.innerWidth - width - 12);
    setBackupMenu({
      left,
      bottom: window.innerHeight - rect.top + 10,
      arrowLeft: Math.min(Math.max(14, center - left), width - 14),
    });
  }

  async function goHome() {
    const sessionId = useStore.getState().session.id;
    try {
      await waitForViewportIdle(sessionId);
      const current = useStore.getState();
      if (current.session.id !== sessionId) return;
      const pinnedId = current.pinnedRestore?.pinnedId ?? current.pinnedNodeId;
      if (pinnedId && current.pinnedRestore) {
        // 离开固定会话前完成与主动取消固定相同的布局归一化，避免主页重开读取停靠几何。
        const restored = restorePinnedCanvas(current, pinnedId);
        if (restored) {
          const zoom = current.pinnedRestore.viewport.zoom;
          const anchor = restored.anchor;
          useStore.setState({ nodes: restored.nodes, pinnedNodeId: null, pinnedRestore: null });
          await enqueueViewportTransition(sessionId, async () => {
            await nextAnimationFrame();
            await nextAnimationFrame();
            const latest = useStore.getState();
            if (latest.session.id !== sessionId || latest.pinnedNodeId) return;
            if (anchor) {
              await awaitViewportOperation(sessionId,
                setCenter(anchor.position.x + anchor.width / 2, anchor.position.y + anchor.height / 2, { zoom, duration: 0 }));
            } else if (latest.nodes.length) {
              await awaitViewportOperation(sessionId, fitView({ padding: 0.12, duration: 0, maxZoom: 1 }));
            }
          });
        }
      }
      await waitForViewportIdle(sessionId);
      if (useStore.getState().session.id !== sessionId) return;
      saveCanvasViewport(sessionId, getViewport());
      await persistSession();
    } catch (error) {
      setMessage(`保存失败，尚未返回主页：${errorMessage(error)}`);
      return;
    }
    onHome();
  }

  function addNode() {
    const canvas = document.querySelector<HTMLElement>('.canvas-wrap');
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    // 视口中心就近放置：按实际尺寸推开重叠节点，避免跳到全图底部。
    useStore.getState().addNode(screenToFlowPosition({
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    }));
  }

  function jumpToNode(id: string) {
    useStore.getState().revealKnowledgeNode(id);
  }

  function fitCanvas() {
    const current = useStore.getState();
    const prepared = prepareCanvasLayout(current, current.pinnedNodeId);
    if (!prepared.graph.nodes.length) return;
    const targetNodes = prepared.graph.nodes.filter(node => !isPinnedLayoutNode(node, current.pinnedNodeId));
    if (!targetNodes.length) return;
    const sessionId = current.session.id;
    const pinnedAtRequest = current.pinnedNodeId;
    void enqueueViewportTransition(sessionId, async () => {
      const latest = useStore.getState();
      if (latest.session.id !== sessionId || latest.pinnedNodeId !== pinnedAtRequest) return;
      await awaitViewportOperation(sessionId, fitAvailableNodes(targetNodes, 0.12, 220));
    });
  }

  function arrangeLayout() {
    const current = useStore.getState();
    const sessionId = current.session.id;
    const pinnedAtRequest = current.pinnedNodeId;
    const prepared = prepareCanvasLayout(current, pinnedAtRequest);
    const { graphNodes, graphEdges } = prepared;
    if (!graphNodes.length) return;
    const selected = graphNodes.filter(node => node.selected && !isPinnedLayoutNode(node, pinnedAtRequest));
    const selectedIds = new Set(selected.map(node => node.id));
    const subEdges = graphEdges.filter(edge => selectedIds.has(edge.source) && selectedIds.has(edge.target));
    const useSelection = selected.length >= 2;
    const graph = useSelection ? { nodes: selected, edges: subEdges } : prepared.graph;
    const hostBounds = canvasRef.current?.getBoundingClientRect();
    if (!hostBounds) return;
    const focus = chooseLayoutFocus(graph, getViewport(), hostBounds, pinnedAtRequest, current.pinnedPanelWidth);
    const layoutPrepared = useSelection
      ? { ...prepared, graph, graphNodes: selected, graphEdges: subEdges }
      : prepared;
    const tidied = tidyCanvasLayout(current, pinnedAtRequest, layoutPrepared, pinnedAtRequest, focus);
    useStore.setState({ nodes: tidied.nodes });
    const focusBounds = tidied.focusBounds;
    if (!focusBounds) return;
    void enqueueViewportTransition(sessionId, async () => {
      await nextAnimationFrame();
      await nextAnimationFrame();
      const latest = useStore.getState();
      if (latest.session.id !== sessionId || latest.pinnedNodeId !== pinnedAtRequest) return;
      const host = canvasRef.current?.getBoundingClientRect();
      if (!host) return;
      const target = viewportForFocus(focusBounds, getViewport().zoom, host,
        pinnedAtRequest ? latest.pinnedPanelWidth ?? 0 : 0);
      await awaitViewportOperation(sessionId, setViewport(target, { duration: 260 }), target);
    });
  }

  async function save() {
    try {
      const current = useStore.getState();
      const snapshotNodes = normalizedCanvasNodes(current);
      const json = await exportSessionBackup(current.session, snapshotNodes, current.edges, current.conversationRootIds);
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${current.session.title}.resprout.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setMessage(`已备份 ${snapshotNodes.length} 个节点及其附件`);
    } catch (error) {
      setMessage(`备份失败：${errorMessage(error)}`);
    }
  }

  async function open(file: File | undefined) {
    if (!file) return;
    try {
      const restored = await importSessionBackup(await file.text());
      cacheCurrentSession();
      useStore.getState().loadSession(restored.snapshot);
      setMessage(restored.missingAssets.length
        ? `已从 ${file.name} 恢复；缺少附件：${restored.missingAssets.join('、')}，请在资料卡片上重新关联`
        : `已从 ${file.name} 恢复，附件已恢复`);
    } catch (error) {
      setMessage(`恢复失败：${errorMessage(error)}`);
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  return (
    <div className="app-shell">
      <main className="canvas-wrap" ref={canvasRef}>
        <Canvas key={session.id} onMessage={setMessage} onOpenSettings={openSettings} />
        {nodes.length === 0 && (
          <div className="empty-state">
            <span>让想法从这里生长</span>
            <p>双击选择新问题、多模型回答或多模型交互，也可拖入 PDF、图片后开始探索</p>
          </div>
        )}
      </main>
      {(knowledgePending || knowledgeError) && (
        <Surface className="knowledge-toolbar">
          {knowledgePending && <span role="status">正在提炼原问答…</span>}
          {knowledgeError && <span role="alert">{knowledgeError}</span>}
        </Surface>
      )}
      <Surface as="nav" className="dock" aria-label="画布工具栏">
        <button type="button" className="primary" onClick={addNode} aria-label="新建问题" title="新建问题"><DockIcon name="plus" /><span className="dock-label">新建</span></button>
        <button type="button" onClick={fitCanvas} aria-label="显示全部" title="显示全部"><DockIcon name="fit" /><span className="dock-label">全览</span></button>
        <OutlinePanel
          forest={outlineForest}
          nodeCount={nodes.length}
          statusMessage={message}
          resetKey={session.id}
          canvasRef={canvasRef}
          onJump={jumpToNode}
        />
        <button type="button" aria-label="提炼知识" title="从原画布的追问中提炼知识" disabled={knowledgePending} onClick={() => void refineKnowledge()}>
          <DockIcon name="refine" /><span className="dock-label">提炼</span>
        </button>
        <button
          type="button"
          onClick={arrangeLayout}
          aria-label={nodes.some(node => node.selected) ? '整理选中节点' : '整理布局'}
          title={nodes.some(node => node.selected) ? '整理选中节点' : '整理布局'}
        ><DockIcon name="layout" /><span className="dock-label">整理</span></button>
        <button
          type="button"
          className={webSearchEnabled ? 'is-active' : ''}
          aria-pressed={webSearchEnabled}
          aria-label="联网搜索"
          title="联网搜索：开启后模型自行判断检索互联网最新信息（由 DeepSeek 提供）"
          onClick={handleWebSearchToggle}
        >
          <DockIcon name="web" />
          <span className="dock-label">联网</span>
        </button>
        <span className="dock-separator" aria-hidden="true" />
        <button
          ref={backupButton}
          type="button"
          className={`dock-backup${backupMenu ? ' is-open' : ''}`}
          aria-label="备份/恢复"
          title="备份/恢复"
          aria-haspopup="menu"
          aria-expanded={Boolean(backupMenu)}
          onClick={toggleBackupMenu}
        ><DockIcon name="backup" /><span className="dock-label">备份</span></button>
        <button type="button" onClick={() => void goHome()} aria-label="会话主页" title="会话主页"><DockIcon name="home" /><span className="dock-label">主页</span></button>
        <button type="button" onClick={openSettings} aria-label="模型设置" title="模型设置"><DockIcon name="settings" /><span className="dock-label">设置</span></button>
        <input ref={fileInput} hidden type="file" accept=".json,application/json" onChange={event => {
          const file = event.target.files?.[0];
          if (file) void open(file);
        }} />
      </Surface>
      {backupMenu && createPortal(
        <div className="popover" style={{ left: backupMenu.left, bottom: backupMenu.bottom, width: 176 }}>
          <div className="backup-menu" role="menu" aria-label="会话备份与恢复">
          <button type="button" role="menuitem" autoFocus onClick={() => { setBackupMenu(null); void save(); }}>备份到 JSON</button>
          <button type="button" role="menuitem" onClick={() => { setBackupMenu(null); fileInput.current?.click(); }}>从 JSON 恢复</button>
          </div>
          <span className="popover-arrow" style={{ left: backupMenu.arrowLeft }} aria-hidden="true" />
        </div>,
        document.body,
      )}
      {settingsOpen && <ProviderSettings onClose={() => setSettingsOpen(false)} />}
      {searchGuideOpen && createPortal(
        <div className="settings-overlay" onMouseDown={event => {
          if (event.target === event.currentTarget) setSearchGuideOpen(false);
        }}>
          <div className="settings-panel provider-form search-guide-panel">
            <div className="settings-titlebar"><h2>开启联网搜索</h2></div>
            <p className="search-guide-text">开启后，回答前模型会自行判断是否需要检索互联网最新信息，并整理为附带来源链接的答复。</p>
            <p className="search-guide-text">搜索服务由 DeepSeek 提供，按成功请求计费（约 ¥5 / 1000 次，失败不计费），API Key 仅保存在本机，可前往 platform.deepseek.com 获取。优先使用搜索专用 Key；未填写时会复用已配置的 DeepSeek 供应商 Key。</p>
            <label>DeepSeek API Key
              <input
                type="password"
                value={searchKeyInput}
                placeholder="sk-..."
                autoComplete="off"
                onChange={event => setSearchKeyInput(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  void submitSearchKey();
                }}
              />
            </label>
            {searchKeyError && <div className="node-error">{searchKeyError}</div>}
            <div className="settings-actions">
              <button type="button" className="primary-button" disabled={searchKeySaving || !searchKeyInput.trim()} onClick={() => void submitSearchKey()}>{searchKeySaving ? '验证中…' : '验证并开启'}</button>
              <button type="button" onClick={() => setSearchGuideOpen(false)}>取消</button>
            </div>
          </div>
        </div>
      , document.body)}
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<'home' | 'workspace'>('home');

  useEffect(() => {
    setCanvasSnapshotNormalizer(state => ({
      session: state.session,
      nodes: normalizedCanvasNodes(state),
      edges: state.edges,
      conversationRootIds: state.conversationRootIds,
    }));
    return () => setCanvasSnapshotNormalizer(null);
  }, []);

  function newSession() {
    cacheCurrentSession();
    useStore.getState().loadSession({ session: createSession(), nodes: [], edges: [] });
    setPage('workspace');
  }

  async function openSession(id: string) {
    cacheCurrentSession();
    const snapshot = cachedSession(id) ?? importSession(await readSessionRecord(id));
    useStore.getState().loadSession(snapshot);
    setPage('workspace');
  }

  return <>
    <UpdateNotice />
    {page === 'home'
      ? <SessionHome onNew={newSession} onOpen={openSession} />
      : <ReactFlowProvider><Workspace onHome={() => setPage('home')} /></ReactFlowProvider>}
  </>;
}
