import { createHash, randomUUID } from 'node:crypto';
import type { ChatEventSink } from './agent-loop.ts';
import type { AgentAction, PreviewObservationInput } from './interactive-agent-state.ts';
import {
  EMBEDDED_PREVIEW_MESSAGE_TYPES,
  EMBEDDED_PREVIEW_TIMEOUT_MS,
  EMBEDDED_PREVIEW_VIEWPORT,
  readEmbeddedPreviewResult,
} from '../src/embedded-preview-protocol.ts';
import type {
  EmbeddedPreviewActRequest,
  EmbeddedPreviewArtifact,
  EmbeddedPreviewLoadRequest,
  EmbeddedPreviewRequest,
  EmbeddedPreviewResult,
} from '../src/embedded-preview-protocol.ts';

interface PendingPreviewRequest {
  request: EmbeddedPreviewLoadRequest | EmbeddedPreviewActRequest;
  resolve: (result: EmbeddedPreviewResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal: AbortSignal;
  onAbort: () => void;
}

export interface EmbeddedPreviewAcceptance {
  status: 'accepted' | 'duplicate' | 'rejected';
  reason?: string;
}

const pendingRequests = new Map<string, PendingPreviewRequest>();
const completedRequests = new Map<string, { signature: string; expiresAt: number }>();
const COMPLETED_TTL_MS = 60_000;
const COMPLETED_LIMIT = 128;

function previewError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code, stage: 'experiment' });
}

function pruneCompleted(): void {
  const now = Date.now();
  for (const [id, entry] of completedRequests) {
    if (entry.expiresAt <= now) completedRequests.delete(id);
  }
  while (completedRequests.size > COMPLETED_LIMIT) {
    const oldest = completedRequests.keys().next().value as string | undefined;
    if (!oldest) break;
    completedRequests.delete(oldest);
  }
}

function removePending(id: string): PendingPreviewRequest | undefined {
  const pending = pendingRequests.get(id);
  if (!pending) return undefined;
  clearTimeout(pending.timer);
  pending.signal.removeEventListener('abort', pending.onAbort);
  pendingRequests.delete(id);
  return pending;
}

function matchesRequest(request: PendingPreviewRequest['request'], result: EmbeddedPreviewResult): boolean {
  return request.requestId === result.requestId && request.runId === result.runId
    && request.revision === result.revision && request.contentHash === result.contentHash;
}

export function acceptEmbeddedPreviewResult(value: unknown): EmbeddedPreviewAcceptance {
  const result = readEmbeddedPreviewResult(value);
  const signature = createHash('sha256').update(JSON.stringify(result)).digest('base64url');
  const pending = pendingRequests.get(result.requestId);
  if (!pending) {
    const completed = completedRequests.get(result.requestId);
    if (completed && completed.expiresAt > Date.now() && completed.signature === signature) {
      return { status: 'duplicate' };
    }
    return { status: 'rejected', reason: '结果重复、迟到或对应请求已不存在' };
  }
  if (!matchesRequest(pending.request, result)) {
    return { status: 'rejected', reason: '结果的 runId、revision 或 contentHash 与请求不匹配' };
  }
  removePending(result.requestId);
  completedRequests.set(result.requestId, { signature, expiresAt: Date.now() + COMPLETED_TTL_MS });
  pruneCompleted();
  pending.resolve(result);
  return { status: 'accepted' };
}

export function clearEmbeddedPreviewRequests(): void {
  for (const id of [...pendingRequests.keys()]) {
    removePending(id)?.reject(previewError('内置预览请求已清理', 'embedded-preview-closed'));
  }
  completedRequests.clear();
}

function observationFromResult(result: EmbeddedPreviewResult): PreviewObservationInput {
  if (result.type === EMBEDDED_PREVIEW_MESSAGE_TYPES.error) throw previewError(result.error, 'embedded-preview-failure');
  return {
    evidenceTrust: 'self-reported',
    state: result.state,
    errors: result.errors,
    image: result.image,
    ...(result.capture ? { capture: result.capture } : {}),
    ...(result.captureError ? { captureError: result.captureError } : {}),
    truncated: result.truncated,
    truncation: result.truncation,
    ...(result.actionResult ? { actionResult: result.actionResult } : {}),
  };
}

export function createEmbeddedPreview(input: { runId: string; signal: AbortSignal; onEvent: ChatEventSink; timeoutMs?: number }) {
  let closed = false;
  const runId = input.runId;
  const timeoutMs = input.timeoutMs ?? EMBEDDED_PREVIEW_TIMEOUT_MS;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const [id, pending] of pendingRequests) {
      if (pending.request.runId !== runId) continue;
      removePending(id)?.reject(previewError('内置预览已关闭', 'embedded-preview-closed'));
    }
    const request: EmbeddedPreviewRequest = {
      type: EMBEDDED_PREVIEW_MESSAGE_TYPES.request,
      requestId: `preview-close:${randomUUID()}`,
      runId,
      action: 'close',
    };
    try { await input.onEvent({ type: 'preview_request', request }); } catch { /* Detach is best-effort during shutdown. */ }
  };
  input.signal.addEventListener('abort', () => { void close(); }, { once: true });

  const execute = async (request: EmbeddedPreviewLoadRequest | EmbeddedPreviewActRequest): Promise<PreviewObservationInput> => {
    if (closed || input.signal.aborted) throw previewError('内置预览已关闭', 'embedded-preview-closed');
    const resultPromise = new Promise<EmbeddedPreviewResult>((resolve, reject) => {
      const onAbort = () => {
        removePending(request.requestId)?.reject(previewError('内置预览已取消', 'embedded-preview-cancelled'));
      };
      const timer = setTimeout(() => {
        removePending(request.requestId)?.reject(previewError(`内置预览请求超时（${request.action}）`, 'embedded-preview-timeout'));
      }, timeoutMs);
      timer.unref?.();
      pendingRequests.set(request.requestId, { request, resolve, reject, timer, signal: input.signal, onAbort });
      input.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await input.onEvent({ type: 'preview_request', request });
    } catch (error) {
      removePending(request.requestId);
      throw error;
    }
    return observationFromResult(await resultPromise);
  };

  return {
    async load(html: string, artifact: EmbeddedPreviewArtifact): Promise<PreviewObservationInput> {
      return execute({
        type: EMBEDDED_PREVIEW_MESSAGE_TYPES.request,
        requestId: `preview-load:${randomUUID()}`,
        runId,
        action: 'load',
        html,
        ...artifact,
        viewport: EMBEDDED_PREVIEW_VIEWPORT,
      });
    },
    async act(action: string, selector: string, value: string, artifact: EmbeddedPreviewArtifact): Promise<PreviewObservationInput> {
      if (action !== 'click' && action !== 'set' && action !== 'wait') throw new Error('不支持的操作');
      const actionInput: AgentAction = { action, selector, value };
      return execute({
        type: EMBEDDED_PREVIEW_MESSAGE_TYPES.request,
        requestId: `preview-act:${randomUUID()}`,
        runId,
        action: 'act',
        actionInput,
        ...artifact,
        viewport: EMBEDDED_PREVIEW_VIEWPORT,
      });
    },
    close,
  };
}
