import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import type { ModelContexts, ProviderConfig } from './provider-store.ts';

type ProviderContextConfig = Pick<ProviderConfig, 'kind' | 'baseUrl' | 'modelContexts'>;

let catalog: Map<string, ModelContexts> | undefined;

function endpointKey(value: string): string {
  const url = new URL(value);
  if (url.hostname.toLowerCase() === 'api.kimi.ai') url.hostname = 'api.kimi.com';
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function deepseekContexts(): ModelContexts {
  return Object.fromEntries(getBuiltinModels('deepseek').map(model => [model.id, model.contextWindow]));
}

function builtinCatalog(): Map<string, ModelContexts> {
  if (catalog) return catalog;
  catalog = new Map();
  for (const provider of getBuiltinProviders()) {
    for (const model of getBuiltinModels(provider)) {
      if (!model.baseUrl || !Number.isFinite(model.contextWindow) || model.contextWindow <= 0) continue;
      let key = '';
      try {
        key = endpointKey(model.baseUrl);
      } catch {
        continue;
      }
      const contexts = catalog.get(key) ?? {};
      contexts[model.id] = model.contextWindow;
      catalog.set(key, contexts);
    }
  }
  return catalog;
}

function localContexts(provider: ProviderContextConfig): ModelContexts {
  if (provider.kind === 'deepseek') return deepseekContexts();
  try {
    return builtinCatalog().get(endpointKey(provider.baseUrl)) ?? {};
  } catch {
    return {};
  }
}

export function modelContextsForProvider(provider: ProviderContextConfig): ModelContexts {
  return { ...localContexts(provider), ...(provider.modelContexts ?? {}) };
}
