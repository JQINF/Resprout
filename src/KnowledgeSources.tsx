import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import type { KnowledgeSource } from './session.ts';
import { useStore } from './store.ts';

type RenderContent = (content: string) => ReactNode;

function KnowledgeSourcePreview({ source, renderContent, onClose }: {
  source: KnowledgeSource;
  renderContent: RenderContent;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const question = useStore(state => state.nodes.find(node => node.id === source.nodeId && !node.data.knowledgeGroupId));
  const answers = useStore(useShallow(state => {
    const targets = new Set(state.edges.filter(edge => edge.source === source.nodeId).map(edge => edge.target));
    return state.nodes.filter(node => targets.has(node.id) && !node.data.knowledgeGroupId && node.data.role === 'assistant'
      && !node.data.pending && !node.data.error && node.data.content.trim());
  }));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return createPortal(
    <dialog ref={dialogRef} className="knowledge-source-preview" aria-labelledby={titleId} onClose={onClose}
      onMouseUp={event => event.stopPropagation()}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="knowledge-source-preview-card">
        <header>
          <h2 id={titleId}>出处预览</h2>
          <button type="button" aria-label="关闭出处预览" onClick={() => dialogRef.current?.close()}>×</button>
        </header>
        <div className="knowledge-source-preview-content">
          <section>
            <h3>原提问</h3>
            {renderContent(question?.data.content || source.label)}
          </section>
          {answers.map((answer, index) => (
            <section key={answer.id}>
              <h3>{answers.length > 1 ? `原回答 ${index + 1}` : '原回答'}</h3>
              {renderContent(answer.data.content)}
            </section>
          ))}
          {!answers.length && <p className="knowledge-source-preview-empty">暂无原回答</p>}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

export default function KnowledgeSources({ sources, renderContent, showLabel = true }: {
  sources: KnowledgeSource[];
  renderContent: RenderContent;
  showLabel?: boolean;
}) {
  const available = useStore(useShallow(state => sources.map(source =>
    state.nodes.some(node => node.id === source.nodeId && !node.data.knowledgeGroupId))));
  const [preview, setPreview] = useState<KnowledgeSource | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="knowledge-sources" aria-label="原问答出处">
      {showLabel && <strong>出处</strong>}
      {sources.map((source, index) => (
        <button
          key={source.nodeId}
          type="button"
          className="nodrag nopan"
          disabled={!available[index]}
          title={source.label}
          aria-haspopup="dialog"
          onClick={event => {
            triggerRef.current = event.currentTarget;
            setPreview(source);
          }}
        >{available[index] ? source.label : `${source.label}（已删除）`}</button>
      ))}
      {preview && <KnowledgeSourcePreview source={preview} renderContent={renderContent} onClose={() => {
        setPreview(null);
        triggerRef.current?.focus({ preventScroll: true });
      }} />}
    </div>
  );
}
