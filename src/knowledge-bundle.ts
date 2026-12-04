import { placementNodeBounds } from './node-placement.ts';
import type { ConversationEdge, ConversationNode, Session } from './session.ts';

export const KNOWLEDGE_BUNDLE_WIDTH = 264;
export const KNOWLEDGE_BUNDLE_HEIGHT = 76;
const FRAME_PADDING = 32;
const FRAME_HEADER = 100;
const RESULT_GAP = 156;

export function knowledgeBundleId(sessionId: string): string {
  return `resprout:knowledge-bundle:${sessionId}`;
}

export function isKnowledgeBundleOriginal(node: ConversationNode, session: Session): boolean {
  return !node.data.knowledgeGroupId && (!session.knowledgeBundleNodeIds || session.knowledgeBundleNodeIds.includes(node.id));
}

function bounds(nodes: ConversationNode[]) {
  return nodes.reduce((result, node) => {
    const { x, y, w, h } = placementNodeBounds(node);
    return { left: Math.min(result.left, x), top: Math.min(result.top, y), right: Math.max(result.right, x + w), bottom: Math.max(result.bottom, y + h) };
  }, { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

function originalBounds(nodes: ConversationNode[], originalIds?: readonly string[]) {
  const ids = originalIds ? new Set(originalIds) : null;
  const original = nodes.filter(node => !node.data.knowledgeGroupId && (!ids || ids.has(node.id)));
  return original.length ? bounds(original) : { left: 0, top: 0, right: 0, bottom: 0 };
}

export function positionKnowledgeAnswer(nodes: ConversationNode[]) {
  const area = originalBounds(nodes);
  const existing = nodes.filter(node => node.data.knowledgeGroupId);
  return {
    x: area.right + FRAME_PADDING + RESULT_GAP,
    y: existing.length ? bounds(existing).bottom + 76 : area.top - FRAME_HEADER,
  };
}

export function positionKnowledgeResults(nodes: ConversationNode[], groups: NonNullable<Session['knowledgeGroups']>, originalIds?: readonly string[]): ConversationNode[] {
  const area = originalBounds(nodes, originalIds);
  let y = area.top - FRAME_HEADER;
  const positions = new Map<string, { x: number; y: number }>();
  for (const group of groups) {
    const members = nodes.filter(node => node.data.knowledgeGroupId === group.id);
    if (!members.length) continue;
    const box = bounds(members);
    const dx = area.right + FRAME_PADDING + RESULT_GAP - box.left;
    const dy = y - box.top;
    for (const member of members) positions.set(member.id, { x: member.position.x + dx, y: member.position.y + dy });
    y += box.bottom - box.top + 76;
  }
  return nodes.map(node => {
    const position = positions.get(node.id);
    return position ? { ...node, position } : node;
  });
}

export function knowledgeBundleGeometry(nodes: ConversationNode[], originalIds?: readonly string[]) {
  const area = originalBounds(nodes, originalIds);
  const width = KNOWLEDGE_BUNDLE_WIDTH;
  const height = KNOWLEDGE_BUNDLE_HEIGHT;
  return { position: { x: area.right + FRAME_PADDING - width, y: area.top - FRAME_HEADER }, size: { width, height } };
}

export function projectKnowledgeBundle(nodes: ConversationNode[], edges: ConversationEdge[], session: Session, pinnedId?: string | null) {
  if (!session.knowledgeGroups?.length || pinnedId) return { nodes, edges };
  const original = nodes.filter(node => isKnowledgeBundleOriginal(node, session));
  const originalIds = new Set(original.map(node => node.id));
  const { position, size } = knowledgeBundleGeometry(nodes, session.knowledgeBundleNodeIds);
  const id = knowledgeBundleId(session.id);
  const bundle: ConversationNode = {
    id,
    type: 'knowledge-bundle',
    position,
    style: { ...size, pointerEvents: 'none' },
    measured: size,
    draggable: original.length > 0,
    dragHandle: '.knowledge-bundle-toggle',
    selectable: original.length > 0,
    selected: original.length > 0 && original.every(node => node.selected),
    deletable: false,
    connectable: false,
    focusable: false,
    data: {
      role: 'user', nodeType: 'root', content: '原问答', model: null,
      pending: false, error: '', createdAt: 0,
      knowledgeBundle: { collapsed: true, count: original.length },
    },
  };
  const resultNodes = nodes.filter(node => node.data.knowledgeGroupId);
  const visible = nodes.filter(node => node.data.knowledgeGroupId || !originalIds.has(node.id));
  const visibleIds = new Set(visible.map(node => node.id));
  const visibleEdges = edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target));
  const links: ConversationEdge[] = resultNodes.filter(node => node.data.knowledgeSources?.length).map(node => ({
    id: `${id}:refines:${node.id}`,
    source: id,
    target: node.id,
    sourceHandle: 'right',
    type: 'thinking',
    selectable: false,
    deletable: false,
    focusable: false,
    data: { kind: 'derive', thinking: '', streaming: false, error: '', knowledgeLink: true },
  }));
  return { nodes: [bundle, ...visible], edges: [...visibleEdges, ...links] };
}
