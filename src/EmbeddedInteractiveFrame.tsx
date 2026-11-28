import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { buildInteractiveDocument } from './interactive-runtime.ts';
import { createInteractiveRuntimeConfig } from './interactive-protocol.ts';
import { hashText } from './interactive-html.ts';
import { registerEmbeddedPreviewHost } from './embedded-preview-host.ts';
import { EMBEDDED_PREVIEW_VIEWPORT } from './embedded-preview-protocol.ts';
import type { EmbeddedPreviewLoadRequest } from './embedded-preview-protocol.ts';
import { useStore } from './store.ts';
import type { ConversationNodeData } from './session.ts';

interface EmbeddedInteractiveFrameProps {
  id: string;
  data: ConversationNodeData;
  frameRef: RefObject<HTMLDivElement | null>;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  frameSize: { width: number; height: number };
}

export default function EmbeddedInteractiveFrame({ id, data, frameRef, iframeRef, frameSize }: EmbeddedInteractiveFrameProps) {
  const embedded = data.embeddedPreview ?? (data.content ? {
    html: data.content,
    runId: `display:${id}`,
    revision: 1,
    contentHash: hashText(data.content),
  } : null);
  const embeddedRef = useRef(embedded);
  embeddedRef.current = embedded;

  const loadDocument = useCallback((request: EmbeddedPreviewLoadRequest): void => {
    useStore.setState(state => ({
      nodes: state.nodes.map(node => node.id === id && node.data.activeRunId === request.runId
        ? {
            ...node,
            data: {
              ...node.data,
              embeddedPreview: { html: request.html, runId: request.runId, revision: request.revision, contentHash: request.contentHash },
            },
          }
        : node),
    }));
  }, [id]);

  useEffect(() => {
    if (!data.activeRunId || !iframeRef.current) return;
    return registerEmbeddedPreviewHost({
      nodeId: id,
      runId: data.activeRunId,
      iframe: iframeRef.current,
      loadDocument,
      getIdentity: () => embeddedRef.current,
    });
  }, [data.activeRunId, id, iframeRef, loadDocument]);

  const srcDoc = useMemo(() => {
    if (!embedded) return '';
    const testConfig = createInteractiveRuntimeConfig({
      mode: 'embedded',
      runId: embedded.runId,
      validationId: `embedded:${embedded.runId}`,
      candidateId: `candidate:${embedded.contentHash.slice(0, 32)}`,
      revision: embedded.revision,
      contentHash: embedded.contentHash,
    });
    return buildInteractiveDocument(embedded.html, { testConfig, embeddedScreenshot: true });
  }, [embedded?.html, embedded?.runId, embedded?.revision, embedded?.contentHash]);

  useEffect(() => {
    if (!srcDoc) return;
    iframeRef.current?.contentWindow?.postMessage({ type: 'resprout:resize', ...EMBEDDED_PREVIEW_VIEWPORT }, '*');
  }, [srcDoc, iframeRef]);

  const hasFrame = Boolean(embedded || data.activeRunId);
  const published = Boolean(embedded && data.content === embedded.html && !data.pending && !data.fallback && !data.error && data.recoveryStatus !== 'rejected');
  const locked = hasFrame && !published;
  const scale = frameSize.width > 0 ? frameSize.width / EMBEDDED_PREVIEW_VIEWPORT.width : 1;
  const lockLabel = data.cancelled
    ? '生成已取消 · 页面保持锁定'
    : data.pending && data.phase === 'experiment'
      ? 'Agent 自查中 · 页面暂不可操作'
      : data.pending && data.phase === 'check'
        ? '运行检查中 · 页面暂不可操作'
        : data.pending
          ? 'Agent 制作中 · 页面暂不可操作'
          : '本次生成未完成 · 页面保持锁定';

  useEffect(() => {
    if (locked && document.activeElement === iframeRef.current) (document.activeElement as HTMLElement).blur();
  }, [iframeRef, locked]);

  return (
    <div ref={frameRef} className={`interactive-frame-wrap embedded-frame-shell nodrag${locked ? ' is-locked' : ''}`} style={{ height: `${EMBEDDED_PREVIEW_VIEWPORT.height * scale}px` }}>
      {hasFrame ? (
        <>
          <iframe
            ref={iframeRef}
            className="interactive-frame embedded-frame"
            title={data.pending ? 'Agent 内置自查页面' : data.title ? `${data.title} · 交互解释` : '交互解释'}
            srcDoc={srcDoc}
            width={EMBEDDED_PREVIEW_VIEWPORT.width}
            height={EMBEDDED_PREVIEW_VIEWPORT.height}
            sandbox="allow-scripts"
            inert={locked}
            tabIndex={locked ? -1 : 0}
            referrerPolicy="no-referrer"
            style={{ transform: `scale(${scale})` }}
          />
          {!embedded && <div className="embedded-frame-empty">{data.pending ? '等待 Agent 写入作品…' : '暂无交互内容'}</div>}
          {locked && <div className="embedded-frame-lock"><span>{lockLabel}</span></div>}
        </>
      ) : (
        <div className="embedded-frame-empty">{data.pending ? '等待 Agent 写入作品…' : '暂无交互内容'}</div>
      )}
    </div>
  );
}
