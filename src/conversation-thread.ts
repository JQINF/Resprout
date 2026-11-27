import { DEFAULT_ANSWER_SIZE } from './session.ts';
import type { ConversationEdge, ConversationNode } from './session.ts';

export interface ConversationThread {
  id: string;
  rootId: string;
  messageIds: string[];
  tailId: string;
  hasParent: boolean;
  model: ConversationNode['data']['model'];
  node: ConversationNode;
}

export function conversationThreadId(rootId: string): string {
  return `thread:${rootId}`;
}

export function conversationThreadRootId(id: string): string | null {
  return id.startsWith('thread:') ? id.slice('thread:'.length) : null;
}

function numericDimension(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function buildConversationThreads(
  nodes: ConversationNode[],
  edges: ConversationEdge[],
  rootIds: readonly string[],
): ConversationThread[] {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const incomingByTarget = new Map(edges.map(edge => [edge.target, edge]));
  const outgoingBySource = new Map<string, ConversationEdge[]>();
  for (const edge of edges) {
    const outgoing = outgoingBySource.get(edge.source);
    if (outgoing) outgoing.push(edge);
    else outgoingBySource.set(edge.source, [edge]);
  }
  const rootIdSet = new Set(rootIds);
  const claimed = new Set<string>();
  const threads: ConversationThread[] = [];

  for (const rootId of rootIds) {
    const root = nodeById.get(rootId);
    if (!root || root.data.role !== 'assistant' || claimed.has(rootId)) continue;
    const messageIds: string[] = [];
    const incoming = incomingByTarget.get(rootId);
    const parent = incoming ? nodeById.get(incoming.source) : undefined;
    const firstQuestion = parent?.data.role === 'user' ? parent : undefined;
    if (firstQuestion && !claimed.has(firstQuestion.id)
      && firstQuestion.data.nodeType !== 'multi' && firstQuestion.data.nodeType !== 'interactive') {
      messageIds.push(firstQuestion.id);
      claimed.add(firstQuestion.id);
    }
    messageIds.push(rootId);
    claimed.add(rootId);

    let currentId = rootId;
    while (true) {
      const deriveQuestions = (outgoingBySource.get(currentId) ?? []).filter(edge => {
        const target = nodeById.get(edge.target);
        return edge.data.kind === 'derive' && target?.data.role === 'user' && target.data.nodeType === 'question';
      });
      const questions = root.data.threadRootId === rootId
        ? deriveQuestions.filter(edge => nodeById.get(edge.target)?.data.threadRootId === rootId)
        : deriveQuestions;
      if (questions.length !== 1) break;
      const questionEdge = questions[0]!;
      const question = nodeById.get(questionEdge.target);
      if (!question || claimed.has(question.id)) break;
      if (question.data.threadRootId && question.data.threadRootId !== rootId) break;
      const answers = (outgoingBySource.get(question.id) ?? []).filter(edge => {
        const target = nodeById.get(edge.target);
        return edge.data.kind === 'derive' && target?.data.role === 'assistant';
      });
      if (answers.length === 1) {
        const answer = nodeById.get(answers[0]!.target);
        if (!answer || claimed.has(answer.id) || (rootIdSet.has(answer.id) && answer.id !== rootId)) break;
      }
      messageIds.push(question.id);
      claimed.add(question.id);
      if (answers.length !== 1) break;
      const answerId = answers[0]!.target;
      messageIds.push(answerId);
      claimed.add(answerId);
      currentId = answerId;
    }

    const width = root.measured?.width ?? numericDimension(root.style?.width, DEFAULT_ANSWER_SIZE.width);
    const height = root.measured?.height ?? numericDimension(root.style?.height, DEFAULT_ANSWER_SIZE.height);
    const tailId = messageIds[messageIds.length - 1] ?? rootId;
    const tailModel = nodeById.get(tailId)?.data.model ?? null;
    const upstreamId = firstQuestion ? incomingByTarget.get(firstQuestion.id)?.source : undefined;
    const upstreamModel = upstreamId ? nodeById.get(upstreamId)?.data.model : undefined;
    threads.push({
      id: conversationThreadId(rootId),
      rootId,
      messageIds,
      tailId,
      hasParent: Boolean(incoming),
      model: parent?.data.model ?? upstreamModel ?? tailModel,
      node: {
        ...root,
        id: conversationThreadId(rootId),
        type: 'thread',
        style: { ...root.style, width, height },
        measured: { width, height },
        data: {
          ...root.data,
          threadRootId: rootId,
          threadMessageIds: messageIds,
        },
      },
    });
  }
  return threads;
}

export function conversationThreadForNode(
  id: string,
  threads: readonly ConversationThread[],
): ConversationThread | undefined {
  const rootId = conversationThreadRootId(id);
  return threads.find(thread => thread.id === id || thread.rootId === rootId || thread.messageIds.includes(id));
}
