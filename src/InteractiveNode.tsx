import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import MarkdownContent from './Markdown.tsx';
import EmbeddedInteractiveFrame from './EmbeddedInteractiveFrame.tsx';
import type { InteractiveScopedCheckSummary } from './interactive-verification.ts';
import { INTERACTIVE_MESSAGE_TYPES } from './interactive-protocol.ts';
import NodeResizeCorners from './NodeResizeCorners.tsx';
import NodeCard from './NodeCard.tsx';
import {
  DEFAULT_INTERACTIVE_SIZE,
  DEFAULT_INTERACTIVE_SPLIT_RATIO,
  INTERACTIVE_ERROR_BAR_INSET,
  interactiveNodeSize,
  interactiveSplitFromSize,
} from './session.ts';
import type { ConversationNode, ConversationNodeData, InteractiveAgentActivity, InteractiveAgentToolActivity } from './session.ts';
import { formatNodeTime, styleDimension } from './node-utils.ts';
import { useNodeResizeState } from './use-node-resize-state.ts';
import { useNodeScrollPosition } from './use-node-scroll-position.ts';
import { useStore } from './store.ts';

function failureTitle(data: ConversationNodeData): string {
  if (data.cancelled && !data.content) return '本次生成已取消';
  if (data.generationDiagnostic?.stage === 'provider') return '交互生成服务失败';
  switch (data.issueCodes?.[0]) {
    case 'runtime-error': return '脚本执行失败';
    case 'empty-content': return '页面缺少可见内容';
    case 'navigation-unload': return '页面发生非法跳转';
    case 'output-truncated': return '模型输出被截断';
    case 'output-invalid': return '模型输出格式错误';
    case 'output-oversize': return '模型输出过大';
    case 'check-unavailable': return '页面加载超时';
    default: return data.generationDiagnostic?.stage === 'check' ? '交互页面未通过运行检查' : '交互内容生成失败';
  }
}

function failureDescription(data: ConversationNodeData): string {
  if (data.cancelled && !data.content) return '可调整要求后重试。';
  if (data.generationDiagnostic?.stage === 'provider') return '模型服务暂不可用，未修改页面内容，可稍后重试。';
  if (data.issueCodes?.[0] === 'check-unavailable') return '页面未能在限定时间内完成加载检查，未修改候选内容；可重试。';
  return '可查看右侧来源说明后重试，或导出诊断获取详细信息。';
}

function ScopedCheckView({ title, check }: { title: string; check?: InteractiveScopedCheckSummary }) {
  if (!check) return null;
  const status = check.status === 'supported' ? '支持' : check.status === 'contradicted' ? '发现矛盾' : check.status === 'not_applicable' ? '不适用' : '无法确认';
  return (
    <div className="interactive-verification-check">
      <strong>{title} · {status}</strong>
      <span>{check.summary}</span>
      {check.observationIds.length > 0 && <small>页面证据：{check.observationIds.join('、')}</small>}
      {check.relationshipIds.length > 0 && <small>关系：{check.relationshipIds.join('、')}</small>}
    </div>
  );
}

const GENERATION_PHASE_LABEL: Record<string, { title: string; detail: string }> = {
  generation: { title: 'Agent 正在制作交互内容…', detail: '模型输出、工具调用和执行结果会实时显示' },
  experiment: { title: 'Agent 正在自查交互效果…', detail: '页面仅供预览，Agent 的操作与观察会实时显示' },
  check: { title: '正在检查运行状态…', detail: '确认页面能加载、首屏有可见内容且没有脚本错误' },
};

const TOOL_ACTIVITY_LABEL: Record<string, string> = {
  write_artifact: '写入作品',
  read_artifact: '回读作品',
  preview: '加载页面预览',
  act: '操作自查页面',
  submit_artifact: '提交自查结论',
};

function activityValue(value: unknown, limit = 2400): string {
  let text: string;
  if (typeof value === 'string') text = value;
  else {
    try { text = JSON.stringify(value, null, 2) ?? String(value); } catch { text = String(value); }
  }
  return text.length > limit ? `${text.slice(0, limit)}\n… 后续 ${text.length - limit} 字符已省略` : text;
}

function activityArguments(activity: InteractiveAgentToolActivity): Record<string, unknown> {
  return typeof activity.arguments === 'object' && activity.arguments !== null && !Array.isArray(activity.arguments)
    ? activity.arguments as Record<string, unknown>
    : {};
}

function toolActivitySummary(activity: InteractiveAgentToolActivity): string {
  const args = activityArguments(activity);
  switch (activity.name) {
    case 'write_artifact': return `写入完整 HTML 与知识说明，HTML 约 ${String(args.htmlCharacters ?? 0)} 字符`;
    case 'read_artifact': return '读取当前版本源码与知识说明，核对需要修改的内容';
    case 'preview': return '在 1200×800 视口全新加载当前作品，采集首屏状态与截图';
    case 'act': {
      const action = String(args.action ?? '操作');
      const selector = String(args.selector ?? '');
      const value = String(args.value ?? '');
      return `执行 ${action}${selector ? `：${selector}` : ''}${value ? `，值：${value}` : ''}`;
    }
    case 'submit_artifact': return '提交视觉、语义自查结论与未确认事项';
    default: return `调用 ${activity.name}`;
  }
}

function AgentActivityView({ activity }: { activity: InteractiveAgentActivity }) {
  if (activity.kind === 'message') {
    return (
      <article className="interactive-agent-message">
        <div className="interactive-agent-activity-head"><strong>Agent 实时输出</strong></div>
        {activity.thinking && <section><h4>思考</h4><pre>{activity.thinking}</pre></section>}
        {activity.text && <section><h4>回复</h4><pre>{activity.text}</pre></section>}
      </article>
    );
  }
  const statusLabel = activity.status === 'running' ? '执行中' : activity.status === 'done' ? '已完成' : '失败';
  return (
    <article className={`interactive-agent-tool is-${activity.status}`}>
      <div className="interactive-agent-activity-head">
        <span className="interactive-agent-status-dot" />
        <strong>{TOOL_ACTIVITY_LABEL[activity.name] ?? activity.name}</strong>
        <span>{statusLabel}</span>
      </div>
      <p>{toolActivitySummary(activity)}</p>
      {activity.error && <div className="interactive-agent-tool-error">{activity.error}</div>}
      <details>
        <summary>参数与结果</summary>
        <pre>{activityValue({ arguments: activity.arguments, ...(activity.result !== undefined ? { result: activity.result } : {}), ...(activity.error !== undefined ? { error: activity.error } : {}) })}</pre>
      </details>
    </article>
  );
}

export default function InteractiveNode({ id, data, selected }: NodeProps<ConversationNode>) {
  const regenerateInteractive = useStore(state => state.regenerateInteractive);
  const cancelInteractiveGeneration = useStore(state => state.cancelInteractiveGeneration);
  const exportInteractiveDiagnostic = useStore(state => state.exportInteractiveDiagnostic);
  const frameRef = useRef<HTMLDivElement>(null);
  const explanationRef = useRef<HTMLDivElement>(null);
  const activityFeedRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const [splitRatio, setSplitRatio] = useState(DEFAULT_INTERACTIVE_SPLIT_RATIO);
  const [frameError, setFrameError] = useState<{ message: string } | null>(null);
  const errorBarRef = useRef<HTMLDivElement>(null);
  // 错误条占位：按实际渲染高度补偿节点高度（封顶预算内），iframe 视口保持 3:2。
  const [errorBarHeight, setErrorBarHeight] = useState(0);
  const { resizing, onResizeStart, onResizeEnd } = useNodeResizeState();
  useNodeScrollPosition(id, explanationRef);
  const topInset = frameError ? Math.min(64, Math.max(INTERACTIVE_ERROR_BAR_INSET, errorBarHeight)) : 0;
  const topInsetRef = useRef(topInset);
  topInsetRef.current = topInset;
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;

  // 展示 iframe 在检查窗口之后出现的错误：只提示具体错误和重新生成入口，不自动开启修复。
  useEffect(() => {
    setFrameError(null);
  }, [data.content, data.embeddedPreview?.html]);

  useEffect(() => {
    const feed = activityFeedRef.current;
    if (!feed || !data.pending) return;
    feed.scrollTop = feed.scrollHeight;
  }, [data.agentActivities, data.pending, data.embeddedPreview]);

  useLayoutEffect(() => {
    if (!frameError) {
      setErrorBarHeight(0);
      return;
    }
    const element = errorBarRef.current;
    if (!element) return;
    const measured = Math.round(element.getBoundingClientRect().height);
    setErrorBarHeight(current => (measured > 0 && Math.abs(current - measured) > 0.5 ? measured : current));
  }, [frameError]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const message = event.data as { type?: string; message?: string } | null;
      if (!message || message.type !== INTERACTIVE_MESSAGE_TYPES.displayError) return;
      setFrameError({ message: String(message.message || '页面脚本运行失败').slice(0, 300) });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  function downloadDiagnostics() {
    const exported = exportInteractiveDiagnostic(id);
    if (!exported) return;
    const url = URL.createObjectURL(new Blob([exported.json], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exported.filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function syncSplitRatio(width: number, height: number) {
    setSplitRatio(interactiveSplitFromSize(width, height, topInsetRef.current));
  }

  // 统一几何入口：初始挂载、存档恢复、错误条出现/消失时，把节点尺寸归一到
  // “iframe 视口 3:2 + 外层装饰预留”。旧的非规范存档尺寸会被温和归一化，内容与分栏偏好保留。
  // 规则：当前尺寸若已符合“用户分栏占比 + 当前状态条占位”的计划则不动；
  // 若只符合上一状态条占位的计划（错误条出现/消失），保留分栏只补高度；
  // 否则视为外部/存档尺寸，从中反推用户分栏后归一化。
  useLayoutEffect(() => {
    const node = useStore.getState().nodes.find(item => item.id === id);
    if (!node) return;
    const width = node.measured?.width ?? styleDimension(node.style?.width) ?? DEFAULT_INTERACTIVE_SIZE.width;
    const height = node.measured?.height ?? styleDimension(node.style?.height) ?? DEFAULT_INTERACTIVE_SIZE.height;
    const inset = topInsetRef.current;
    const planned = interactiveNodeSize(width, splitRatioRef.current, inset);
    const matchesPlan = Math.abs(planned.width - width) <= 1.5 && Math.abs(planned.height - height) <= 1.5;
    let split = splitRatioRef.current;
    if (!matchesPlan) {
      const previousInsetPlan = interactiveNodeSize(width, splitRatioRef.current, 0);
      const matchesPreviousInset = Math.abs(previousInsetPlan.width - width) <= 1.5
        && Math.abs(previousInsetPlan.height - height) <= 1.5;
      if (!matchesPreviousInset) {
        split = interactiveSplitFromSize(width, height, inset);
        if (Math.abs(split - splitRatioRef.current) > 0.001) setSplitRatio(split);
      }
    }
    const next = interactiveNodeSize(width, split, inset);
    // 约 1 个 CSS 像素以内的舍入差不再回写，避免测量/回写反馈循环。
    if (Math.abs(next.width - width) <= 1.5 && Math.abs(next.height - height) <= 1.5) return;
    useStore.getState().onNodesChange([{
      id,
      type: 'dimensions',
      resizing: false,
      setAttributes: true,
      dimensions: next,
    }]);
  }, [id, topInset]);

  useLayoutEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    let frame: number | null = null;
    let pending: { width: number; height: number } | null = null;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      // 零尺寸（隐藏/未挂载）延迟绘制与通知，不回写 NaN。
      if (width < 0.5 || height < 0.5) return;
      const next = { width, height };
      pending = next;
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const value = pending;
        pending = null;
        if (!value) return;
        setFrameSize(current => Math.abs(current.width - value.width) < 0.5 && Math.abs(current.height - value.height) < 0.5 ? current : value);
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      pending = null;
    };
  }, [data.content, data.embeddedPreview?.html]);

  const hasEmbeddedFrame = Boolean(data.pending || data.embeddedPreview || data.content);

  return (
    <>
      <div className={`conversation-node assistant interactive-node ${selected ? 'selected' : ''} ${resizing ? 'is-resizing' : ''}`}>
        <Handle type="target" position={Position.Left} />
        <div className="node-kind">交互解释{data.model?.modelId ? ` · ${data.model.modelId}` : ''}</div>
        <button
          type="button"
          className="interactive-regenerate nodrag"
          disabled={data.pending}
          title="按统一交互规范重新生成"
          onClick={() => void regenerateInteractive(id)}
        >重新生成</button>
        {data.pending && (
          <button
            type="button"
            className="interactive-cancel nodrag"
            title="取消本次生成"
            onClick={() => cancelInteractiveGeneration(id)}
          >取消</button>
        )}
        {data.generationDiagnostic && data.generationDiagnostic.stage !== 'restored' && (
          <button
            type="button"
            className="interactive-diagnostic-export nodrag"
            title="导出诊断包（包含用户材料，不包含凭证）"
            onClick={downloadDiagnostics}
          >导出诊断</button>
        )}
        <NodeResizeCorners id={id} resizeInset={topInset} onResizeStart={onResizeStart} onResizeEnd={onResizeEnd} onResize={syncSplitRatio} />
        <NodeCard className="interactive-card">
          <div className="interactive-split" style={{ '--interactive-left': `${splitRatio * 100}%` } as CSSProperties}>
            <section className="interactive-demo" aria-label="交互演示">
              {hasEmbeddedFrame ? (
                <>
                  {frameError && (
                    <div ref={errorBarRef} className="interactive-frame-error" role="alert">
                      <strong>交互页面运行出错</strong>
                      <span>{frameError.message}</span>
                      <button type="button" className="nodrag" disabled={data.pending} onClick={() => void regenerateInteractive(id)}>重新生成</button>
                    </div>
                  )}
                  <div className={`interactive-workspace${data.pending ? ' is-generating' : ''}`} key="embedded-workspace">
                    <div className="embedded-frame-stage">
                      <EmbeddedInteractiveFrame id={id} data={data} frameRef={frameRef} iframeRef={iframeRef} frameSize={frameSize} />
                    </div>
                  </div>
                  {!data.pending && (data.error || data.fallback || data.cancelled) && (
                    <div className={`embedded-result-status${data.technicalStatus === 'fail' || data.error ? ' failed' : ''}`} role={data.error ? 'alert' : 'status'}>
                      <strong>{data.cancelled ? '本次生成已取消' : data.error ? '交互内容生成失败' : failureTitle(data)}</strong>
                      <span>{data.error || (data.cancelled ? '可调整要求后重试。' : failureDescription(data))}</span>
                      {!data.error && data.generationDiagnostic?.summary && <span className="interactive-diagnostic">原因：{data.generationDiagnostic.summary}</span>}
                    </div>
                  )}
                </>
              ) : data.error ? (
                <div className="interactive-status failed" role="alert">
                  <strong>交互内容生成失败</strong>
                  <span>{data.error}</span>
                </div>
              ) : data.fallback ? (
                <div className={`interactive-status${data.technicalStatus === 'fail' ? ' failed' : ''}`} role="status">
                  <strong>{failureTitle(data)}</strong>
                  <span>{failureDescription(data)}</span>
                  {data.generationDiagnostic?.summary && <span className="interactive-diagnostic">原因：{data.generationDiagnostic.summary}</span>}
                </div>
              ) : (
                <div className="interactive-status"><span>暂无交互内容</span></div>
              )}
            </section>
            <aside className="interactive-explanation nodrag nowheel">
              <div className="interactive-explanation-head">{data.pending ? 'Agent 运行状态' : '知识点说明'}</div>
              {data.pending && (
                <div className="embedded-agent-panel">
                  <div className="interactive-generation-heading" role="status">
                    <span className="interactive-spinner" aria-hidden="true" />
                    <div>
                      <strong>{GENERATION_PHASE_LABEL[data.phase ?? 'generation'].title}</strong>
                      <span>{GENERATION_PHASE_LABEL[data.phase ?? 'generation'].detail}</span>
                    </div>
                  </div>
                  <div className="interactive-agent-feed nowheel nodrag" ref={activityFeedRef} aria-label="Agent 实时制作过程">
                    {data.agentActivities?.length
                      ? data.agentActivities.map(activity => <AgentActivityView key={activity.id} activity={activity} />)
                      : <div className="interactive-agent-waiting">正在准备请求，等待 Agent 输出…</div>}
                  </div>
                </div>
              )}
              {!data.pending && <>
                <div ref={explanationRef} className="interactive-explanation-content nowheel">
                  {data.explanation
                    ? <MarkdownContent content={data.explanation} />
                    : <span className="interactive-explanation-empty">暂无知识点说明</span>}
                </div>
                {data.verificationSummary && (
                <details className="interactive-verification">
                  <summary>验证记录 · {data.verificationSummary.unverified.length ? `${data.verificationSummary.unverified.length} 项未确认` : 'Agent 已自查这些状态'}</summary>
                  <div className="interactive-verification-body">
                    <p>Agent 已自查这些状态；这不是独立审核或正确性保证。</p>
                    <div className="interactive-verification-check">
                      <strong>视觉自查 · {data.verificationSummary.visualCheck.status === 'completed' ? '已检查' : data.verificationSummary.visualCheck.status === 'inconclusive' ? '无法确认' : '未执行'}</strong>
                      <span>{data.verificationSummary.visualCheck.summary}</span>
                      {data.verificationSummary.visualCheck.imageEvidence && <small>{
                        data.verificationSummary.visualCheck.evidenceTrust === 'self-reported'
                          ? '附页面自报 DOM 重绘截图，仅作 Agent 观察线索，不是可信视觉证据'
                          : data.verificationSummary.visualCheck.evidenceTrust === 'host-verified'
                            ? '附可信通道采集的操作后截图'
                            : '历史截图记录，采集来源无法重新校验'
                      }</small>}
                    </div>
                    <ScopedCheckView title="语义自查" check={{
                      status: data.verificationSummary.semanticCheck.status,
                      summary: data.verificationSummary.semanticCheck.summary,
                      observationIds: data.verificationSummary.semanticCheck.observationIds,
                      requirementIds: [],
                      entityIds: [],
                      relationshipIds: [],
                      representationIds: [],
                    }} />
                    {data.verificationSummary.controlDiff && (
                      <div className="interactive-verification-check">
                        <strong>{data.verificationSummary.observationTrust === 'self-reported' ? '页面自报差分' : '程序差分'} · {data.verificationSummary.controlDiff.changed.length}/{data.verificationSummary.controlDiff.compared} 个控件有响应</strong>
                        {data.verificationSummary.controlDiff.readings.length > 0 && (
                          <ul>{data.verificationSummary.controlDiff.readings.map(reading => <li key={reading.id}>{reading.id}：{reading.before} → {reading.after}</li>)}</ul>
                        )}
                        {data.verificationSummary.controlDiff.unchanged.length > 0 && <small>未见变化：{data.verificationSummary.controlDiff.unchanged.join('、')}</small>}
                      </div>
                    )}
                    {data.verificationSummary.unverified.length > 0 && (
                      <div className="interactive-verification-check">
                        <strong>未确认范围</strong>
                        <ul>{data.verificationSummary.unverified.map(item => <li key={item}>{item}</li>)}</ul>
                      </div>
                    )}
                  </div>
                </details>
              )}
              </>}
            </aside>
          </div>
        </NodeCard>
        <div className="node-footer">
          <span className="node-time">{formatNodeTime(data.createdAt)}</span>
          {data.generationDiagnostic?.summary && (
            <span
              className="node-diagnostic-summary"
              title={data.generationDiagnostic.summary}
              role="status"
            >
              {data.generationDiagnostic.summary}
              {data.recoveryStatus === 'unverified' ? '（旧版本未重新审核）' : data.recoveryStatus === 'rejected' ? '（旧版本未通过当前检查）' : ''}
            </span>
          )}
        </div>
        <Handle type="source" position={Position.Right} />
      </div>
    </>
  );
}
