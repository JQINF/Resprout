import { postEmbeddedPreviewResult } from './api.ts';
import { INTERACTIVE_MESSAGE_TYPES } from './interactive-protocol.ts';
import {
  EMBEDDED_PREVIEW_MESSAGE_TYPES,
  readEmbeddedPreviewResult,
} from './embedded-preview-protocol.ts';
import type {
  EmbeddedPreviewActRequest,
  EmbeddedPreviewArtifact,
  EmbeddedPreviewFailure,
  EmbeddedPreviewLoadRequest,
  EmbeddedPreviewRequest,
} from './embedded-preview-protocol.ts';

export interface EmbeddedPreviewDocument extends EmbeddedPreviewArtifact {
  html: string;
  runId: string;
}

type PreviewRequest = EmbeddedPreviewLoadRequest | EmbeddedPreviewActRequest;

interface HostRegistration {
  nodeId: string;
  runId: string;
  iframe: HTMLIFrameElement;
  loadDocument: (request: EmbeddedPreviewLoadRequest) => void;
  getIdentity: () => EmbeddedPreviewDocument | null;
}

interface ReadyWaiter {
  request: EmbeddedPreviewLoadRequest;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface HostEntry extends HostRegistration {
  pending: Map<string, PreviewRequest>;
  queue: Promise<void>;
  ready: ReadyWaiter | null;
  readyIdentity: EmbeddedPreviewDocument | null;
  detached: boolean;
}

const entries = new Map<string, HostEntry>();
const hostWaiters = new Map<string, PreviewRequest[]>();
const hostWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
let listening = false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failure(request: PreviewRequest, error: unknown): EmbeddedPreviewFailure {
  return {
    type: EMBEDDED_PREVIEW_MESSAGE_TYPES.error,
    requestId: request.requestId,
    runId: request.runId,
    revision: request.revision,
    contentHash: request.contentHash,
    error: errorMessage(error),
  };
}

function postFailure(request: PreviewRequest, error: unknown): void {
  void postEmbeddedPreviewResult(failure(request, error)).catch(() => {});
}

function clearReady(entry: HostEntry, error?: Error): void {
  const ready = entry.ready;
  if (!ready) return;
  clearTimeout(ready.timer);
  entry.ready = null;
  if (error) ready.reject(error);
  else ready.resolve();
}

function failWaitingForHost(runId: string, reason: string): void {
  const waiting = hostWaiters.get(runId) ?? [];
  hostWaiters.delete(runId);
  for (const request of waiting) {
    const timer = hostWaitTimers.get(request.requestId);
    if (timer) clearTimeout(timer);
    hostWaitTimers.delete(request.requestId);
    postFailure(request, reason);
  }
}

function detachEntry(entry: HostEntry, reason: string): void {
  if (entry.detached) return;
  failWaitingForHost(entry.runId, reason);
  entry.detached = true;
  if (entries.get(entry.nodeId) === entry) entries.delete(entry.nodeId);
  clearReady(entry, new Error(reason));
  for (const request of entry.pending.values()) postFailure(request, reason);
  entry.pending.clear();
}

function entryForRun(runId: string): HostEntry | undefined {
  return [...entries.values()].find(entry => entry.runId === runId && !entry.detached);
}

function onMessage(event: MessageEvent<unknown>): void {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return;
  const value = data as Record<string, unknown>;
  if (value.type === INTERACTIVE_MESSAGE_TYPES.pageReady) {
    for (const entry of entries.values()) {
      if (event.source !== entry.iframe.contentWindow) continue;
      const request = entry.ready?.request;
      if (request && value.runId === request.runId && value.revision === request.revision && value.contentHash === request.contentHash) {
        entry.readyIdentity = { html: request.html, runId: request.runId, revision: request.revision, contentHash: request.contentHash };
        clearReady(entry);
        entry.iframe.contentWindow?.postMessage(request, '*');
        return;
      }
      const identity = entry.getIdentity();
      if (identity && value.runId === identity.runId && value.revision === identity.revision && value.contentHash === identity.contentHash) {
        entry.readyIdentity = identity;
      }
      return;
    }
    return;
  }
  if (value.type !== EMBEDDED_PREVIEW_MESSAGE_TYPES.result && value.type !== EMBEDDED_PREVIEW_MESSAGE_TYPES.error) return;
  try {
    const result = readEmbeddedPreviewResult(value);
    const entry = entryForRun(result.runId);
    if (!entry || event.source !== entry.iframe.contentWindow || !entry.pending.has(result.requestId)) return;
    entry.pending.delete(result.requestId);
    void postEmbeddedPreviewResult(result).catch(() => {});
  } catch {
    return;
  }
}

function ensureListener(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('message', onMessage);
}

async function processRequest(entry: HostEntry, request: PreviewRequest): Promise<void> {
  if (entry.detached) throw new Error('内置预览宿主已卸载');
  if (request.action === 'act') {
    const identity = entry.getIdentity();
    if (!identity || identity.runId !== request.runId || identity.revision !== request.revision || identity.contentHash !== request.contentHash) {
      throw new Error('作品版本已变化，拒绝在旧页面上执行操作');
    }
    entry.iframe.contentWindow?.postMessage(request, '*');
    return;
  }
  if (entry.readyIdentity?.runId === request.runId && entry.readyIdentity.revision === request.revision && entry.readyIdentity.contentHash === request.contentHash) {
    entry.iframe.contentWindow?.postMessage(request, '*');
    return;
  }
  entry.readyIdentity = null;
  entry.ready = {
    request,
    resolve: () => {},
    reject: () => {},
    timer: setTimeout(() => clearReady(entry, new Error('等待内置页面就绪超时')), 10_000),
  };
  const readyPromise = new Promise<void>((resolve, reject) => {
    if (!entry.ready) return reject(new Error('内置预览初始化失败'));
    entry.ready.resolve = resolve;
    entry.ready.reject = reject;
  });
  entry.loadDocument(request);
  await readyPromise;
}

function dispatchRequest(entry: HostEntry, request: PreviewRequest): void {
  entry.pending.set(request.requestId, request);
  entry.queue = entry.queue
    .then(() => processRequest(entry, request))
    .catch(error => {
      entry.pending.delete(request.requestId);
      postFailure(request, error);
    });
}

function waitForHost(request: PreviewRequest): void {
  const waiting = hostWaiters.get(request.runId) ?? [];
  if (waiting.some(item => item.requestId === request.requestId)) return;
  waiting.push(request);
  hostWaiters.set(request.runId, waiting);
  hostWaitTimers.set(request.requestId, setTimeout(() => {
    const requests = hostWaiters.get(request.runId) ?? [];
    hostWaiters.set(request.runId, requests.filter(item => item.requestId !== request.requestId));
    hostWaitTimers.delete(request.requestId);
    postFailure(request, '等待内置预览宿主注册超时');
  }, 10_000));
}

export function registerEmbeddedPreviewHost(registration: HostRegistration): () => void {
  ensureListener();
  const previous = entries.get(registration.nodeId);
  if (previous && (previous.runId !== registration.runId || previous.iframe !== registration.iframe)) {
    detachEntry(previous, '新的内置预览运行已替换旧运行');
  }
  const entry: HostEntry = { ...registration, pending: new Map(), queue: Promise.resolve(), ready: null, readyIdentity: null, detached: false };
  entries.set(entry.nodeId, entry);
  const waiting = hostWaiters.get(entry.runId) ?? [];
  hostWaiters.delete(entry.runId);
  for (const request of waiting) {
    const timer = hostWaitTimers.get(request.requestId);
    if (timer) clearTimeout(timer);
    hostWaitTimers.delete(request.requestId);
    dispatchRequest(entry, request);
  }
  return () => {
    if (entries.get(entry.nodeId) === entry) detachEntry(entry, '内置预览节点已卸载');
  };
}

export function handleEmbeddedPreviewRequest(request: EmbeddedPreviewRequest): void {
  const entry = entryForRun(request.runId);
  if (request.action === 'close') {
    if (entry) detachEntry(entry, 'Agent 已断开内置预览控制');
    else failWaitingForHost(request.runId, 'Agent 已断开内置预览控制');
    return;
  }
  if (!entry) {
    waitForHost(request);
    return;
  }
  dispatchRequest(entry, request);
}
