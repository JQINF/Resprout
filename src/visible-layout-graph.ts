import type { ConversationEdge, ConversationNode } from './session.ts';
import { buildConversationThreads } from './conversation-thread.ts';

function answeredQuestionIds(nodes: ConversationNode[], edges: ConversationEdge[]): Set<string> {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  return new Set(edges
    .filter(edge => nodeById.get(edge.source)?.data.nodeType === 'question' && nodeById.get(edge.target)?.data.role === 'assistant')
    .map(edge => edge.source));
}

function pinnedSubtreeIds(nodes: ConversationNode[], edges: ConversationEdge[], pinnedId: string): Set<string> {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const incomingByTarget = new Map(edges.map(edge => [edge.target, edge]));
  const answered = answeredQuestionIds(nodes, edges);
  const virtualSource = (edge: ConversationEdge): string | null => {
    if (answered.has(edge.source) && nodeById.get(edge.target)?.data.role === 'assistant') {
      return incomingByTarget.get(edge.source)?.source ?? null;
    }
    return edge.source;
  };
  const visible = new Set([pinnedId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const edge of edges) {
      if (visible.has(edge.target)) continue;
      const source = virtualSource(edge);
      if (source !== null && visible.has(source)) {
        visible.add(edge.target);
        grew = true;
      }
    }
  }
  return visible;
}

export function visibleLayoutGraph(
  nodes: ConversationNode[],
  edges: ConversationEdge[],
  pinnedId: string | null = null,
  conversationRootIds: readonly string[] = [],
): { nodes: ConversationNode[]; edges: ConversationEdge[] } {
  if (pinnedId) {
    const visible = pinnedSubtreeIds(nodes, edges, pinnedId);
    nodes = nodes.filter(node => visible.has(node.id));
    edges = edges.filter(edge => visible.has(edge.target));
  }
  const threads = buildConversationThreads(nodes, edges, conversationRootIds);
  const threadByMember = new Map<string, (typeof threads)[number]>();
  for (const thread of threads) {
    for (const id of thread.messageIds) threadByMember.set(id, thread);
  }
  const checkpoints = answeredQuestionIds(nodes, edges);
  const incomingByTarget = new Map(edges.map(edge => [edge.target, edge]));
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const threadByRoot = new Map(threads.map(thread => [thread.rootId, thread]));
  const visibleNodes = nodes.flatMap(node => {
    if (checkpoints.has(node.id)) return [];
    const thread = threadByRoot.get(node.id);
    if (thread) return [thread.node];
    if (threadByMember.has(node.id)) return [];
    return [node];
  });
  const visibleEdges = edges.flatMap((edge): ConversationEdge[] => {
    if (checkpoints.has(edge.target)) return [];
    let source = edge.source;
    let target = edge.target;
    let data = edge.data;
    if (checkpoints.has(edge.source) && nodeById.get(edge.target)?.data.role === 'assistant') {
      const incoming = incomingByTarget.get(edge.source);
      if (!incoming) return [];
      source = incoming.source;
      data = {
        ...data,
        checkpoint: true,
        anchor: incoming.data?.anchor ?? data?.anchor,
        highlightId: incoming.data?.highlightId ?? data?.highlightId,
      };
    }
    const sourceThread = threadByMember.get(source);
    const targetThread = threadByMember.get(target);
    if (sourceThread && sourceThread === targetThread) return [];
    if (sourceThread) {
      data = { ...data, threadRootId: sourceThread.rootId, sourceMessageId: source };
      source = sourceThread.id;
    }
    if (targetThread) target = targetThread.id;
    if (source === target) return [];
    return [{ ...edge, source, target, data }];
  });
  return { nodes: visibleNodes, edges: visibleEdges };
}
