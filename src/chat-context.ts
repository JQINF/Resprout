import type { PromptMessage } from './context-budget.ts';

export interface DurableContextPlan {
  contextKey: string;
  inputStart: number;
  parent?: {
    contextKey: string;
    answerKey: string;
    fork: boolean;
  };
}

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function contextKey(messages: readonly PromptMessage[]): Promise<string> {
  return sha256(JSON.stringify(messages.map(({ role, content, assetId }) => [role, content, assetId ?? null])));
}

export async function planDurableContext(
  original: readonly PromptMessage[],
  fitted: readonly PromptMessage[],
  parent?: { depth: number; answer: string; fork: boolean },
): Promise<DurableContextPlan> {
  const inputStart = fitted.findIndex(message => message.pathDepth === 0);
  const key = contextKey(original);
  // An intervening question or document must be replayed in its original role.
  if (!parent || original.some(message => {
    const depth = message.pathDepth ?? 0;
    return depth > 0 && (depth < parent.depth || (depth === parent.depth && message.role !== 'assistant'));
  })) {
    return { contextKey: await key, inputStart };
  }
  const [currentKey, parentKey, answerKey] = await Promise.all([
    key,
    contextKey(original.filter(message => (message.pathDepth ?? 0) > parent.depth)),
    sha256(parent.answer.trim()),
  ]);
  return { contextKey: currentKey, inputStart, parent: { contextKey: parentKey, answerKey, fork: parent.fork } };
}
