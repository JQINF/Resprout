import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { useOnViewportChange, useReactFlow } from '@xyflow/react';
import { canvasNodeSize, restorePinnedCanvas } from './canvas-layout.ts';
import { awaitViewportOperation, enqueueViewportTransition, nextAnimationFrame, saveCanvasViewport } from './viewport-transitions.ts';
import { useStore } from './store.ts';

export function usePinnedDock(sessionId: string, canvasHostRef: RefObject<HTMLDivElement | null>): void {
  const pinnedNodeId = useStore(state => state.pinnedNodeId);
  const pinnedPanelWidth = useStore(state => state.pinnedPanelWidth);
  const previousPinnedIdRef = useRef<string | null>(null);
  const { fitView, getViewport, setViewport, setCenter, screenToFlowPosition } = useReactFlow();
  const applyPinnedDock = useCallback(() => {
    const state = useStore.getState();
    const id = state.pinnedNodeId;
    const panelWidth = state.pinnedPanelWidth;
    if (!id || !panelWidth) return;
    const node = state.nodes.find(item => item.id === id);
    if (!node) return;
    const zoom = getViewport().zoom || 1;
    const topLeft = screenToFlowPosition({ x: 0, y: 0 });
    useStore.setState(current => ({
      nodes: current.nodes.map(item => item.id === id ? {
        ...item,
        position: { x: topLeft.x, y: topLeft.y },
        style: { ...item.style, width: panelWidth / zoom, height: window.innerHeight / zoom },
      } : item),
      pinnedDockTick: current.pinnedDockTick + 1,
    }));
  }, [getViewport, screenToFlowPosition]);

  useOnViewportChange({
    onChange: ({ zoom }) => {
      canvasHostRef.current?.style.setProperty('--node-drag-outset', `${12 / zoom}px`);
      if (useStore.getState().pinnedNodeId) applyPinnedDock();
    },
  });

  useEffect(() => {
    if (!pinnedNodeId) return;
    let raf = 0;
    let lastKey = '';
    const loop = () => {
      const viewport = getViewport();
      const key = `${viewport.x},${viewport.y},${viewport.zoom}`;
      if (key !== lastKey) {
        lastKey = key;
        applyPinnedDock();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [pinnedNodeId, getViewport, applyPinnedDock]);

  useEffect(() => {
    const prevId = previousPinnedIdRef.current;
    const state = useStore.getState();
    const restore = state.pinnedRestore;
    if (prevId && prevId !== state.pinnedNodeId) {
      if (restore && !state.pinnedNodeId) {
        const restored = restorePinnedCanvas(state, restore.pinnedId);
        if (restored) {
          useStore.setState({ nodes: restored.nodes, pinnedRestore: null });
          const zoom = restore.viewport.zoom;
          const anchor = restored.anchor;
          void enqueueViewportTransition(sessionId, async () => {
            await nextAnimationFrame();
            await nextAnimationFrame();
            const latest = useStore.getState();
            if (latest.session.id !== sessionId || latest.pinnedNodeId) return;
            if (anchor) {
              await awaitViewportOperation(sessionId,
                setCenter(anchor.position.x + anchor.width / 2, anchor.position.y + anchor.height / 2, { zoom, duration: 260 }));
            } else if (latest.nodes.length) {
              await awaitViewportOperation(sessionId, fitView({ padding: 0.12, duration: 260, maxZoom: 1 }));
            } else {
              return;
            }
            const after = useStore.getState();
            if (after.session.id === sessionId && !after.pinnedNodeId) saveCanvasViewport(sessionId, getViewport());
          });
        }
      } else if (restore && state.pinnedNodeId) {
        const saved = restore.nodes.find(item => item.id === restore.pinnedId);
        useStore.setState(current => ({
          nodes: current.nodes.map(node => {
            if (!saved || node.id !== saved.id) return node;
            return {
              ...node,
              position: { x: saved.x, y: saved.y },
              style: { ...node.style, width: saved.width, height: saved.height },
              measured: { width: saved.width, height: saved.height },
            };
          }),
          pinnedRestore: null,
        }));
        const nextViewport = restore.viewport;
        void enqueueViewportTransition(sessionId, async () => {
          const latest = useStore.getState();
          if (latest.session.id !== sessionId || !latest.pinnedNodeId) return;
          await awaitViewportOperation(sessionId, setViewport(nextViewport, { duration: 0 }));
        });
      }
    }
    previousPinnedIdRef.current = state.pinnedNodeId;
    if (!state.pinnedNodeId) return;
    const latest = useStore.getState();
    const node = latest.nodes.find(item => item.id === state.pinnedNodeId);
    if (!node) return;
    if (!latest.pinnedRestore) {
      useStore.setState({
        pinnedRestore: {
          pinnedId: state.pinnedNodeId,
          nodes: latest.nodes.map(item => {
            const size = canvasNodeSize(item);
            return { id: item.id, x: item.position.x, y: item.position.y, width: size.width, height: size.height };
          }),
          viewport: restore && prevId && prevId !== state.pinnedNodeId ? restore.viewport : getViewport(),
        },
      });
    }
    applyPinnedDock();
  }, [pinnedNodeId, applyPinnedDock, getViewport, setViewport, setCenter, fitView, sessionId]);

  useEffect(() => {
    applyPinnedDock();
  }, [pinnedPanelWidth, applyPinnedDock]);

  useEffect(() => {
    const onResize = () => applyPinnedDock();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [applyPinnedDock]);
}
