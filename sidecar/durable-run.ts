import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { JsonRepresentation, JsonValue } from '@earendil-works/chord/json';
import {
  configure,
  ConversationBusy,
  defineDoc,
  createRegistry,
  defineDocFamily,
  defineExtension,
  defineTask,
  defineTool,
  Harness,
  LiveDoc,
} from '@earendil-works/pi-durable';
import type {
  AgentChange,
  Conversation,
  ConversationId,
  ConversationWatch,
  EntryId,
  Harness as HarnessInstance,
  Id,
  JsonObject,
  LiveState,
  SubmissionId,
  TaskId,
  TaskOutcome,
  TaskRecord,
  UserInput,
} from '@earendil-works/pi-durable';
import { openNodeJsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node';
import type { JsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { AssistantMessage, Message, Models, StopReason } from '@earendil-works/pi-ai';
import { createProviderModels, deepseekModels, QUICK_ACTION_SYSTEM_PROMPT } from './model-stream.ts';
import type { ProviderCredentialRef } from './model-stream.ts';
import { SEARCH_SYSTEM_PROMPT, FETCH_SYSTEM_PROMPT, streamAnswer } from './agent-loop.ts';
import type { AnswerUsage, ChatEvent, ChatEventListener } from './agent-loop.ts';
import { providerState, resolveProvider, resolveSearchAccess } from './provider-store.ts';
import type { ProviderConfig } from './provider-store.ts';
import { runSearchTool, WEB_SEARCH_TOOLS } from './web-search.ts';
import { FETCH_TOOLS, messagesNeedFetch, runFetchTool } from './web-fetch.ts';
import { ANSWER_SYSTEM_PROMPT } from './answer-discipline.ts';
import { scanDocumentsAll } from './durable-pagination.ts';
import { compactionForContextWindow } from './compaction-policy.ts';
import type { DurableContextPlan } from '../src/chat-context.ts';

const durableRoot = resolve(process.env.RESPROUT_CONFIG_DIR ?? '.resprout', 'durable');

interface RunIndex extends JsonObject {
  taskId: TaskId<AnswerResult> | null;
  sessionId: string;
  requestId: string;
  conversationId: ConversationId | null;
  submissionId: SubmissionId | null;
  answerEntryId: EntryId | null;
  contextKey: string | null;
}

interface AnswerTaskInput {
  providerId: string;
  modelId: string;
  sessionId: string;
  requestId: string;
  messages: Message[];
  quickAction: boolean;
  webSearch: boolean;
}

interface AnswerState {
  phase: 'run';
  text: string;
  thinking: string;
}

interface AnswerResult {
  text: string;
  thinking: string;
  stopReason: StopReason;
  usage: AnswerUsage | null;
}

interface HarnessBundle {
  harness: HarnessInstance;
  storage: JsonlStorage;
  credential: ProviderCredentialRef;
}

interface ListenerState {
  listeners: Set<ChatEventListener>;
  watch: ConversationWatch | null;
  text: string;
  thinking: string;
  replaceNextText: boolean;
  toolCalls: Set<string>;
}

export interface DurableChatInput {
  provider: ProviderConfig;
  modelId: string;
  sessionId: string;
  requestId: string;
  messages: Message[];
  quickAction?: boolean;
  webSearch?: boolean;
  parentRequestId?: string;
  conversationContent?: string;
  contextPlan?: DurableContextPlan;
  onEvent: ChatEventListener;
}

interface RunResult {
  requestId: string;
  status: 'running' | 'done' | 'failed';
  text: string;
  thinking: string;
  stopReason: StopReason | null;
  usage: AnswerUsage | null;
  error: string;
}

interface MessageParts {
  text: string;
  thinking: string;
}

const harnesses = new Map<string, Promise<HarnessBundle>>();
const listeners = new Map<string, ListenerState>();
const answerRuns = new Map<string, Promise<AnswerResult>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emit(requestId: string, event: ChatEvent): void {
  const state = listeners.get(requestId);
  if (!state) return;
  for (const listener of state.listeners) {
    try { listener(event); } catch {}
  }
}

function addListener(requestId: string, listener: ChatEventListener): ListenerState {
  let state = listeners.get(requestId);
  if (!state) {
    state = { listeners: new Set(), watch: null, text: '', thinking: '', replaceNextText: false, toolCalls: new Set() };
    listeners.set(requestId, state);
  }
  state.listeners.add(listener);
  return state;
}

async function removeListener(requestId: string, listener: ChatEventListener): Promise<void> {
  const state = listeners.get(requestId);
  if (!state) return;
  state.listeners.delete(listener);
  if (state.listeners.size) return;
  if (state.watch) await state.watch.stop().catch(() => {});
  listeners.delete(requestId);
}

function messageParts(message: AssistantMessage | JsonRepresentation<AssistantMessage> | undefined): MessageParts {
  const parts: MessageParts = { text: '', thinking: '' };
  for (const block of message?.content ?? []) {
    if (block.type === 'text') parts.text += block.text;
    if (block.type === 'thinking') parts.thinking += block.thinking;
  }
  return parts;
}

function emitWatchValue(requestId: string, state: ListenerState, live: LiveState | undefined): void {
  const parts = messageParts(live?.generation?.message);
  if (!parts.text && state.text) state.replaceNextText = true;
  if (parts.text) {
    if (state.replaceNextText || !parts.text.startsWith(state.text)) {
      emit(requestId, { type: 'text_delta', delta: parts.text, replace: true });
    } else {
      const delta = parts.text.slice(state.text.length);
      if (delta) emit(requestId, { type: 'text_delta', delta });
    }
    state.replaceNextText = false;
  }
  if (parts.thinking.startsWith(state.thinking)) {
    const delta = parts.thinking.slice(state.thinking.length);
    if (delta) emit(requestId, { type: 'thinking_delta', delta });
  }
  state.text = parts.text;
  state.thinking = parts.thinking;
  for (const tool of live?.tools ?? []) {
    if (state.toolCalls.has(tool.callId)) continue;
    state.toolCalls.add(tool.callId);
    emit(requestId, { type: 'tool_call', name: tool.name, arguments: {} });
  }
}

async function attachWatch(requestId: string, conversation: Conversation, submissionId: SubmissionId): Promise<void> {
  const state = listeners.get(requestId);
  if (!state || state.watch) return;
  const watch = await conversation.watch(BACKGROUND_CONTEXT);
  state.watch = watch;
  const emitSubmission = (live: LiveState | undefined): void => {
    if (live?.run?.inputs.includes(submissionId)) emitWatchValue(requestId, state, live);
  };
  emitSubmission(watch.value.docs['pi.live'] as LiveState | undefined);
  watch.start(async call => {
    if (call.kind === 'value') {
      emitSubmission(call.value.docs['pi.live'] as LiveState | undefined);
    }
  });
}

const SearchExtension = defineExtension({
  name: 'resprout.search',
  tools: WEB_SEARCH_TOOLS.map(tool => defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    execute: async args => {
      const access = resolveSearchAccess();
      if (!access) {
        return { output: [{ type: 'text' as const, text: '联网搜索尚未配置 API Key' }], isError: true };
      }
      const result = await runSearchTool(access, tool.name, args as JsonObject, []);
      return {
        output: [{ type: 'text' as const, text: result.output }],
        isError: result.isError,
      };
    },
  })),
});

// 本地网页抓取：不依赖 DeepSeek，链接或明确查阅意图时启用。
const FetchExtension = defineExtension({
  name: 'resprout.fetch',
  tools: FETCH_TOOLS.map(tool => defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    execute: async args => {
      const result = await runFetchTool(tool.name, args as JsonObject);
      return {
        output: [{ type: 'text' as const, text: result.output }],
        isError: result.isError,
      };
    },
  })),
});

const RunIndexDoc = defineDocFamily({
  kind: 'resprout.run',
  scope: 'session',
  family: true,
  version: 1,
  initial: (): RunIndex => ({
    taskId: null,
    sessionId: '',
    requestId: '',
    conversationId: null,
    submissionId: null,
    answerEntryId: null,
    contextKey: null,
  }),
  checkpointWhen: () => false,
});

const ConversationTipDoc = defineDoc({
  kind: 'resprout.conversation-tip',
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  version: 1,
  initial: () => ({ requestId: '' }),
  checkpointWhen: () => false,
});

const AnswerTask = defineTask<AnswerTaskInput, AnswerState, AnswerResult, object>({
  name: 'resprout.answer',
  version: 1,
  initial: (): AnswerState => ({ phase: 'run', text: '', thinking: '' }),
  phases: {
    run: async (task, runtime, context) => {
      const { providerId, modelId, requestId, messages, quickAction, webSearch } = task.input;
      let text = '';
      let thinking = '';
      try {
        const selection = resolveProvider({ providerId, modelId });
        if (!selection) throw new Error('供应商或模型无效');
        const result = await streamAnswer({
          provider: selection.provider,
          modelId,
          context: { messages },
          signal: runtime.signal,
          maxTokens: 32768,
          options: { quickAction, webSearch },
          onEvent: async event => {
            if (event.type === 'text_delta') text += event.delta;
            if (event.type === 'thinking_delta') thinking += event.delta;
            emit(requestId, event);
            await runtime.commit(() => ({
              status: 'running',
              checkpoint: { phase: 'run', text, thinking },
            }), context, { persistence: { kind: 'deferred', withinMs: 250 } });
          },
        });
        await runtime.commit(() => ({
          status: 'terminal',
          outcome: {
            status: 'completed',
            result: { text: result.text, thinking: result.thinking, stopReason: result.stopReason, usage: result.usage },
          },
        }), context);
      } catch (error) {
        await runtime.commit(() => ({
          status: 'terminal',
          outcome: { status: 'failed', error: { message: errorMessage(error) } },
        }), context);
      }
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context);
  },
});

function primaryModelId(provider: ProviderConfig): string {
  const modelId = provider.modelIds[0];
  if (!modelId) throw new Error(`供应商 ${provider.name} 没有可用模型`);
  return modelId;
}

// pi-durable 的流设置不暴露 maxTokens，单轮输出预算会落到供应商默认值：推理模型 + 工具调用时，
// 预算很容易在工具调用 JSON 输出完之前耗尽（stopReason "length"），pi-durable 又会把这条
// 截断消息当作最终回答（计划/思考过程当回答）。包装 Models，给每次模型调用注入充足的输出预算。
// createModels() 返回类实例（方法在原型上），不能用展开复制，用 Proxy 委托。
function withOutputBudget(models: Models, maxTokens: number): Models {
  const fill = (options: { maxTokens?: number } | undefined): { maxTokens?: number } =>
    ({ ...(options ?? {}), maxTokens: options?.maxTokens ?? maxTokens });
  const streamMethods = new Set(['stream', 'complete', 'streamSimple', 'completeSimple']);
  return new Proxy(models, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value === 'function' && streamMethods.has(String(prop))) {
        return (model: never, context: never, options?: { maxTokens?: number }) =>
          (value as (m: never, c: never, o?: { maxTokens?: number }) => unknown).call(target, model, context, fill(options));
      }
      return value;
    },
  });
}

async function getHarness(provider: ProviderConfig): Promise<HarnessBundle> {
  let bundle = harnesses.get(provider.id);
  if (!bundle) {
    const credential: ProviderCredentialRef = { value: provider.apiKey };
    bundle = (async (): Promise<HarnessBundle> => {
      const registry = createRegistry();
      registry.install({ name: 'resprout', tasks: [AnswerTask] });
      registry.install(SearchExtension);
      registry.install(FetchExtension);
      const models = withOutputBudget(createProviderModels(provider, primaryModelId(provider), credential), 32768);
      const storage = await openNodeJsonlStorage(resolve(durableRoot, encodeURIComponent(provider.id)), BACKGROUND_CONTEXT);
      const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
      harness.resume();
      return { harness, storage, credential };
    })();
    harnesses.set(provider.id, bundle);
  }
  const current = await bundle;
  current.credential.value = provider.apiKey;
  return current;
}

async function rootFor(harness: HarnessInstance, provider: ProviderConfig) {
  return harness.root(BACKGROUND_CONTEXT, {
    agent: {
      model: {
        provider: provider.kind === 'deepseek' ? 'deepseek' : provider.id,
        modelId: primaryModelId(provider),
      },
    },
  });
}

function outcomeErrorMessage(outcome: TaskOutcome<AnswerResult> | undefined): string {
  return outcome && 'error' in outcome && outcome.error ? outcome.error.message : '';
}

async function submitLegacyAnswer(
  provider: ProviderConfig,
  modelId: string,
  sessionId: string,
  requestId: string,
  messages: Message[],
  quickAction: boolean,
  webSearch: boolean,
): Promise<AnswerResult> {
  const { harness } = await getHarness(provider);
  const root = await rootFor(harness, provider);
  const indexKey = `${sessionId}:${requestId}`;
  const { taskId } = await harness.commit(async tx => {
    const index = await tx.doc(RunIndexDoc, indexKey, null);
    if (index.taskId) return { taskId: index.taskId };
    const created = await tx.createTask(AnswerTask, {
      providerId: provider.id,
      modelId,
      sessionId,
      requestId,
      messages,
      quickAction,
      webSearch,
    }, { ownership: { kind: 'conversation' }, conversationId: root.id });
    index.taskId = created;
    index.sessionId = sessionId;
    index.requestId = requestId;
    return { taskId: created };
  }, BACKGROUND_CONTEXT);
  const settled = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
  const outcome = settled.state.outcome;
  if (outcome.status !== 'completed') {
    throw new Error(outcomeErrorMessage(outcome) || `回答任务未成功：${outcome.status}`);
  }
  return outcome.result;
}

function contextWindowFor(provider: ProviderConfig, modelId: string): number {
  return provider.kind === 'deepseek'
    ? deepseekModels.getModel('deepseek', modelId)?.contextWindow ?? 128000
    : provider.modelContexts?.[modelId] ?? 128000;
}

function compactionFor(provider: ProviderConfig, modelId: string) {
  return compactionForContextWindow(contextWindowFor(provider, modelId));
}

export function agentFor(
  provider: ProviderConfig,
  modelId: string,
  quickAction: boolean,
  webSearch: boolean,
  wantFetch: boolean,
): AgentChange {
  const instructions = [
    ANSWER_SYSTEM_PROMPT,
    quickAction ? QUICK_ACTION_SYSTEM_PROMPT : '',
    webSearch ? SEARCH_SYSTEM_PROMPT : '',
    wantFetch && !webSearch ? FETCH_SYSTEM_PROMPT : '',
  ].filter(Boolean).join('\n\n');
  return {
    model: { provider: provider.kind === 'deepseek' ? 'deepseek' : provider.id, modelId },
    extensions: [
      ...(webSearch ? [SearchExtension] : []),
      ...(wantFetch ? [FetchExtension] : []),
    ],
    // undefined 会保留 fork 父会话的旧上限，null 才表示清除。
    maxTurns: null,
    compaction: compactionFor(provider, modelId),
    ...(instructions ? { instructions } : {}),
  };
}

async function reusableParent(
  harness: HarnessInstance,
  input: DurableChatInput,
): Promise<{ conversation: Conversation; answerEntryId: EntryId } | null> {
  const { sessionId, parentRequestId, contextPlan } = input;
  if (!parentRequestId || (contextPlan && !contextPlan.parent)) return null;
  const parentIndex = await harness.snapshot(RunIndexDoc, `${sessionId}:${parentRequestId}`, BACKGROUND_CONTEXT);
  if (!parentIndex?.conversationId) return null;
  if (contextPlan?.parent && parentIndex.contextKey !== contextPlan.parent.contextKey) return null;
  const conversation = await harness.conversation(parentIndex.conversationId, BACKGROUND_CONTEXT);
  if (!conversation) return null;
  let answerEntryId = parentIndex.answerEntryId;
  if (!answerEntryId && parentIndex.submissionId) {
    const submission = await harness.submission(parentIndex.submissionId, BACKGROUND_CONTEXT);
    const record = await submission?.status(BACKGROUND_CONTEXT);
    if (record?.status === 'done') answerEntryId = record.answer ?? null;
  }
  if (!answerEntryId) return null;
  if (contextPlan?.parent) {
    const answer = await answerMessage(conversation, answerEntryId);
    if (!answer) return null;
    const key = createHash('sha256').update(messageParts(answer).text.trim()).digest('hex');
    if (key !== contextPlan.parent.answerKey) return null;
  }
  return { conversation, answerEntryId };
}

function rebuildInput(input: DurableChatInput): { history: Message[]; content: UserInput } {
  const lastUser = input.messages.findLastIndex(message => message.role === 'user');
  if (lastUser < 0) throw new Error('没有可提交的用户问题');
  const start = Math.min(input.contextPlan?.inputStart ?? lastUser, lastUser);
  const turn = input.messages.slice(start, lastUser + 1).filter(message => message.role === 'user');
  if (turn.length === 1) return { history: input.messages.slice(0, start), content: turn[0]!.content };
  const content = turn.flatMap(message => typeof message.content === 'string'
    ? [{ type: 'text' as const, text: message.content }]
    : message.content);
  return { history: input.messages.slice(0, start), content };
}

async function answerMessage(conversation: Conversation, answerEntryId: EntryId) {
  const { items } = await conversation.entries(
    { minEntryId: answerEntryId, maxEntryId: answerEntryId }, 1, undefined, BACKGROUND_CONTEXT,
  );
  return items[0]?.model?.find(message => message.role === 'assistant');
}

async function readAnswer(conversation: Conversation, answerEntryId: EntryId): Promise<AnswerResult> {
  const message = await answerMessage(conversation, answerEntryId);
  if (!message) throw new Error('会话中没有找到已完成的回答');
  const parts = messageParts(message);
  return { ...parts, stopReason: message.stopReason, usage: message.usage };
}

async function submitConversationAnswer(input: DurableChatInput): Promise<AnswerResult> {
  const { provider, sessionId, requestId, contextPlan, parentRequestId } = input;
  const { harness } = await getHarness(provider);
  const indexKey = `${sessionId}:${requestId}`;
  const existing = await harness.snapshot(RunIndexDoc, indexKey, BACKGROUND_CONTEXT);
  if (existing?.taskId) return submitLegacyAnswer(
    provider,
    input.modelId,
    sessionId,
    requestId,
    input.messages,
    input.quickAction ?? false,
    input.webSearch ?? false,
  );

  const agent = agentFor(provider, input.modelId, input.quickAction ?? false, input.webSearch ?? false, messagesNeedFetch(input.messages));
  const admit = (conversation: Conversation, content: UserInput, expectedTip?: string) => harness.commit(async tx => {
    const index = await tx.doc(RunIndexDoc, indexKey, null);
    if (index.submissionId) return index.submissionId;
    const tip = await tx.doc(ConversationTipDoc, conversation.id);
    if (expectedTip !== undefined && tip.requestId !== expectedTip) return null;
    const submissionId = await conversation.submit(tx, {
      type: 'input', content, requestId, whenBusy: 'reject',
    });
    await configure(tx, conversation.id, agent);
    tip.requestId = requestId;
    index.taskId = null;
    index.sessionId = sessionId;
    index.requestId = requestId;
    index.conversationId = conversation.id;
    index.submissionId = submissionId;
    if (contextPlan) index.contextKey = contextPlan.contextKey;
    return submissionId;
  }, BACKGROUND_CONTEXT);

  let conversation: Conversation | undefined;
  let submissionId = existing?.submissionId ?? null;
  if (existing?.conversationId) {
    conversation = await harness.conversation(existing.conversationId, BACKGROUND_CONTEXT);
  }
  if (!conversation && existing) throw new Error('无法恢复已有会话');
  const rebuilt = rebuildInput(input);
  if (!conversation || !submissionId) {
    const parent = await reusableParent(harness, input);
    if (parent) {
      const latestUser = input.messages.findLast(message => message.role === 'user')!;
      const content = input.conversationContent || latestUser.content;
      if (contextPlan?.parent && !contextPlan.parent.fork) {
        try {
          submissionId = await admit(parent.conversation, content, parentRequestId);
        } catch (error) {
          if (!(error instanceof ConversationBusy)) throw error;
        }
      }
      if (submissionId) {
        conversation = parent.conversation;
      } else {
        conversation = await parent.conversation.fork(parent.answerEntryId, { ownership: { kind: 'ownerless' }, agent }, BACKGROUND_CONTEXT);
        submissionId = await admit(conversation, content);
      }
    } else {
      conversation = await harness.createConversation({
        ownership: { kind: 'ownerless' },
        agent,
        init: async (tx, conversationId) => {
          for (const message of rebuilt.history) {
            await tx.appendEntry(conversationId, { kind: 'resprout.history', model: [message] });
          }
        },
      }, BACKGROUND_CONTEXT);
      submissionId = await admit(conversation, rebuilt.content);
    }
  }

  if (!submissionId) throw new Error('无法提交回答任务');
  await attachWatch(requestId, conversation, submissionId);
  const submission = await harness.submission(submissionId, BACKGROUND_CONTEXT);
  if (!submission) throw new Error('无法读取已提交的回答任务');
  const settled = await submission.wait(BACKGROUND_CONTEXT);
  if (settled.status !== 'done') {
    if (settled.reason === 'turn_limit') {
      const turns = Number.parseInt(String(settled.detail ?? ''), 10);
      throw new Error(`回答中断：模型把${Number.isFinite(turns) ? ` ${turns} 轮` : ''}工具调用全部用完，没能写出最终回答。请把问题拆得更具体一些，或指出最需要看的文件。`);
    }
    const detail = typeof settled.detail === 'string' ? settled.detail : settled.reason;
    throw new Error(detail ?? '回答任务未成功');
  }
  const answerEntryId = settled.answer;
  if (!answerEntryId) throw new Error('已完成的回答缺少 answer entry');
  await harness.commit(async tx => {
    const index = await tx.doc(RunIndexDoc, indexKey, null);
    index.answerEntryId = answerEntryId;
  }, BACKGROUND_CONTEXT);
  return readAnswer(conversation, answerEntryId);
}

function runResult(task: TaskRecord<JsonValue, JsonValue, AnswerResult>, requestId: string): RunResult {
  const outcome = task.state.outcome;
  const checkpoint = task.state.checkpoint;
  const checkpointText = isRecord(checkpoint) && typeof checkpoint.text === 'string' ? checkpoint.text : '';
  const checkpointThinking = isRecord(checkpoint) && typeof checkpoint.thinking === 'string' ? checkpoint.thinking : '';
  const result: Partial<AnswerResult> = outcome?.result ?? {};
  return {
    requestId,
    status: outcome ? outcome.status === 'completed' ? 'done' : 'failed' : 'running',
    text: result.text ?? checkpointText,
    thinking: result.thinking ?? checkpointThinking,
    stopReason: result.stopReason ?? null,
    usage: result.usage ?? null,
    error: outcomeErrorMessage(outcome) || (outcome?.status === 'aborted' ? '回答已中止' : ''),
  };
}

function readId<T extends Id<string>>(value: unknown): T | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value as T : null;
}

async function conversationRunResult(
  harness: HarnessInstance,
  index: Readonly<RunIndex>,
): Promise<RunResult | null> {
  const conversationId = readId<ConversationId>(index.conversationId);
  const submissionId = readId<SubmissionId>(index.submissionId);
  if (!conversationId || !submissionId) return null;
  const conversation = await harness.conversation(conversationId, BACKGROUND_CONTEXT);
  const submission = await harness.submission(submissionId, BACKGROUND_CONTEXT);
  if (!conversation || !submission) return null;
  const record = await submission.status(BACKGROUND_CONTEXT);
  let result: Partial<AnswerResult> = {};
  if (record.status === 'done') {
    if (!record.answer) throw new Error('已完成的回答缺少 answer entry');
    result = await readAnswer(conversation, record.answer);
  } else {
    const live = await harness.snapshot(LiveDoc, conversationId, BACKGROUND_CONTEXT);
    if (live?.run?.inputs.includes(submissionId)) result = messageParts(live.generation?.message);
  }
  return {
    requestId: index.requestId,
    status: record.status === 'done' ? 'done' : record.status === 'unanswered' ? 'failed' : 'running',
    text: result.text ?? '',
    thinking: result.thinking ?? '',
    stopReason: result.stopReason ?? null,
    usage: result.usage ?? null,
    error: record.status === 'unanswered'
      ? typeof record.detail === 'string' ? record.detail : record.reason
      : '',
  };
}

export async function durableChat(input: DurableChatInput): Promise<AnswerResult> {
  const state = addListener(input.requestId, input.onEvent);
  const runKey = `${input.provider.id}:${input.sessionId}:${input.requestId}`;
  let run = answerRuns.get(runKey);
  if (!run) {
    run = submitConversationAnswer(input);
    answerRuns.set(runKey, run);
  }
  try {
    return await run;
  } finally {
    if (answerRuns.get(runKey) === run) answerRuns.delete(runKey);
    await removeListener(input.requestId, input.onEvent);
    if (state.listeners.size === 0 && state.watch) {
      await state.watch.stop().catch(() => {});
    }
  }
}

export async function reconcileRuns(sessionId: string): Promise<RunResult[]> {
  const runs: RunResult[] = [];
  for (const item of providerState().providers) {
    const modelId = item.modelIds[0];
    if (!modelId) continue;
    const selection = resolveProvider({ providerId: item.id, modelId });
    if (!selection) continue;
    const { provider } = selection;
    const { harness, storage } = await getHarness(provider);
    await scanDocumentsAll(storage, {
      scope: { kind: 'session' },
      kind: 'resprout.run',
      at: 'current',
    }, 1000, BACKGROUND_CONTEXT, async record => {
      const stored = await storage.document(record.id, 'current', BACKGROUND_CONTEXT);
      if (!stored || !isRecord(stored.value)) return;
      const index = stored.value as RunIndex;
      if (index.sessionId !== sessionId) return;
      const taskId = readId<TaskId<AnswerResult>>(index.taskId);
      if (taskId) {
        const task = await harness.getTask(taskId, BACKGROUND_CONTEXT);
        if (task) runs.push(runResult(task, index.requestId));
        return;
      }
      const result = await conversationRunResult(harness, index);
      if (result) runs.push(result);
    });
  }
  return runs;
}

export async function closeDurable(): Promise<void> {
  for (const state of listeners.values()) {
    if (state.watch) await state.watch.stop().catch(() => {});
  }
  listeners.clear();
  answerRuns.clear();
  const current = [...harnesses.values()];
  harnesses.clear();
  for (const promise of current) {
    try {
      const { harness } = await promise;
      await harness.close(BACKGROUND_CONTEXT);
    } catch {}
  }
}
