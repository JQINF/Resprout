export const modelReasoningLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ModelReasoningLevel = typeof modelReasoningLevels[number];
export type ModelReasoning = Record<string, ModelReasoningLevel>;

export interface ProviderModelInfo {
  name: string;
  contextWindow?: number;
  thinkingLevels?: ModelReasoningLevel[];
}

export type ProviderModelCatalog = Record<string, ProviderModelInfo>;

export const modelReasoningLabels: Record<ModelReasoningLevel, string> = {
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

export function formatModelContext(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return '未知';
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M tokens`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}k tokens`;
  return `${Math.round(value)} tokens`;
}
