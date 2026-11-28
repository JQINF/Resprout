import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ImageContent } from '@earendil-works/pi-ai';
import { openNodeJsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node';
import { runInteractiveAgent } from './interactive-agent.ts';
import { INTERACTIVE_AGENT_BUDGET } from './interactive-agent-state.ts';
import { resolveProvider } from './provider-store.ts';
import type { ProviderConfig } from './provider-store.ts';
import type { ChatEvent, ChatEventSink } from './agent-loop.ts';

interface InteractiveRunMetadata {
  version: 1;
  runId: string;
  sessionId: string;
  nodeId: string;
  providerId: string;
  modelId: string;
  prompt: string;
  images: ImageContent[];
  vision: boolean;
  status: 'running' | 'done' | 'failed';
  result: string;
  error: string;
  events: ChatEvent[];
}

interface RunEntry {
  metadata: InteractiveRunMetadata;
  listeners: Set<ChatEventSink>;
  controller: AbortController;
  promise: Promise<string>;
  writeQueue: Promise<void>;
}

export interface StartInteractiveRunInput {
  runId: string;
  sessionId: string;
  nodeId: string;
  provider: ProviderConfig;
  modelId: string;
  prompt: string;
  images?: ImageContent[];
  signal: AbortSignal;
  vision: boolean;
  onEvent: ChatEventSink;
}

const root = resolve(process.env.RESPROUT_CONFIG_DIR ?? '.resprout', 'interactive');
const runs = new Map<string, RunEntry>();
const opening = new Map<string, Promise<RunEntry>>();

function directory(runId: string): string {
  return resolve(root, encodeURIComponent(runId));
}

function metadataPath(runId: string): string {
  return resolve(directory(runId), 'run.json');
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function saveMetadata(metadata: InteractiveRunMetadata): Promise<void> {
  const target = metadataPath(metadata.runId);
  await mkdir(directory(metadata.runId), { recursive: true, mode: 0o700 });
  const temporary = resolve(directory(metadata.runId), 'run.json.tmp');
  await writeFile(temporary, JSON.stringify(metadata), { mode: 0o600 });
  await rename(temporary, target);
}

async function readMetadata(runId: string): Promise<InteractiveRunMetadata> {
  const value = JSON.parse(await readFile(metadataPath(runId), 'utf8')) as InteractiveRunMetadata;
  if (value.version !== 1 || value.runId !== runId || !Array.isArray(value.events)) throw new Error('交互运行记录无效');
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function emit(entry: RunEntry, event: ChatEvent): Promise<void> {
  const id = event.type === 'agent_message' || event.type === 'tool_call' ? event.id : undefined;
  const existing = id ? entry.metadata.events.findIndex(item =>
    (item.type === 'agent_message' || item.type === 'tool_call') && item.type === event.type && item.id === id) : -1;
  if (existing >= 0) entry.metadata.events[existing] = clone(event);
  else entry.metadata.events.push(clone(event));
  entry.writeQueue = entry.writeQueue.then(() => saveMetadata(entry.metadata));
  await entry.writeQueue;
  for (const listener of [...entry.listeners]) {
    try { await listener(event); } catch {}
  }
}

async function execute(entry: RunEntry): Promise<string> {
  const metadata = entry.metadata;
  try {
    const selected = resolveProvider({ providerId: metadata.providerId, modelId: metadata.modelId });
    if (!selected) throw new Error('交互运行使用的供应商已不可用');
    const storage = await openNodeJsonlStorage(resolve(directory(metadata.runId), 'storage'), BACKGROUND_CONTEXT);
    const result = await runInteractiveAgent({
      runId: metadata.runId,
      provider: selected.provider,
      modelId: metadata.modelId,
      prompt: metadata.prompt,
      images: metadata.images,
      signal: entry.controller.signal,
      vision: metadata.vision,
      storage,
      previewTimeoutMs: INTERACTIVE_AGENT_BUDGET.timeoutMs,
      onEvent: event => emit(entry, event),
    });
    metadata.status = 'done';
    metadata.result = result;
    metadata.error = '';
    entry.writeQueue = entry.writeQueue.then(() => saveMetadata(metadata));
    await entry.writeQueue;
    return result;
  } catch (error) {
    metadata.status = 'failed';
    metadata.error = errorMessage(error);
    metadata.result = '';
    entry.writeQueue = entry.writeQueue.then(() => saveMetadata(metadata));
    await entry.writeQueue;
    throw error;
  }
}

async function openRun(runId: string, start?: StartInteractiveRunInput): Promise<RunEntry> {
  let metadata: InteractiveRunMetadata;
  try {
    metadata = await readMetadata(runId);
  } catch (error) {
    if (!start) throw new Error('找不到可恢复的交互运行');
    if ((error as { code?: string }).code !== 'ENOENT') throw error;
    metadata = {
      version: 1,
      runId,
      sessionId: start.sessionId,
      nodeId: start.nodeId,
      providerId: start.provider.id,
      modelId: start.modelId,
      prompt: start.prompt,
      images: start.images ?? [],
      vision: start.vision,
      status: 'running',
      result: '',
      error: '',
      events: [],
    };
    await saveMetadata(metadata);
  }
  const entry: RunEntry = {
    metadata,
    listeners: new Set(),
    controller: new AbortController(),
    promise: Promise.resolve(''),
    writeQueue: Promise.resolve(),
  };
  if (metadata.status === 'done') entry.promise = Promise.resolve(metadata.result);
  else if (metadata.status === 'failed') entry.promise = Promise.reject(new Error(metadata.error || '交互生成失败'));
  else entry.promise = execute(entry);
  runs.set(runId, entry);
  void entry.promise.catch(() => {});
  return entry;
}

function ensureRun(runId: string, start?: StartInteractiveRunInput): Promise<RunEntry> {
  const existing = runs.get(runId);
  if (existing) return Promise.resolve(existing);
  const pending = opening.get(runId);
  if (pending) return pending;
  const created = openRun(runId, start).finally(() => opening.delete(runId));
  opening.set(runId, created);
  return created;
}

function waitForRun(entry: RunEntry, signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('交互运行连接已取消'));
  return new Promise<string>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason ?? new Error('交互运行连接已取消'));
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function attach(runId: string, signal: AbortSignal, onEvent: ChatEventSink, start?: StartInteractiveRunInput): Promise<string> {
  const entry = await ensureRun(runId, start);
  let index = 0;
  try {
    while (index < entry.metadata.events.length) {
      signal.throwIfAborted();
      await onEvent(entry.metadata.events[index]!);
      index += 1;
    }
    entry.listeners.add(onEvent);
    return await waitForRun(entry, signal);
  } finally {
    entry.listeners.delete(onEvent);
  }
}

export function startInteractiveRun(input: StartInteractiveRunInput): Promise<string> {
  return attach(input.runId, input.signal, input.onEvent, input);
}

export function resumeInteractiveRun(input: { runId: string; signal: AbortSignal; onEvent: ChatEventSink }): Promise<string> {
  return attach(input.runId, input.signal, input.onEvent);
}

export async function cancelInteractiveRun(runId: string): Promise<void> {
  const entry = await ensureRun(runId);
  if (entry.metadata.status === 'running') entry.controller.abort();
}
