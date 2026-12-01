import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import type { MutableModels } from '@earendil-works/pi-ai';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';
import { modelReasoningLevels } from '../src/model-config.ts';
import type { ModelReasoningLevel, ProviderModelCatalog } from '../src/model-config.ts';

interface ProviderCatalogTarget {
  kind: 'deepseek' | 'openai';
}

export const deepseekModels: MutableModels = createModels();
deepseekModels.setProvider(deepseekProvider());

function adjustableThinkingLevels(modelId: string): ModelReasoningLevel[] | undefined {
  const model = deepseekModels.getModel('deepseek', modelId);
  if (!model || model.api !== 'openai-completions') return undefined;
  const levels = getSupportedThinkingLevels(model).filter((level): level is ModelReasoningLevel => level !== 'off');
  return levels.length ? levels : undefined;
}

export function modelCatalogForProvider(provider: ProviderCatalogTarget): ProviderModelCatalog {
  if (provider.kind !== 'deepseek') return {};
  return Object.fromEntries(deepseekModels.getModels('deepseek').map(model => [model.id, {
    name: model.name || model.id,
    contextWindow: model.contextWindow,
    thinkingLevels: adjustableThinkingLevels(model.id),
  }]));
}

export function supportedModelReasoning(provider: ProviderCatalogTarget, modelId: string, value: unknown): ModelReasoningLevel | undefined {
  if (provider.kind !== 'deepseek' || typeof value !== 'string') return undefined;
  if (!modelReasoningLevels.includes(value as ModelReasoningLevel)) return undefined;
  return adjustableThinkingLevels(modelId)?.includes(value as ModelReasoningLevel) ? value as ModelReasoningLevel : undefined;
}
