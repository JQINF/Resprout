import type { ChatAgentMessageEvent, ChatToolCallEvent } from './api.ts';
import type { InteractiveAgentActivity } from './session.ts';

function activityId(activities: readonly InteractiveAgentActivity[], event: ChatAgentMessageEvent | ChatToolCallEvent): string {
  if (event.type === 'agent_message') return event.id;
  if (event.id) return event.id;
  let suffix = 1;
  for (const activity of activities) {
    const match = /^tool:(\d+)$/.exec(activity.id);
    if (match) suffix = Math.max(suffix, Number(match[1]) + 1);
  }
  return `tool:${suffix}`;
}

export function applyInteractiveAgentActivity(
  activities: readonly InteractiveAgentActivity[],
  event: ChatAgentMessageEvent | ChatToolCallEvent,
): InteractiveAgentActivity[] {
  const id = activityId(activities, event);
  const index = activities.findIndex(activity => activity.id === id);
  const activity: InteractiveAgentActivity = event.type === 'agent_message'
    ? { id, kind: 'message', text: event.text, thinking: event.thinking }
    : {
        id,
        kind: 'tool',
        name: event.name,
        status: event.status ?? 'done',
        arguments: event.arguments,
        ...(event.result !== undefined ? { result: event.result } : {}),
        ...(event.error !== undefined ? { error: event.error } : {}),
      };
  if (index < 0) return [...activities, activity];
  const next = [...activities];
  next[index] = activity;
  return next;
}
