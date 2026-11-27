import type { CompactionSettings } from '@earendil-works/pi-durable';

export function compactionForContextWindow(contextWindow: number): CompactionSettings {
  const window = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 128000;
  return {
    enabled: true,
    reserveTokens: Math.max(1, Math.floor(window * 0.15)),
    keepRecentTokens: Math.max(1, Math.floor(window * 0.35)),
    backgroundTokens: Math.max(1, Math.floor(window * 0.2)),
  };
}
