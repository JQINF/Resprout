import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Background, BackgroundVariant, MiniMap, Panel, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow } from '@xyflow/react';
import type { EdgeTypes, NodeChange, NodeTypes } from '@xyflow/react';
import { createPortal } from 'react-dom';
import { CanvasPreviewContext } from './canvas-preview-context.ts';
import { DockIcon } from './DockIcon.tsx';
import { isKnowledgeBundleOriginal } from './knowledge-bundle.ts';
import { useStore } from './store.ts';
import { visibleLayoutGraph } from './visible-layout-graph.ts';
import type { ConversationEdge, ConversationNode, NodeSize, Session } from './session.ts';

interface PreviewFlowProps {
  nodes: ConversationNode[];
  edges: ConversationEdge[];
  focusNodeId: string | null;
  focusMessageId: string | null;
  nodeTypes: NodeTypes;
  edgeTypes: EdgeTypes;
}

function PreviewFlow({ nodes, edges, focusNodeId, focusMessageId, nodeTypes, edgeTypes }: PreviewFlowProps) {
  const [measured, setMeasured] = useState<Record<string, NodeSize>>({});
  const initialized = useNodesInitialized();
  const { fitView } = useReactFlow();
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const previewNodes = useMemo(() => nodes.map(node => ({
    ...node,
    selected: false,
    dragging: false,
    draggable: false,
    selectable: false,
    deletable: false,
    connectable: false,
    focusable: false,
    resizable: false,
    measured: measured[node.id] ?? node.measured,
  })), [nodes, measured]);

  const onNodesChange = useCallback((changes: NodeChange<ConversationNode>[]) => {
    setMeasured(current => {
      let next: Record<string, NodeSize> | null = null;
      for (const change of changes) {
        if (change.type !== 'dimensions' || change.setAttributes || !change.dimensions) continue;
        const previous = current[change.id];
        if (previous?.width === change.dimensions.width && previous.height === change.dimensions.height) continue;
        next ??= { ...current };
        next[change.id] = { width: change.dimensions.width, height: change.dimensions.height };
      }
      return next ?? current;
    });
  }, []);

  useEffect(() => {
    if (!initialized) return;
    const frame = requestAnimationFrame(() => {
      void fitView({
        ...(focusNodeId ? { nodes: [{ id: focusNodeId }] } : {}),
        padding: focusNodeId ? 0.4 : 0.12,
        duration: 180,
        maxZoom: 1,
      });
      const target = nodesRef.current.find(node => node.id === focusNodeId);
      if (target?.data.threadRootId && focusMessageId) {
        window.dispatchEvent(new CustomEvent('resprout:reveal-thread-message', {
          detail: { rootId: target.data.threadRootId, messageId: focusMessageId },
        }));
      }
      if (focusNodeId) useStore.setState({ knowledgeFocusId: null });
    });
    return () => cancelAnimationFrame(frame);
  }, [initialized, fitView, focusNodeId, focusMessageId]);

  return (
    <CanvasPreviewContext.Provider value>
      <ReactFlow
        nodes={previewNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        edgesReconnectable={false}
        deleteKeyCode={null}
        selectionOnDrag={false}
        multiSelectionKeyCode={null}
        connectOnClick={false}
        panOnDrag
        panOnScroll
        zoomOnPinch
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        minZoom={0.1}
        maxZoom={2}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.5} />
        <MiniMap position="bottom-right" pannable zoomable />
        <Panel position="top-right">
          <button
            type="button"
            className="knowledge-bundle-preview-fit nopan"
            aria-label="全览原问答"
            onClick={() => void fitView({ padding: 0.12, duration: 180, maxZoom: 1 })}
          ><DockIcon name="fit" />显示全部</button>
        </Panel>
      </ReactFlow>
    </CanvasPreviewContext.Provider>
  );
}

export default function KnowledgeBundlePreview({ nodes, edges, session, conversationRootIds, focusNodeId, focusMessageId, nodeTypes, edgeTypes, onClose }: {
  nodes: ConversationNode[];
  edges: ConversationEdge[];
  session: Session;
  conversationRootIds: readonly string[];
  focusNodeId: string | null;
  focusMessageId: string | null;
  nodeTypes: NodeTypes;
  edgeTypes: EdgeTypes;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const graph = useMemo(() => {
    const originals = nodes.filter(node => isKnowledgeBundleOriginal(node, session));
    const originalIds = new Set(originals.map(node => node.id));
    return visibleLayoutGraph(
      originals,
      edges.filter(edge => originalIds.has(edge.source) && originalIds.has(edge.target)),
      null,
      conversationRootIds,
    );
  }, [nodes, edges, session, conversationRootIds]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return createPortal(
    <dialog ref={dialogRef} className="knowledge-bundle-preview" aria-labelledby={titleId} aria-describedby={descriptionId} onClose={onClose}>
      <div className="knowledge-bundle-preview-card">
        <header>
          <div>
            <h1 id={titleId}>原问答</h1>
            <p id={descriptionId}>节点位置和大小已锁定，可平移或缩放查看。</p>
          </div>
          <button type="button" autoFocus aria-label="关闭原问答预览" onClick={() => dialogRef.current?.close()}>×</button>
        </header>
        <div className="knowledge-bundle-preview-body">
          <ReactFlowProvider>
            <PreviewFlow
              nodes={graph.nodes}
              edges={graph.edges}
              focusNodeId={focusNodeId}
              focusMessageId={focusMessageId}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
            />
          </ReactFlowProvider>
          {!graph.nodes.length && <p className="knowledge-bundle-preview-empty">暂无原问答节点</p>}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
