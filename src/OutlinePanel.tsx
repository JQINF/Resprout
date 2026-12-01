import { pendingAnswerLabel } from './node-utils.ts';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { MarkdownLine } from './Markdown.tsx';
import { plainPreview } from './branch-manager.ts';
import type { OutlineNode } from './branch-manager.ts';
import { multiModelGenerationKind } from './session.ts';
import type { ConversationNode } from './session.ts';

export const OUTLINE_COLLAPSED_KEY = 'resprout.outline-collapsed.v1';
const SCROLL_EDGE_FADE = 20;
const FOCUS_INDENT_DEPTH = 1;
const FOCUS_RADIUS_RATIO = 0.35;
const DEPTH_SAMPLE_WEIGHTS = [1, 4, 6, 4, 1];
const PANEL_CLOSE_MS = 120;
const CANVAS_INTERACTIONS = ['pointerdown', 'wheel', 'contextmenu', 'dragenter', 'keydown'] as const;

interface OutlinePanelProps {
  forest: OutlineNode[];
  nodeCount: number;
  statusMessage: string;
  resetKey: string;
  canvasRef: RefObject<HTMLElement | null>;
  onJump: (id: string) => void;
}

function nodeMeta(
  node: ConversationNode,
  contentPreview?: string,
): { kind: string; preview: string; source: string } {
  const interactive = node.data.role === 'interactive';
  const reference = node.data.role === 'reference';
  const kind = node.data.role === 'assistant'
    ? '回答'
    : interactive ? '交互'
      : reference ? (node.data.assetKind === 'image' ? '图片' : 'PDF')
        : node.data.nodeType === 'root' ? '根问题'
          : node.data.nodeType === 'interactive' ? '交互要求'
            : node.data.nodeType === 'multi' ? (multiModelGenerationKind(node.data) === 'interactive' ? '多模型交互' : '多模型回答')
              : node.data.nodeType === 'question' ? '追问' : '问题';
  const source = contentPreview || (interactive
    ? node.data.title || '交互解释'
    : reference ? node.data.fileName || 'PDF 文档'
      : node.data.content);
  const preview = plainPreview(source).slice(0, 400);
  return { kind, preview: preview || '空白节点', source: preview ? source : '空白节点' };
}

function OutlineIcon({ name }: { name: 'nodes' | 'chevron' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === 'nodes' ? <>
        <rect x="9" y="3" width="7" height="5" rx="1" />
        <rect x="2" y="16" width="7" height="5" rx="1" />
        <rect x="16" y="16" width="7" height="5" rx="1" />
        <path d="M12.5 8v4m-7 4v-2.5h14V16" />
      </> : <path d="m8 10 4 4 4-4" />}
    </svg>
  );
}

interface OutlineTreeNodeProps extends Pick<OutlinePanelProps, 'onJump'> {
  item: OutlineNode;
  depth: number;
  collapsedNodes: ReadonlySet<string>;
  onToggleNode: (id: string) => void;
}

function OutlineTreeNode({ item, depth, collapsedNodes, onToggleNode, onJump }: OutlineTreeNodeProps) {
  const childrenId = useId();
  const meta = nodeMeta(item.node, item.preview);
  const onlyChild = item.children.length === 1 ? item.children[0] : undefined;
  const answer = item.node.data.nodeType === 'question' && onlyChild?.node.data.role === 'assistant' ? onlyChild : undefined;
  const children = answer ? answer.children : item.children;
  const answerData = answer?.node.data;
  const answerPreview = answerData && plainPreview(answerData.content).slice(0, 400);
  const answerSource = answerData && (answerPreview
    ? answerData.content
    : answerData.error ? '回答失败' : answerData.pending ? pendingAnswerLabel(answerData.thinkingEnabled) : '暂无回答内容');
  const hasChildren = children.length > 0;
  const isCollapsed = collapsedNodes.has(item.id);
  return (
    <li
      className={`outline-node${depth === 0 ? ' is-root' : ''}${item.isMainline ? ' is-mainline' : ' is-side'}`}
      style={{ '--outline-depth': depth } as CSSProperties}
    >
      <div className={`outline-node-row${answer ? ' is-question-answer' : ''}`} data-depth={depth}>
        {hasChildren ? (
          <button
            type="button"
            className="outline-disclosure"
            aria-label={`${isCollapsed ? '展开' : '收起'}${meta.preview}`}
            aria-expanded={!isCollapsed}
            aria-controls={isCollapsed ? undefined : childrenId}
            onClick={() => onToggleNode(item.id)}
          ><OutlineIcon name="chevron" /></button>
        ) : <span className="outline-leaf" aria-hidden="true" />}
        <button
          type="button"
          className="outline-node-label"
          title={answer ? `追问 · ${meta.preview}\n回答 · ${answerPreview || answerSource}` : `${meta.kind} · ${meta.preview}`}
          onClick={() => onJump(answer?.id ?? item.id)}
        >
          <span className={item.node.data.role === 'assistant' ? 'outline-answer-text' : undefined}><MarkdownLine content={meta.source} /></span>
          {answerSource && <span className="outline-answer-preview"><strong>回答</strong> <MarkdownLine content={answerSource} /></span>}
        </button>
      </div>
      {hasChildren && !isCollapsed && (
        <ul className="outline-children" id={childrenId}>
          {children.map(child => <OutlineTreeNode
            key={child.id}
            item={child}
            depth={depth + 1}
            collapsedNodes={collapsedNodes}
            onToggleNode={onToggleNode}
            onJump={onJump}
          />)}
        </ul>
      )}
    </li>
  );
}

export default function OutlinePanel({ forest, nodeCount, statusMessage, resetKey, canvasRef, onJump }: OutlinePanelProps) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(OUTLINE_COLLAPSED_KEY) !== '0'; } catch { return true; }
  });
  const [closing, setClosing] = useState(false);
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(() => new Set());
  const bodyRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const dockButtonRef = useRef<HTMLButtonElement>(null);
  const focusPanelAfterOpening = useRef(false);
  const panelId = useId();

  useEffect(() => {
    setCollapsedNodes(new Set());
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [resetKey]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const tree = body.querySelector('.outline-forest');
    const rows = [...body.querySelectorAll<HTMLElement>('.outline-node-row')];
    const depths = rows.map(row => Number(row.dataset.depth));
    const alignToDepth = (depth: number) => {
      const startDepth = (Math.round(Math.max(0, depth - FOCUS_INDENT_DEPTH) * 100) / 100).toString();
      if (body.style.getPropertyValue('--outline-start-depth') !== startDepth) {
        body.style.setProperty('--outline-start-depth', startDepth);
      }
    };
    const depthAt = (point: number) => {
      let low = 0;
      let high = rows.length - 1;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (rows[middle]!.getBoundingClientRect().top <= point) low = middle;
        else high = middle;
      }
      const start = rows[low]!.getBoundingClientRect().top;
      const end = rows[high]!.getBoundingClientRect().top;
      if (end <= start) return depths[low]!;
      const fraction = Math.max(0, Math.min(1, (point - start) / (end - start)));
      const blend = fraction * fraction * (3 - 2 * fraction);
      return depths[low]! + (depths[high]! - depths[low]!) * blend;
    };
    const alignToScroll = () => {
      const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
      const scroll = Math.max(0, Math.min(maxScroll, body.scrollTop));
      body.style.setProperty('--outline-fade-top', `${Math.min(SCROLL_EDGE_FADE, scroll)}px`);
      body.style.setProperty('--outline-fade-bottom', `${Math.min(SCROLL_EDGE_FADE, maxScroll - scroll)}px`);
      if (!rows.length) return;

      const progress = maxScroll > 0 ? scroll / maxScroll : 0;
      const bounds = body.getBoundingClientRect();
      const first = rows[0]!.getBoundingClientRect().top;
      const last = rows[rows.length - 1]!.getBoundingClientRect().top;
      const center = Math.max(first, Math.min(last, bounds.top + bounds.height * progress));
      // Blend several nearby rows so small scrolls don't snap between indentation levels.
      const radius = Math.min(bounds.height * FOCUS_RADIUS_RATIO, center - first, last - center);
      let weightedDepth = 0;
      let totalWeight = 0;
      for (const [index, weight] of DEPTH_SAMPLE_WEIGHTS.entries()) {
        const position = (index / (DEPTH_SAMPLE_WEIGHTS.length - 1)) * 2 - 1;
        weightedDepth += depthAt(center + position * radius) * weight;
        totalWeight += weight;
      }
      alignToDepth(weightedDepth / totalWeight);
    };
    const alignToFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(':focus-visible')) return;
      const row = event.target.closest<HTMLElement>('.outline-node-row');
      if (row) alignToDepth(Number(row.dataset.depth));
    };

    alignToScroll();
    body.addEventListener('scroll', alignToScroll, { passive: true });
    body.addEventListener('focusin', alignToFocus);
    const observer = new ResizeObserver(alignToScroll);
    observer.observe(body);
    if (tree) observer.observe(tree);
    return () => {
      observer.disconnect();
      body.removeEventListener('scroll', alignToScroll);
      body.removeEventListener('focusin', alignToFocus);
    };
  }, [collapsed, collapsedNodes, forest]);

  const setPanelOpen = useCallback((open: boolean) => {
    setCollapsed(!open);
    setClosing(!open && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    try { localStorage.setItem(OUTLINE_COLLAPSED_KEY, open ? '0' : '1'); } catch {}
  }, []);

  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), PANEL_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [closing]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (collapsed || !canvas) return;
    const closeForCanvasInteraction = () => setPanelOpen(false);
    for (const type of CANVAS_INTERACTIONS) canvas.addEventListener(type, closeForCanvasInteraction, { capture: true, passive: true });
    return () => {
      for (const type of CANVAS_INTERACTIONS) canvas.removeEventListener(type, closeForCanvasInteraction, true);
    };
  }, [canvasRef, collapsed, setPanelOpen]);

  useEffect(() => {
    if (collapsed || !focusPanelAfterOpening.current) return;
    focusPanelAfterOpening.current = false;
    panelRef.current?.focus({ preventScroll: true });
  }, [collapsed]);

  function closeOnEscape(event: KeyboardEvent): void {
    if (collapsed || event.key !== 'Escape') return;
    event.stopPropagation();
    dockButtonRef.current?.focus({ preventScroll: true });
    setPanelOpen(false);
  }

  function toggleNode(id: string): void {
    setCollapsedNodes(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <>
      <button
        ref={dockButtonRef}
        type="button"
        className={`dock-outline${collapsed ? '' : ' is-open'}`}
        aria-label="大纲"
        title={`大纲 · ${statusMessage}`}
        aria-expanded={!collapsed}
        aria-controls={collapsed ? undefined : panelId}
        onClick={() => {
          focusPanelAfterOpening.current = collapsed;
          setPanelOpen(collapsed);
        }}
        onKeyDown={closeOnEscape}
      ><OutlineIcon name="nodes" /><span className="dock-label">大纲</span></button>
      {(!collapsed || closing) && createPortal(
        <aside
          ref={panelRef}
          id={panelId}
          className={`outline-shell outline-panel${closing ? ' is-closing' : ''}`}
          aria-label="思维导图大纲"
          tabIndex={-1}
          inert={closing}
          onKeyDown={closeOnEscape}
        >
          <div className="outline-header">
            <strong>大纲</strong>
            <span>{nodeCount} 个节点</span>
          </div>
          <nav ref={bodyRef} className="outline-body" aria-label="会话思维导图">
            {forest.length ? (
              <ul className="outline-forest">
                {forest.map(item => <OutlineTreeNode
                  key={item.id}
                  item={item}
                  depth={0}
                  collapsedNodes={collapsedNodes}
                  onToggleNode={toggleNode}
                  onJump={onJump}
                />)}
              </ul>
            ) : <div className="outline-empty">还没有节点</div>}
          </nav>
          <div className="outline-footer">
            <span>点击主题定位到画布</span>
          </div>
        </aside>,
        document.body,
      )}
    </>
  );
}
