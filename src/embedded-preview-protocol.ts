import type { AgentAction, PreviewActionResult, PreviewState, PreviewViewport } from '../sidecar/interactive-agent-state.ts';

export const EMBEDDED_PREVIEW_MESSAGE_TYPES = {
  request: 'resprout:embedded-preview-request',
  result: 'resprout:embedded-preview-result',
  error: 'resprout:embedded-preview-error',
} as const;

export const EMBEDDED_PREVIEW_VIEWPORT: PreviewViewport = { width: 1200, height: 800 };
export const EMBEDDED_PREVIEW_TIMEOUT_MS = 15_000;
export const EMBEDDED_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;

const MAX_ID_LENGTH = 160;
const ID_PATTERN = /^[A-Za-z0-9:_-]+$/;
const MAX_HTML_CHARACTERS = 180_000;

export interface EmbeddedPreviewArtifact {
  revision: number;
  contentHash: string;
}

export interface EmbeddedPreviewLoadRequest extends EmbeddedPreviewArtifact {
  type: typeof EMBEDDED_PREVIEW_MESSAGE_TYPES.request;
  requestId: string;
  runId: string;
  action: 'load';
  html: string;
  viewport: PreviewViewport;
}

export interface EmbeddedPreviewActRequest extends EmbeddedPreviewArtifact {
  type: typeof EMBEDDED_PREVIEW_MESSAGE_TYPES.request;
  requestId: string;
  runId: string;
  action: 'act';
  actionInput: AgentAction;
  viewport: PreviewViewport;
}

export interface EmbeddedPreviewCloseRequest {
  type: typeof EMBEDDED_PREVIEW_MESSAGE_TYPES.request;
  requestId: string;
  runId: string;
  action: 'close';
}

export type EmbeddedPreviewRequest = EmbeddedPreviewLoadRequest | EmbeddedPreviewActRequest | EmbeddedPreviewCloseRequest;

export interface EmbeddedCaptureMetadata {
  captureSource: 'embedded-iframe';
  captureMethod: 'html2canvas' | 'html-to-image';
  native: false;
  width: number;
  height: number;
}

export interface EmbeddedPreviewSuccess extends EmbeddedPreviewArtifact {
  type: typeof EMBEDDED_PREVIEW_MESSAGE_TYPES.result;
  requestId: string;
  runId: string;
  state: PreviewState;
  errors: unknown[];
  image: string;
  capture?: EmbeddedCaptureMetadata;
  captureError?: string;
  truncated: boolean;
  truncation: string[];
  actionResult?: PreviewActionResult;
}

export interface EmbeddedPreviewFailure extends EmbeddedPreviewArtifact {
  type: typeof EMBEDDED_PREVIEW_MESSAGE_TYPES.error;
  requestId: string;
  runId: string;
  error: string;
}

export type EmbeddedPreviewResult = EmbeddedPreviewSuccess | EmbeddedPreviewFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new Error(`${label}无效`);
  return value;
}

function stringValue(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum) throw new Error(`${label}无效`);
  return value;
}

function identity(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value) || value.length > MAX_ID_LENGTH) throw new Error(`${label}无效`);
  return value;
}

function artifact(value: unknown): EmbeddedPreviewArtifact {
  if (!isRecord(value) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1) throw new Error('作品版本无效');
  return { revision: Number(value.revision), contentHash: requiredText(value.contentHash, '作品哈希', 128) };
}

function requestBase(value: unknown): { requestId: string; runId: string } {
  if (!isRecord(value) || value.type !== EMBEDDED_PREVIEW_MESSAGE_TYPES.request) throw new Error('预览请求类型无效');
  return { requestId: identity(value.requestId, '预览请求 ID'), runId: identity(value.runId, '运行 ID') };
}

function viewport(value: unknown): PreviewViewport {
  if (!isRecord(value) || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height)
    || Number(value.width) <= 0 || Number(value.height) <= 0) throw new Error('预览视口无效');
  return { width: Number(value.width), height: Number(value.height) };
}

function actionInput(value: unknown): AgentAction {
  if (!isRecord(value) || (value.action !== 'click' && value.action !== 'set' && value.action !== 'wait')) throw new Error('预览动作无效');
  const action = value.action;
  const selector = action === 'wait' ? String(value.selector ?? '') : requiredText(value.selector, '动作选择器', 500);
  if (typeof value.value !== 'string' && value.value !== undefined) throw new Error('动作值无效');
  const actionValue = String(value.value ?? '');
  if (action === 'wait') {
    const duration = Number(actionValue);
    if (!actionValue.trim() || !Number.isFinite(duration) || !Number.isInteger(duration) || duration < 0 || duration > 2000) throw new Error('等待时长无效');
  }
  return { action, selector, value: actionValue };
}

export function readEmbeddedPreviewRequest(value: unknown): EmbeddedPreviewRequest {
  const base = requestBase(value);
  if (!isRecord(value)) throw new Error('预览请求无效');
  if (value.action === 'close') return { ...base, type: EMBEDDED_PREVIEW_MESSAGE_TYPES.request, action: 'close' };
  const version = artifact(value);
  const size = viewport(value.viewport);
  if (value.action === 'load') {
    if (typeof value.html !== 'string' || !value.html.trim() || value.html.length > MAX_HTML_CHARACTERS) throw new Error('预览 HTML 无效');
    return { ...base, ...version, type: EMBEDDED_PREVIEW_MESSAGE_TYPES.request, action: 'load', html: value.html, viewport: size };
  }
  if (value.action !== 'act') throw new Error('预览动作类型无效');
  return { ...base, ...version, type: EMBEDDED_PREVIEW_MESSAGE_TYPES.request, action: 'act', actionInput: actionInput(value.actionInput), viewport: size };
}

function control(value: unknown): PreviewState['controls'][number] {
  if (!isRecord(value)) throw new Error('控件观察无效');
  return {
    id: typeof value.id === 'string' ? value.id : '',
    tag: requiredText(value.tag, '控件标签', 40),
    value: typeof value.value === 'string' ? value.value : '',
    text: typeof value.text === 'string' ? value.text : '',
    visible: value.visible === true,
  };
}

function state(value: unknown): PreviewState {
  if (!isRecord(value) || !Array.isArray(value.controls) || value.controls.length > 20) throw new Error('页面观察无效');
  return {
    text: stringValue(value.text, '页面文字', 8000),
    width: viewport(value).width,
    height: viewport(value).height,
    ...(isRecord(value.bodyStyle) ? { bodyStyle: {
      backgroundColor: stringValue(value.bodyStyle.backgroundColor, '背景色', 200),
      backgroundImage: stringValue(value.bodyStyle.backgroundImage, '背景图', 2000),
      padding: stringValue(value.bodyStyle.padding, '安全边距', 100),
    } } : {}),
    controls: value.controls.map(control),
    controlCount: Number.isSafeInteger(value.controlCount) && Number(value.controlCount) >= 0 ? Number(value.controlCount) : value.controls.length,
    textTruncated: value.textTruncated === true,
    controlsTruncated: value.controlsTruncated === true,
  };
}

function actionResult(value: unknown): PreviewActionResult | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || (value.inputStatus !== 'unchanged' && value.inputStatus !== 'normalized' && value.inputStatus !== 'rejected' && value.inputStatus !== 'not_applicable')) {
    throw new Error('动作结果无效');
  }
  return {
    requestedValue: typeof value.requestedValue === 'string' ? value.requestedValue : '',
    actualValue: typeof value.actualValue === 'string' ? value.actualValue : '',
    inputStatus: value.inputStatus,
    actualWaitMs: typeof value.actualWaitMs === 'number' && Number.isFinite(value.actualWaitMs) ? value.actualWaitMs : null,
  };
}

function capture(value: unknown): EmbeddedCaptureMetadata | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || value.captureSource !== 'embedded-iframe' || (value.captureMethod !== 'html2canvas' && value.captureMethod !== 'html-to-image') || value.native !== false) {
    throw new Error('截图来源无效');
  }
  const size = viewport(value);
  return { captureSource: 'embedded-iframe', captureMethod: value.captureMethod, native: false, ...size };
}

export function readEmbeddedPreviewResult(value: unknown): EmbeddedPreviewResult {
  if (!isRecord(value)) throw new Error('预览结果无效');
  const requestId = identity(value.requestId, '预览请求 ID');
  const runId = identity(value.runId, '运行 ID');
  const version = artifact(value);
  if (value.type === EMBEDDED_PREVIEW_MESSAGE_TYPES.error) {
    return { ...version, type: value.type, requestId, runId, error: requiredText(value.error, '预览错误', 2000) };
  }
  if (value.type !== EMBEDDED_PREVIEW_MESSAGE_TYPES.result) throw new Error('预览结果类型无效');
  const image = typeof value.image === 'string' ? value.image : '';
  if (image && (!/^[A-Za-z0-9+/]*={0,2}$/.test(image) || Math.floor(image.length * 3 / 4) > EMBEDDED_SCREENSHOT_MAX_BYTES)) {
    throw new Error('截图内容或大小无效');
  }
  if (!Array.isArray(value.errors) || value.errors.length > 20) throw new Error('页面错误观察无效');
  return {
    ...version,
    type: value.type,
    requestId,
    runId,
    state: state(value.state),
    errors: value.errors,
    image,
    ...(value.capture !== undefined ? { capture: capture(value.capture) } : {}),
    ...(typeof value.captureError === 'string' && value.captureError ? { captureError: value.captureError.slice(0, 2000) } : {}),
    truncated: value.truncated === true,
    truncation: Array.isArray(value.truncation) ? value.truncation.slice(0, 20).map(item => requiredText(item, '截断说明', 500)) : [],
    ...(value.actionResult !== undefined ? { actionResult: actionResult(value.actionResult) } : {}),
  };
}
