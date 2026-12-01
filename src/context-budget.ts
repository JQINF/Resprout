export type ContextMessageKind =
  | 'task'
  | 'history'
  | 'selection'
  | 'instruction'
  | 'image'
  | 'document'
  | 'notice'
  | 'meta'
  | 'page';

export interface LooseMessage {
  role: string;
  content: string;
  kind?: string;
  assetId?: string | null;
}

export interface PromptMessage extends LooseMessage {
  role: 'user' | 'assistant';
  content: string;
  kind?: ContextMessageKind;
  assetId?: string;
  pathDepth?: number;
}

export interface ContextMessage extends PromptMessage {
  kind: ContextMessageKind;
  index?: number;
}

export interface FitMessagesOptions {
  budget?: number;
  recentHistory?: number;
}

export const CONTEXT_BUDGETS = {
  chat: 24000,
  interactive: 20000,
} as const;

type ContextPurpose = keyof typeof CONTEXT_BUDGETS;

function isContextPurpose(value: string): value is ContextPurpose {
  return value === 'chat' || value === 'interactive';
}

export function contextBudgetFor(purpose: string, contextWindow?: number | null): number {
  const fallback = isContextPurpose(purpose) ? CONTEXT_BUDGETS[purpose] : CONTEXT_BUDGETS.chat;
  const window = Number(contextWindow);
  if (!Number.isFinite(window) || window <= 0) return fallback;
  return Math.max(512, Math.floor(window * 0.65));
}

export function knowledgeRefinementBudget(contextWindow?: number): { input: number; output: number } {
  const window = contextWindow && Number.isFinite(contextWindow) && contextWindow > 0 ? Math.floor(contextWindow) : 36_000;
  const output = Math.max(1, Math.min(4096, Math.floor(window / 4)));
  // Reserve room for the provider's message envelope, system prompt and response schema.
  const input = Math.max(0, Math.min(Math.floor(window * 0.65), window - output - 512));
  return { input, output };
}

export function estimateKnowledgeRequestTokens(content: string): number {
  return Math.ceil(estimateTextTokens(content) * 1.1) + 4;
}

const sourceContexts = new WeakMap<readonly LooseMessage[], readonly PromptMessage[]>();

export function originalContextMessages(messages: readonly PromptMessage[]): PromptMessage[];
export function originalContextMessages(messages: readonly LooseMessage[]): LooseMessage[];
export function originalContextMessages(messages: readonly LooseMessage[]): LooseMessage[] {
  const source: readonly LooseMessage[] = sourceContexts.get(messages) ?? messages;
  return [...source];
}

export function durableConversationContent(messages: readonly PromptMessage[], hasParent: boolean): string {
  return messages
    .filter(message => message.kind !== 'history' && message.kind !== 'notice' && message.kind !== 'image')
    .filter(message => !hasParent || message.pathDepth === undefined || message.pathDepth === 0)
    .map(message => message.content)
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

const REQUIRED_KINDS: ReadonlySet<string> = new Set(['task', 'selection', 'page', 'instruction', 'image']);

function characterWeight(character: string): number {
  if (/\s/.test(character)) return 0.25;
  return (character.codePointAt(0) ?? 0) > 0xff ? 1 : 0.25;
}

export function estimateTextTokens(value: unknown): number {
  let tokens = 0;
  for (const character of String(value ?? '')) tokens += characterWeight(character);
  return Math.ceil(tokens);
}

function messageTokens(message: Pick<PromptMessage, 'content'>): number {
  return estimateTextTokens(message.content) + 4;
}

function takeTokens(text: string, maximum: number, fromEnd = false): string {
  const characters = fromEnd ? [...text].reverse() : [...text];
  let tokens = 0;
  let result = '';
  for (const character of characters) {
    const weight = characterWeight(character);
    if (tokens + weight > maximum) break;
    tokens += weight;
    result += character;
  }
  return fromEnd ? [...result].reverse().join('') : result;
}

export function abbreviateToTokens(value: unknown, maximum: number): string {
  const text = String(value ?? '');
  const limit = Math.max(0, Math.floor(maximum));
  if (estimateTextTokens(text) <= limit) return text;
  if (limit === 0) return '';
  const marker = '\n…[该段中部已省略]…\n';
  const markerTokens = estimateTextTokens(marker);
  if (limit <= markerTokens + 2) return takeTokens(text, limit);
  const available = limit - markerTokens;
  const head = takeTokens(text, Math.floor(available * 0.6));
  const tail = takeTokens(text, available - Math.floor(available * 0.6), true);
  const result = `${head}${marker}${tail}`;
  return estimateTextTokens(result) <= limit ? result : takeTokens(text, limit);
}

export function splitTextToTokens(value: unknown, maximum: number): string[] {
  const text = String(value ?? '');
  if (!text) return [];
  const limit = Math.max(1, Math.floor(maximum));
  const segments: string[] = [];
  let rest = text;
  while (rest) {
    let tokens = 0;
    let length = 0;
    let boundary = 0;
    for (const character of rest) {
      const weight = characterWeight(character);
      if (tokens + weight > limit) break;
      tokens += weight;
      length += character.length;
      if (/[\n。！？；.!?;]/.test(character)) boundary = length;
    }
    if (length === 0) throw new Error('无法按给定 token 预算拆分文本');
    if (length < rest.length && boundary > 0 && boundary * 2 >= length) length = boundary;
    segments.push(rest.slice(0, length));
    rest = rest.slice(length);
  }
  return segments;
}

function totalTokensOf(items: readonly PromptMessage[]): number {
  return items.reduce((total, message) => total + messageTokens(message), 0);
}

export function fitMessagesToBudget(
  messages: readonly PromptMessage[],
  { budget = CONTEXT_BUDGETS.chat, recentHistory = Infinity }: FitMessagesOptions = {},
): ContextMessage[] {
  const working: ContextMessage[] = messages.map((message, index) => ({
    ...message,
    index,
    content: String(message.content ?? ''),
    kind: message.kind ?? 'history',
  }));
  const totalBudget = Math.max(0, Math.floor(budget));
  const contentBudget = totalBudget - Math.min(128, Math.floor(totalBudget / 4));
  const allRequired = working.filter(message => REQUIRED_KINDS.has(message.kind)
    && (message.kind !== 'selection' || (message.pathDepth ?? 0) === 0));
  const requiredSet = new Set(allRequired);
  const optional = working.filter(message => !requiredSet.has(message));
  const omitted = new Set<ContextMessage>();
  const maximumRequiredCount = Math.floor(contentBudget / 5);
  const required = allRequired.slice(Math.max(0, allRequired.length - maximumRequiredCount));
  for (const message of allRequired) if (!required.includes(message)) omitted.add(message);
  const requiredTruncated = new Set<ContextMessage>();
  const shrinkToFloor = (floor: number): void => {
    const shrinkOrder = [...required].sort((a, b) => messageTokens(b) - messageTokens(a));
    while (totalTokensOf(required) > contentBudget) {
      const target = shrinkOrder.find(message => estimateTextTokens(message.content) > floor);
      if (!target) break;
      const contentTokens = messageTokens(target) - 4;
      const reduction = Math.min(totalTokensOf(required) - contentBudget, contentTokens - floor);
      target.content = abbreviateToTokens(target.content, contentTokens - reduction);
      requiredTruncated.add(target);
    }
  };
  shrinkToFloor(512);
  if (totalTokensOf(required) > contentBudget) shrinkToFloor(64);
  if (totalTokensOf(required) > contentBudget) {
    const share = Math.max(1, Math.floor((contentBudget - required.length * 4) / required.length));
    for (const message of required) {
      if (estimateTextTokens(message.content) <= share) continue;
      message.content = abbreviateToTokens(message.content, share);
      requiredTruncated.add(message);
    }
  }

  const history = recentHistory > 0 ? optional.filter(message => message.kind === 'history').slice(-recentHistory) : [];
  const candidates: ContextMessage[][] = [];
  while (history.length) {
    const latest = history.pop()!;
    const question = history.at(-1);
    candidates.push(latest.role === 'assistant' && question?.role === 'user' ? [history.pop()!, latest] : [latest]);
  }
  candidates.push(...optional.filter(message => message.kind === 'document' || message.kind === 'selection')
    .reverse().map(message => [message]));
  const kept = new Set<ContextMessage>(required);
  let usedTokens = totalTokensOf(required);
  let optionalTruncated = 0;
  for (const group of candidates) {
    const remaining = contentBudget - usedTokens;
    const cost = totalTokensOf(group);
    if (cost > remaining && remaining < 128 * group.length) continue;
    const share = Math.floor(remaining / group.length);
    let available = remaining;
    for (const [index, message] of group.entries()) {
      const allocation = index === group.length - 1 ? available : share;
      if (cost > remaining && messageTokens(message) > allocation) {
        message.content = abbreviateToTokens(message.content, allocation - 4);
        optionalTruncated += 1;
      }
      const tokens = messageTokens(message);
      kept.add(message);
      usedTokens += tokens;
      available -= tokens;
    }
  }
  for (const message of optional) if (!kept.has(message)) omitted.add(message);

  const notices: string[] = [];
  if (omitted.size) notices.push(`省略了 ${omitted.size} 条较早或低优先级材料`);
  if (requiredTruncated.size) notices.push(`${requiredTruncated.size} 条高优先级材料保留为节选`);
  if (optionalTruncated) notices.push(`${optionalTruncated} 条历史消息或资料保留为节选`);
  const result: ContextMessage[] = working.filter(message => kept.has(message));
  if (notices.length) {
    const notice: ContextMessage = {
      role: 'user',
      kind: 'notice',
      content: `上下文管理说明：${notices.join('；')}。当前任务、选中原文和最近上下文优先保留。`,
    };
    const current = result.findIndex(message => message.pathDepth === 0 || message.kind === 'task' || message.kind === 'instruction');
    if (usedTokens + messageTokens(notice) <= totalBudget) result.splice(current < 0 ? result.length : current, 0, notice);
  }
  sourceContexts.set(result, messages);
  return result;
}
