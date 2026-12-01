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

function bounds(nodes: ConversationNode[]) {
  return nodes.reduce((result, node) => {
    const { x, y, w, h } = placementNodeBounds(node);
    return { left: Math.min(result.left, x), top: Math.min(result.top, y), right: Math.max(result.right, x + w), bottom: Math.max(result.bottom, y + h) };
  }, { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

function originalBounds(nodes: ConversationNode[]) {
  const original = nodes.filter(node => !node.data.knowledgeGroupId);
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

export function positionKnowledgeResults(nodes: ConversationNode[], groups: NonNullable<Session['knowledgeGroups']>): ConversationNode[] {
  const area = originalBounds(nodes);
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

export function knowledgeBundleGeometry(nodes: ConversationNode[], collapsed: boolean) {
  const area = originalBounds(nodes);
  const right = area.right + FRAME_PADDING;
  const width = collapsed ? KNOWLEDGE_BUNDLE_WIDTH : Math.max(KNOWLEDGE_BUNDLE_WIDTH, right - area.left + FRAME_PADDING);
  const height = collapsed ? KNOWLEDGE_BUNDLE_HEIGHT : Math.max(KNOWLEDGE_BUNDLE_HEIGHT, area.bottom - area.top + FRAME_HEADER + FRAME_PADDING);
  return { position: { x: right - width, y: area.top - FRAME_HEADER }, size: { width, height } };
}

export function projectKnowledgeBundle(nodes: ConversationNode[], edges: ConversationEdge[], session: Session, pinnedId?: string | null) {
  if (!session.knowledgeGroups?.length || pinnedId) return { nodes, edges };
  const original = nodes.filter(node => !node.data.knowledgeGroupId);
  const collapsed = session.knowledgeBundleCollapsed !== false;
  const { position, size } = knowledgeBundleGeometry(nodes, collapsed);
  const id = knowledgeBundleId(session.id);
  const bundle: ConversationNode = {
    id,
    type: 'knowledge-bundle',
    position,
    style: { ...size, pointerEvents: 'none' },
    measured: size,
    draggable: original.length > 0,
    dragHandle: collapsed ? '.knowledge-bundle-toggle' : '.node-drag-edge',
    selectable: original.length > 0,
    selected: original.length > 0 && original.every(node => node.selected),
    deletable: false,
    connectable: false,
    focusable: false,
    data: {
      role: 'user', nodeType: 'root', content: '原问答', model: null,
      pending: false, error: '', createdAt: 0,
      knowledgeBundle: { collapsed, count: original.length },
    },
  };
  const resultNodes = nodes.filter(node => node.data.knowledgeGroupId);
  const visible = collapsed ? resultNodes : nodes;
  const visibleIds = new Set(visible.map(node => node.id));
  const visibleEdges = collapsed ? edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target)) : edges;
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
