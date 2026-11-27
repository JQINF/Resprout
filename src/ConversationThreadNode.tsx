import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import { Handle, Position, useOnViewportChange, useReactFlow } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import { createPortal } from 'react-dom';
import MarkdownContent from './Markdown.tsx';
import NodeCard from './NodeCard.tsx';
import NodeResizeCorners from './NodeResizeCorners.tsx';
import Select from './Select.tsx';
import { NodePinButton } from './NodePin.tsx';
import { buildQuoteSelection, quotePopupAboveScreenTop, quotePopupScreenStyle, QuoteHighlight, QuotePopup, useQuoteHighlights } from './quote.tsx';
import type { QuoteSelection } from './quote.tsx';
import { buildConversationThreads, conversationThreadId } from './conversation-thread.ts';
import { CHAIN_COLORS, chainColorIndex } from './chain-colors.ts';
import { ModelSettingsContext } from './model-settings-context.ts';
import { formatNodeTime } from './node-utils.ts';
import { useNodeScrollPosition } from './use-node-scroll-position.ts';
import { useStore } from './store.ts';
import type { ConversationNode, GenerationRunKind } from './session.ts';

function closestElement(target: EventTarget | null, selector: string): Element | null {
  return target instanceof Element ? target.closest(selector) : null;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

type ThreadMessageProps = {
  message: ConversationNode;
  root: ConversationNode;
  scrollTick: number;
  clipRef: RefObject<HTMLElement | null>;
  getNodeEl: () => Element | null;
};

function ThreadMessage({ message, root, scrollTick, clipRef, getNodeEl }: ThreadMessageProps) {
  const edges = useStore(state => state.edges);
  const askFromSelection = useStore(state => state.askFromSelection);
  const generateInteractiveFromSelection = useStore(state => state.generateInteractiveFromSelection);
  const addMultiModelFromSelection = useStore(state => state.addMultiModelFromSelection);
  const contentRef = useRef<HTMLDivElement>(null);
  const [quoteButton, setQuoteButton] = useState<QuoteSelection | null>(null);
  const [nodeRootEl, setNodeRootEl] = useState<Element | null>(null);
  const [copied, setCopied] = useState(false);
  const [viewportTick, setViewportTick] = useState(0);
  const { getViewport, screenToFlowPosition } = useReactFlow();
  const data = message.data;
  const isUser = data.role === 'user';
  const highlightChainOf = (highlightId: string) => {
    const edge = edges.find(item => item.data?.highlightId === highlightId);
    return edge ? CHAIN_COLORS[chainColorIndex(edges, edge)] ?? null : null;
  };
  const previewChain = CHAIN_COLORS[edges.filter(edge => edge.source === message.id && edge.data?.kind === 'probe').length % CHAIN_COLORS.length] ?? null;

  useOnViewportChange({ onChange: () => setViewportTick(tick => tick + 1) });
  useEffect(() => {
    setNodeRootEl(getNodeEl() ?? contentRef.current?.closest('.react-flow__node') ?? null);
  }, [getNodeEl]);

  const highlightBoxes = useQuoteHighlights({
    nodeId: message.id,
    contentRef,
    clipRef,
    highlights: data.highlights,
    content: data.content,
    pending: data.pending,
    enabled: !isUser,
    getNodeEl,
    viewportTick: scrollTick + viewportTick,
  });

  useEffect(() => {
    if (!quoteButton) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!closestElement(event.target, '.quote-popup')) setQuoteButton(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setQuoteButton(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [quoteButton]);

  function finishQuote() {
    window.getSelection()?.removeAllRanges();
    setQuoteButton(null);
  }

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
      nodePosition: root.position,
      getViewport,
      screenToFlowPosition,
    }));
  }

  function submitQuestion(question: string, prompt?: string | null) {
    if (!quoteButton) return;
    askFromSelection({
      sourceId: message.id,
      quote: quoteButton.sourceText,
      highlightQuote: quoteButton.text,
      textStart: quoteButton.textStart,
      anchor: quoteButton.anchor,
      question,
      prompt: prompt ?? null,
    });
    finishQuote();
  }

  function generateSelectionInteractive() {
    if (!quoteButton) return;
    void generateInteractiveFromSelection({
      sourceId: message.id,
      quote: quoteButton.sourceText,
      highlightQuote: quoteButton.text,
      textStart: quoteButton.textStart,
      anchor: quoteButton.anchor,
    });
    finishQuote();
  }

  function generateSelectionMulti(kind: GenerationRunKind) {
    if (!quoteButton) return;
    addMultiModelFromSelection({
      sourceId: message.id,
      quote: quoteButton.sourceText,
      highlightQuote: quoteButton.text,
      textStart: quoteButton.textStart,
      anchor: quoteButton.anchor,
    }, kind);
    finishQuote();
  }

  if (isUser) {
    return (
      <div className="thread-message thread-message-user" data-thread-message={message.id}>
        <div className="thread-user-bubble">{data.content}</div>
      </div>
    );
  }

  return (
    <div className="thread-message thread-message-assistant" data-thread-message={message.id}>
      <div ref={contentRef} className="thread-assistant-content nodrag nowheel" onMouseUp={handleContentMouseUp}>
        {data.content ? <MarkdownContent content={data.content} fitMath /> : data.pending ? (
          <div className="thinking-placeholder" role="status" aria-live="polite">
            <span className="thinking-status">正在生成回答…</span>
          </div>
        ) : ''}
        {(data.highlights ?? []).map(highlight => {
          const chain = highlightChainOf(highlight.id);
          return <QuoteHighlight key={highlight.id} boxes={highlightBoxes[highlight.id]} soft={chain?.soft} />;
        })}
        {quoteButton && <QuoteHighlight boxes={quoteButton.boxes} soft={previewChain?.soft} />}
        {data.error && <div className="node-error">{data.error}</div>}
        {quoteButton && nodeRootEl && createPortal(
          <QuotePopup
            key={`${quoteButton.textStart}:${quoteButton.text.length}`}
            style={quotePopupScreenStyle(nodeRootEl, quoteButton, getViewport)}
            aboveTop={quotePopupAboveScreenTop(nodeRootEl, quoteButton, getViewport)}
            sourceText={quoteButton.sourceText}
            onSubmit={submitQuestion}
            onGenerateInteractive={generateSelectionInteractive}
            onGenerateMulti={generateSelectionMulti}
            onCopy={() => { void copyText(quoteButton.sourceText); }}
          />,
          document.body,
        )}
      </div>
      <div className="thread-message-meta">
        <span>{data.model?.modelId ?? '回答'} · {formatNodeTime(data.createdAt)}</span>
        {data.content && <button type="button" className="node-copy nodrag" onClick={() => {
          void copyText(data.content).then(ok => {
            if (!ok) return;
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}>{copied ? '已复制' : '复制'}</button>}
      </div>
    </div>
  );
}

export function ThreadConversation({ rootId }: { rootId: string }) {
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const conversationRootIds = useStore(state => state.conversationRootIds);
  const providers = useStore(state => state.providers);
  const activeProvider = useStore(state => state.activeProvider);
  const pinnedNodeId = useStore(state => state.pinnedNodeId);
  const pinnedDockTick = useStore(state => state.pinnedDockTick);
  const appendConversationMessage = useStore(state => state.appendConversationMessage);
  const setNodeModel = useStore(state => state.setNodeModel);
  const pinNode = useStore(state => state.pinNode);
  const unpinNode = useStore(state => state.unpinNode);
  const openModelSettings = useContext(ModelSettingsContext);
  const [draft, setDraft] = useState('');
  const [scrollTick, setScrollTick] = useState(0);
  const [showLatest, setShowLatest] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const thread = useMemo(() => buildConversationThreads(nodes, edges, conversationRootIds)
    .find(item => item.rootId === rootId), [nodes, edges, conversationRootIds, rootId]);
  const messages = (thread?.messageIds.map(id => nodes.find(node => node.id === id)).filter((node): node is ConversationNode => Boolean(node)) ?? [])
    .filter(message => message.id !== rootId || Boolean(message.data.content || message.data.pending || message.data.error));
  const root = nodes.find(node => node.id === rootId);
  const tail = thread ? nodes.find(node => node.id === thread.tailId) : undefined;
  const selectedModel = thread?.model ?? activeProvider;
  const pending = Boolean(tail?.data.pending);
  const title = messages.find(message => message.data.role === 'user')?.data.content.trim() || '连续对话';
  const messageKey = thread?.messageIds.join('|') ?? '';
  const lastContent = tail?.data.content ?? '';
  const followKey = `${messageKey}\n${lastContent}`;
  const previousFollowKeyRef = useRef(followKey);
  const pinned = pinnedNodeId === rootId;
  const getNodeEl = useCallback(() => hostRef.current?.closest('.react-flow__node') ?? hostRef.current?.closest('.pinned-panel') ?? null, []);
  useNodeScrollPosition(conversationThreadId(rootId), scrollRef);

  useEffect(() => {
    const onReveal = (event: Event) => {
      const detail = (event as CustomEvent<{ rootId?: string; messageId?: string }>).detail;
      if (detail?.rootId !== rootId || !detail.messageId) return;
      const element = scrollRef.current;
      const target = element?.querySelector(`[data-thread-message="${CSS.escape(detail.messageId)}"]`);
      if (!element || !target) return;
      const elementRect = element.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      element.scrollTop = Math.max(0, element.scrollTop + targetRect.top - elementRect.top - 24);
    };
    window.addEventListener('resprout:reveal-thread-message', onReveal);
    return () => window.removeEventListener('resprout:reveal-thread-message', onReveal);
  }, [rootId]);

  useEffect(() => {
    const changed = previousFollowKeyRef.current !== followKey;
    previousFollowKeyRef.current = followKey;
    if (!changed || !autoFollowRef.current) return;
    const frame = requestAnimationFrame(() => {
      const element = scrollRef.current;
      if (element) element.scrollTop = element.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [followKey]);

  if (!thread || !root) return null;

  function scrollToLatest() {
    const element = scrollRef.current;
    if (!element) return;
    autoFollowRef.current = true;
    element.scrollTop = element.scrollHeight;
    setShowLatest(false);
  }

  function send() {
    const content = draft.trim();
    if (!content || pending) return;
    if (!selectedModel) {
      openModelSettings();
      return;
    }
    autoFollowRef.current = true;
    setDraft('');
    void appendConversationMessage(rootId, content);
  }

  return (
    <div ref={hostRef} className="thread-conversation">
      <header className="pinned-panel-head thread-header">
        <span className="thread-title" title={title}>{title}</span>
        {thread.hasParent ? (
          <span
            className="thread-model-label"
            title={selectedModel ? `已锁定模型 · ${selectedModel.modelId}` : '未配置模型'}
          >{selectedModel?.modelId ?? '未配置模型'}</span>
        ) : (
          <Select
            variant="compact"
            menuPlacement="bottom"
            ariaLabel="选择对话模型"
            placeholder="未配置模型"
            value={selectedModel ? `${selectedModel.providerId}::${selectedModel.modelId}` : ''}
            disabled={pending || !providers.length}
            options={providers.flatMap(provider => provider.modelIds.map(modelId => ({
              value: `${provider.id}::${modelId}`,
              label: modelId,
            })))}
            onChange={value => {
              if (!tail) return;
              const separator = value.indexOf('::');
              if (separator < 0) return;
              setNodeModel(tail.id, {
                providerId: value.slice(0, separator),
                modelId: value.slice(separator + 2),
              });
            }}
          />
        )}
        <NodePinButton
          pinned={pinned}
          title={pinned ? '取消固定' : '固定到左侧'}
          onToggle={() => { if (pinned) unpinNode(); else pinNode(rootId); }}
        />
      </header>
      <div className="thread-body">
        <div
          ref={scrollRef}
          className="thread-messages nodrag nowheel"
          aria-label="对话消息列表"
          onScroll={event => {
            const element = event.currentTarget;
            const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
            autoFollowRef.current = nearBottom;
            setShowLatest(!nearBottom);
            setScrollTick(tick => tick + 1);
          }}
        >
          {!messages.length && <div className="thread-empty">发送一条消息，开始对话</div>}
          {messages.map(message => (
            <ThreadMessage
              key={message.id}
              message={message}
              root={root}
              scrollTick={scrollTick + pinnedDockTick}
              clipRef={scrollRef}
              getNodeEl={getNodeEl}
            />
          ))}
        </div>
        {showLatest && <button type="button" className="thread-latest nodrag" onClick={scrollToLatest}>↓ 回到最新</button>}
      </div>
      <div className="thread-composer">
        <textarea
          className="nodrag nowheel"
          aria-label="继续当前对话"
          placeholder={messages.length ? '继续提问…' : '输入问题…'}
          value={draft}
          readOnly={pending}
          rows={1}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
        <button type="button" className="thread-send nodrag" disabled={pending || !draft.trim()} onClick={send}>{pending ? '回答中' : '发送'}</button>
      </div>
    </div>
  );
}

export default function ConversationThreadNode({ data, selected }: NodeProps<ConversationNode>) {
  const rootId = data.threadRootId ?? '';
  const pinnedNodeId = useStore(state => state.pinnedNodeId);
  const pinned = pinnedNodeId === rootId;
  if (!rootId) return null;
  if (pinned) {
    return (
      <div className="conversation-node assistant thread-node is-docked" aria-hidden="true">
        <Handle type="target" position={Position.Left} />
        <Handle type="source" position={Position.Right} id="right" className="docked-output" />
      </div>
    );
  }
  return (
    <div className={`conversation-node assistant thread-node${selected ? ' selected' : ''}`}>
      <Handle type="target" position={Position.Left} />
      <NodeResizeCorners id={rootId} minWidth={360} minHeight={320} />
      <NodeCard className="thread-node-card">
        <ThreadConversation rootId={rootId} />
      </NodeCard>
      <Handle type="source" position={Position.Right} id="right" />
      <Handle type="source" position={Position.Left} id="left" style={{ top: '75%', opacity: 0 }} title="拖到空白处新建分枝" />
    </div>
  );
}
