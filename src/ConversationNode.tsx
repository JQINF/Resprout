import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react';
import { Handle, Position, useOnViewportChange, useReactFlow } from '@xyflow/react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import MarkdownContent from './Markdown.tsx';
import NodeResizeCorners from './NodeResizeCorners.tsx';
import NodeCard from './NodeCard.tsx';
import Select from './Select.tsx';
import { NodePinButton } from './NodePin.tsx';
import { ModelSettingsContext } from './model-settings-context.ts';
import { formatNodeTime, pendingAnswerLabel } from './node-utils.ts';
import { useNodeResizeState } from './use-node-resize-state.ts';
import { useFocusOnVisible } from './use-focus-on-visible.ts';
import { useNodeScrollPosition } from './use-node-scroll-position.ts';
import { buildQuoteSelection, quotePopupAboveScreenTop, quotePopupScreenStyle, QuoteHighlight, QuotePopup, useQuoteHighlights } from './quote.tsx';
import type { QuoteSelection } from './quote.tsx';
import { CHAIN_COLORS, chainColorIndex } from './chain-colors.ts';
import { useStore } from './store.ts';
import { NODE_VERTICAL_GAP } from './session.ts';
import type { ConversationNodeData as NodeData, GenerationRunKind } from './session.ts';
import { canvasNodeSize } from './canvas-layout.ts';
import { copyText } from './clipboard.ts';
import { closestElement } from './dom-utils.ts';
import { DockIcon } from './DockIcon.tsx';
import { awaitViewportOperation, enqueueViewportTransition } from './viewport-transitions.ts';

type ScrollState = { top: number; height: number; visible: boolean };

function clearTimer(timer: { current: ReturnType<typeof setTimeout> | null }): void {
  if (timer.current !== null) clearTimeout(timer.current);
  timer.current = null;
}

type ConversationNodeProps = {
  id: string;
  data: NodeData;
  selected?: boolean;
  checkpoint?: boolean;
};

function QuoteViewportTracker({ onChange }: { onChange: () => void }) {
  useOnViewportChange({ onChange });
  return null;
}

export function ConversationNode({ id, data, selected, checkpoint = false }: ConversationNodeProps) {
  const openModelSettings = useContext(ModelSettingsContext);
  const updateNodeContent = useStore(state => state.updateNodeContent);
  const sendMessage = useStore(state => state.sendMessage);
  const askFromSelection = useStore(state => state.askFromSelection);
  const generateInteractiveFromRequest = useStore(state => state.generateInteractiveFromRequest);
  const generateInteractiveFromSelection = useStore(state => state.generateInteractiveFromSelection);
  const addMultiModelFromSelection = useStore(state => state.addMultiModelFromSelection);
  const setNodeModel = useStore(state => state.setNodeModel);
  const providers = useStore(state => state.providers);
  const activeProvider = useStore(state => state.activeProvider);
  const nodePosition = useStore(state => state.nodes.find(node => node.id === id)?.position);
  const parentEdge = useStore(state => state.edges.find(edge => edge.target === id));
  const grandProbe = useStore(state => parentEdge
    ? state.edges.find(edge => edge.target === parentEdge.source && edge.data?.kind === 'probe')
    : null);
  const edges = useStore(useShallow(state => state.edges.filter(edge => edge.data?.kind === 'probe')));
  const { getViewport, setCenter, screenToFlowPosition } = useReactFlow();
  const contentRef = useRef<HTMLDivElement>(null);
  const questionInputRef = useRef<HTMLTextAreaElement>(null);
  const [nodeRootEl, setNodeRootEl] = useState<Element | null>(null);
  const [quoteButton, setQuoteButton] = useState<QuoteSelection | null>(null);
  const [scrollState, setScrollState] = useState<ScrollState>({ top: 0, height: 0, visible: false });
  const isAssistant = data.role === 'assistant';
  const selectedModel = data.model ?? activeProvider;
  const selectedModelValue = selectedModel ? `${selectedModel.providerId}::${selectedModel.modelId}` : '';
  const selectedModelId = selectedModel?.modelId;
  const selectedModelAvailable = selectedModelId !== undefined
    && providers.some(provider => provider.id === selectedModel?.providerId && provider.modelIds.includes(selectedModelId));
  const answerModelLabel = data.model?.modelId ?? '';
  const kindLabel = isAssistant
    ? `回答${answerModelLabel ? ` · ${answerModelLabel}` : ''}`
    : data.nodeType === 'root' ? '根问题' : data.nodeType === 'interactive' ? '交互' : data.nodeType === 'question' ? '追问' : '问题';
  const incomingProbe = parentEdge?.data.kind === 'probe' ? parentEdge : null;
  const chain = isAssistant
    ? (grandProbe ? CHAIN_COLORS[chainColorIndex(edges, grandProbe)] ?? null : null)
    : (incomingProbe ? CHAIN_COLORS[chainColorIndex(edges, incomingProbe)] ?? null : null);
  const previewChain = CHAIN_COLORS[
    edges.filter(edge => edge.source === id && edge.data?.kind === 'probe').length % CHAIN_COLORS.length
  ] ?? null;
  const highlightChainOf = (highlightId: string) => {
    const edge = edges.find(item => item.data?.highlightId === highlightId);
    return edge ? CHAIN_COLORS[chainColorIndex(edges, edge)] ?? null : null;
  };

  useEffect(() => {
    setNodeRootEl(contentRef.current?.closest('.react-flow__node') ?? null);
  }, []);

  const [, setViewportTick] = useState(0);
  const onQuoteViewportChange = useCallback(() => setViewportTick(tick => tick + 1), []);

  function quotePopupStyle(): CSSProperties {
    if (!nodeRootEl || !quoteButton) return {};
    return quotePopupScreenStyle(nodeRootEl, quoteButton, getViewport);
  }

  function updateScrollState() {
    const el = contentRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const visible = max > 1;
    const height = visible ? Math.max(24, (el.clientHeight / el.scrollHeight) * el.clientHeight) : 0;
    const top = visible ? (el.scrollTop / max) * (el.clientHeight - height) : 0;
    setScrollState(current => current.visible === visible
      && Math.abs(current.top - top) < 0.5
      && Math.abs(current.height - height) < 0.5
      ? current
      : { top, height, visible });
  }

  function onScrollbarMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
    const el = contentRef.current;
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    const move = (moveEvent: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      const thumbH = Math.max(24, (el.clientHeight / el.scrollHeight) * el.clientHeight);
      const ratio = (moveEvent.clientY - rect.top - thumbH / 2) / (el.clientHeight - thumbH);
      el.scrollTop = Math.max(0, Math.min(1, ratio)) * (el.scrollHeight - el.clientHeight);
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    move(event.nativeEvent);
  }
  const [editing, setEditing] = useState(!data.content || Boolean(data.autoFocus));
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const isEdgeQuestion = data.nodeType === 'question';
  const [questionDraft, setQuestionDraft] = useState(() => isEdgeQuestion && !checkpoint && (!data.content || Boolean(data.autoFocus)));
  const [questionExpanded, setQuestionExpanded] = useState(false);
  const [questionClosing, setQuestionClosing] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const questionHoveredRef = useRef(false);
  const questionHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const questionCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const questionCollapsed = checkpoint && isEdgeQuestion && !questionDraft && !questionExpanded && Boolean(data.content);
  const { resizing, onResizeStart, onResizeEnd } = useNodeResizeState();
  const pinned = useStore(state => state.pinnedNodeId === id);
  const pinNode = useStore(state => state.pinNode);
  const highlightBoxes = useQuoteHighlights({
    nodeId: id,
    contentRef,
    highlights: data.highlights,
    content: data.content,
    pending: data.pending,
    enabled: !pinned,
  });

  useFocusOnVisible(questionInputRef, editing);
  useNodeScrollPosition(id, contentRef, isAssistant && !pinned);

  useEffect(() => () => {
    clearTimer(questionHoverTimer);
    clearTimer(questionCloseTimer);
  }, []);

  function scheduleQuestionExpansion(event: ReactMouseEvent<HTMLDivElement>) {
    questionHoveredRef.current = true;
    if (!isEdgeQuestion || questionDraft) return;
    clearTimer(questionCloseTimer);
    setQuestionClosing(false);
    if (questionExpanded) return;
    clearTimer(questionHoverTimer);
    if (event.buttons) return;
    questionHoverTimer.current = setTimeout(() => setQuestionExpanded(true), 240);
  }

  function collapseQuestion() {
    questionHoveredRef.current = false;
    clearTimer(questionHoverTimer);
    if (!checkpoint || modelMenuOpen || !isEdgeQuestion || questionDraft || !questionExpanded) return;
    clearTimer(questionCloseTimer);
    setQuestionClosing(true);
    questionCloseTimer.current = setTimeout(() => {
      setQuestionExpanded(false);
      setQuestionClosing(false);
    }, 150);
  }

  useEffect(() => {
    if (!modelMenuOpen && checkpoint && !questionHoveredRef.current) collapseQuestion();
  }, [modelMenuOpen, checkpoint]);

  async function copyContent() {
    if (!data.content) return;
    const ok = await copyText(data.content);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } else {
      setCopyFailed(true);
      setTimeout(() => setCopyFailed(false), 3000);
    }
  }

  useEffect(() => {
    if (!quoteButton) return;
    const onDocPointerDown = (event: PointerEvent) => {
      if (!closestElement(event.target, '.quote-popup')) finishQuote();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finishQuote();
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [quoteButton]);

  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl) return;
    const update = () => window.requestAnimationFrame(updateScrollState);
    contentEl.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(updateScrollState);
    observer.observe(contentEl);
    return () => {
      contentEl.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    updateScrollState();
  }, [data.content, highlightBoxes]);

  function handleContentMouseUp(event: ReactMouseEvent<HTMLDivElement>) {
    if (closestElement(event.target, '.quote-popup')) return;
    const contentEl = contentRef.current;
    if (!contentEl) {
      setQuoteButton(null);
      return;
    }
    setQuoteButton(buildQuoteSelection({
      eventTarget: event.target,
      contentEl,
      nodePosition: nodePosition ?? null,
      getViewport,
      screenToFlowPosition,
    }));
  }

  function finishQuote() {
    window.getSelection()?.removeAllRanges();
    setQuoteButton(null);
  }

  function revealNode(nodeId: string) {
    requestAnimationFrame(() => {
      const node = useStore.getState().nodes.find(item => item.id === nodeId);
      if (!node) return;
      const size = canvasNodeSize(node);
      const width = node.measured?.width ?? size.width;
      const height = node.measured?.height ?? size.height;
      const { x: viewX, y: viewY, zoom } = getViewport();
      const left = -viewX / zoom;
      const top = -viewY / zoom;
      const margin = 8;
      const visible = node.position.x >= left + margin
        && node.position.y >= top + margin
        && node.position.x + width <= left + window.innerWidth / zoom - margin
        && node.position.y + height <= top + window.innerHeight / zoom - margin;
      if (visible) return;
      const sessionId = useStore.getState().session.id;
      void enqueueViewportTransition(sessionId, async () => {
        if (useStore.getState().session.id !== sessionId) return;
        await awaitViewportOperation(sessionId,
          setCenter(node.position.x + width / 2, node.position.y + height / 2, { zoom, duration: 260 }));
      });
    });
  }

  function submitQuestion(question: string, prompt?: string | null) {
    if (!quoteButton) return;
    const questionId = askFromSelection({
      sourceId: id,
      quote: quoteButton.sourceText,
      highlightQuote: quoteButton.text,
      textStart: quoteButton.textStart,
      anchor: quoteButton.anchor,
      question,
      prompt: prompt ?? null,
    });
    finishQuote();
    revealNode(questionId);
  }

  async function copySelection() {
    if (!quoteButton) return;
    await copyText(quoteButton.sourceText);
  }

  function generateSelectionInteractive() {
    if (!quoteButton) return;
    void generateInteractiveFromSelection({
      sourceId: id,
      quote: quoteButton.sourceText,
      highlightQuote: quoteButton.text,
      textStart: quoteButton.textStart,
      anchor: quoteButton.anchor,
    });
    finishQuote();
  }

  function generateSelectionMulti(kind: GenerationRunKind) {
    if (!quoteButton) return;
    const multiId = addMultiModelFromSelection({
      sourceId: id,
      quote: quoteButton.sourceText,
      highlightQuote: quoteButton.text,
      textStart: quoteButton.textStart,
      anchor: quoteButton.anchor,
    }, kind);
    finishQuote();
    revealNode(multiId);
  }

  function branchQuestion() {
    const parent = incomingProbe ?? parentEdge;
    if (!parent) return;
    const state = useStore.getState();
    const current = state.nodes.find(node => node.id === id);
    const source = state.nodes.find(node => node.id === parent.source);
    if (!current || !source) return;
    const currentSize = canvasNodeSize(current);
    const belowTopLeft = { x: current.position.x, y: current.position.y + currentSize.height + NODE_VERTICAL_GAP };
    if (incomingProbe) {
      const highlight = source.data.highlights?.find(item => item.id === incomingProbe.data.highlightId);
      const questionId = askFromSelection({
        sourceId: incomingProbe.source,
        quote: incomingProbe.data?.quote ?? '',
        highlightQuote: highlight?.quote ?? incomingProbe.data?.quote ?? '',
        textStart: highlight?.textStart ?? null,
        anchor: highlight?.anchor ?? incomingProbe.data?.anchor ?? null,
        question: '',
        reuseHighlightId: highlight?.id ?? null,
        preferredPosition: belowTopLeft,
      });
      revealNode(questionId);
      return;
    }
    const questionId: unknown = useStore.getState().addNode({
      x: belowTopLeft.x + currentSize.width / 2,
      y: belowTopLeft.y + 60,
    }, source.id);
    if (typeof questionId === 'string') revealNode(questionId);
  }

  if (pinned) {
    return (
      <div className={`conversation-node ${isAssistant ? 'assistant' : 'question'} is-docked`} aria-hidden="true">
        {!checkpoint && <Handle type="target" position={Position.Left} />}
        {!checkpoint && <Handle type="source" position={Position.Right} id="right" className="docked-output" />}
        {isAssistant && !checkpoint && (
          <Handle
            type="source"
            position={Position.Left}
            id="left"
            style={{ top: '75%', opacity: 0 }}
          />
        )}
      </div>
    );
  }

  return (
    <>
      {quoteButton && <QuoteViewportTracker onChange={onQuoteViewportChange} />}
      <div
        className={`conversation-node ${isAssistant ? 'assistant' : 'question'} ${selected ? 'selected' : ''} ${resizing ? 'is-resizing' : ''} ${isEdgeQuestion ? 'edge-question' : ''} ${questionCollapsed ? 'is-collapsed' : 'is-expanded'} ${questionClosing ? 'is-closing' : ''}`}
        onMouseEnter={scheduleQuestionExpansion}
        onMouseMove={scheduleQuestionExpansion}
        onMouseLeave={collapseQuestion}
      >
        {!checkpoint && <Handle type="target" position={Position.Left} />}
        {questionCollapsed && (
          <button
            type="button"
            className={`question-collapsed-mark${checkpoint ? ' nodrag' : ''}`}
            style={{ '--question-dot-color': chain?.stroke ?? '#86a18b' } as CSSProperties}
            aria-label="展开追问"
            title={data.content}
            onClick={() => {
              clearTimer(questionHoverTimer);
              setQuestionExpanded(true);
            }}
          />
        )}
        {isAssistant ? (
          <div className="node-kind">{kindLabel}</div>
        ) : (
          <div className="node-head">
            <div className="node-kind">{kindLabel}</div>
            <span className="node-model-picker nodrag nowheel nopan">
              <Select
                variant="compact"
                ariaLabel="选择回答模型"
                placeholder="未配置模型"
                value={selectedModelValue}
                disabled={data.pending || !providers.length}
                onOpenChange={setModelMenuOpen}
                options={[
                  ...(selectedModel && !selectedModelAvailable ? [{ value: selectedModelValue, label: `${selectedModel.modelId}（不可用）` }] : []),
                  ...providers.flatMap(provider => provider.modelIds.map(modelId => ({
                    value: `${provider.id}::${modelId}`,
                    label: modelId,
                  }))),
                ]}
                onChange={value => {
                  const separator = value.indexOf('::');
                  if (separator < 0) return;
                  setNodeModel(id, {
                    providerId: value.slice(0, separator),
                    modelId: value.slice(separator + 2),
                  });
                }}
              />
            </span>
          </div>
        )}
        {isAssistant && <NodeResizeCorners id={id} onResizeStart={onResizeStart} onResizeEnd={onResizeEnd} />}
        <NodeCard
          className={isAssistant ? 'assistant' : 'question'}
          style={chain ? { background: chain.fill, borderColor: chain.border } : undefined}
          frameAction={isAssistant ? <>
            <NodePinButton pinned={false} title="固定到左侧" onToggle={() => pinNode(id)} />
            {!!data.knowledgeSources?.length && data.knowledgeGroupId && (
              <button
                type="button" className="knowledge-result-delete nodrag nopan"
                aria-label="删除提炼结果" title="删除提炼结果"
                onClick={() => {
                  const group = useStore.getState().session.knowledgeGroups?.find(item => item.id === data.knowledgeGroupId);
                  if (group && window.confirm(`删除「${group.title}」及其中的节点和后续追问？此操作不可撤销。`)) {
                    useStore.getState().deleteKnowledgeGroup(group.id);
                  }
                }}
              ><DockIcon name="trash" /></button>
            )}
          </> : undefined}
        >
          {isAssistant ? (
          <div className="answer-wrap">
            <div ref={contentRef} className="answer-content nodrag nowheel" onMouseUp={handleContentMouseUp}>
              {data.content ? <MarkdownContent content={data.content} fitMath knowledgeSources={data.knowledgeSources} /> : data.pending ? (
                <div className="thinking-placeholder" role="status" aria-live="polite">
                  <span className="thinking-status">{pendingAnswerLabel(data.thinkingEnabled)}</span>
                </div>
              ) : ''}
            {(data.highlights ?? []).map(highlight => {
              const highlightChain = highlightChainOf(highlight.id);
              return (
                <QuoteHighlight
                  key={highlight.id}
                  boxes={highlightBoxes[highlight.id]}
                  soft={highlightChain?.soft}
                />
              );
            })}
            {quoteButton && (
              <QuoteHighlight
                boxes={quoteButton.boxes}
                soft={previewChain?.soft}
              />
            )}
            {quoteButton && nodeRootEl && createPortal(
              <QuotePopup
                key={`${quoteButton.textStart}:${quoteButton.text.length}`}
                style={quotePopupStyle()}
                aboveTop={quotePopupAboveScreenTop(nodeRootEl, quoteButton, getViewport)}
                sourceText={quoteButton.sourceText}
                onSubmit={submitQuestion}
                onGenerateInteractive={generateSelectionInteractive}
                onGenerateMulti={generateSelectionMulti}
                onCopy={copySelection}
              />,
              document.body,
            )}
            </div>
            {scrollState.visible && (
              <div className="fake-scrollbar nodrag" onMouseDown={onScrollbarMouseDown}>
                <div className="fake-thumb" style={{ top: scrollState.top, height: scrollState.height }} />
              </div>
            )}
          </div>
        ) : (
          <>
            {editing || !data.content ? (
              <textarea
                ref={questionInputRef}
                className="nodrag nowheel"
                aria-label="节点内容"
                value={data.content}
                readOnly={data.pending}
                placeholder={data.nodeType === 'interactive' ? '输入互动要求' : '输入问题'}
                onChange={event => updateNodeContent(id, event.target.value)}
                onBlur={() => setEditing(false)}
                onKeyDown={event => {
                  if (data.pending || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (data.content.trim() && !selectedModel) {
                    openModelSettings();
                    return;
                  }
                  setEditing(false);
                  if (isEdgeQuestion) setQuestionDraft(false);
                  if (data.nodeType === 'interactive') void generateInteractiveFromRequest(id);
                  else void sendMessage(id);
                }}
                rows={1}
              />
            ) : (
              <div
                className={`question-content nodrag nowheel ${isEdgeQuestion && !questionDraft ? 'is-readonly' : ''}`}
                role="textbox"
                aria-label="节点内容"
                aria-readonly="true"
                tabIndex={0}
                title={isEdgeQuestion && !questionDraft ? '通过分叉新建追问' : '点击编辑'}
                onClick={() => { if (!data.pending && (!isEdgeQuestion || questionDraft)) setEditing(true); }}
                onKeyDown={event => {
                  if (data.pending || (isEdgeQuestion && !questionDraft) || (event.key !== 'Enter' && event.key !== ' ')) return;
                  event.preventDefault();
                  setEditing(true);
                }}
              >
                <MarkdownContent content={data.content} />
              </div>
            )}
            <div className="enter-hint">
              <span className="enter-hint-ghost" aria-hidden="true">{data.nodeType === 'interactive' ? 'Enter 生成交互 · Shift+Enter 换行' : 'Enter 发送 · Shift+Enter 换行'}</span>
              <span className="enter-hint-text">{data.pending ? (data.nodeType === 'interactive' ? '正在生成交互…' : '正在等待回答…') : editing || !data.content ? (data.nodeType === 'interactive' ? 'Enter 生成交互 · Shift+Enter 换行' : 'Enter 发送 · Shift+Enter 换行') : isEdgeQuestion && !questionDraft ? '通过分叉新建追问' : '点击编辑'}</span>
            </div>
          </>
        )}
        {data.error && <div className="node-error">{data.error}</div>}
        </NodeCard>
        <div className="node-footer">
          <span className="node-time">{formatNodeTime(data.createdAt)}</span>
           {isEdgeQuestion && !questionDraft && (
            <button
              type="button"
              className="node-copy nodrag"
              title={incomingProbe ? '基于同一选区新建追问' : '基于同一来源新建追问'}
              onClick={branchQuestion}
            >分叉</button>
          )}
          {data.content?.trim() && (
            <button
              type="button"
              className="node-copy nodrag"
              onPointerDownCapture={event => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                void copyContent();
              }}
              onMouseDown={event => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                void copyContent();
              }}
              onClick={() => void copyContent()}
            >{copied ? '已复制' : copyFailed ? '复制失败' : '复制'}</button>
          )}
        </div>
        {!checkpoint && <Handle type="source" position={Position.Right} id="right" />}
        {isAssistant && !checkpoint && (
          <Handle
            type="source"
            position={Position.Left}
            id="left"
            style={{ top: '75%', opacity: 0 }}
            title="拖到空白处新建追问"
          />
        )}
      </div>
    </>
  );
}
