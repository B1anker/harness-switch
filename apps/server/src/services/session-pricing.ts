import type { TokenUsage } from '@seaveyon/harness-switch-shared';

type ModelPrice = {
  /** USD per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  match: string;
};

/** Ordered from specific variants to their family fallback. */
const PRICES: ModelPrice[] = [
  { match: 'claude-opus-5-5', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  { match: 'claude-sonnet-5-5', input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  { match: 'claude-haiku-5-5', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  { match: 'claude-opus-4-6', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: 'claude-opus-4-5', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: 'claude-sonnet-4-6', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: 'claude-sonnet-4-5', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: 'claude-sonnet-4', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: 'claude-haiku-4-5', input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  { match: 'claude-opus-4-1', input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  { match: 'claude-opus-4', input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  { match: 'gpt-5-mini', input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0 },
  { match: 'gpt-5.2', input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
  { match: 'gpt-5.1', input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
  { match: 'gpt-5', input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
  { match: 'glm-5.3-flashx', input: 0.37, output: 1.25, cacheRead: 0.075, cacheWrite: 0 },
  { match: 'glm-5.3-flash', input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0 },
  { match: 'glm-5.4', input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
  { match: 'glm-5.3', input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
  { match: 'glm-5.2', input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
  { match: 'glm-5.1', input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
  { match: 'glm-5', input: 1, output: 3.2, cacheRead: 0.2, cacheWrite: 0 },
  { match: 'glm-4.7-flashx', input: 0.07, output: 0.4, cacheRead: 0.01, cacheWrite: 0 },
  { match: 'glm-4.7-flash', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  { match: 'glm-4.7', input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 },
  { match: 'glm-4.6', input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 },
  { match: 'glm-4.5-airx', input: 1.1, output: 4.5, cacheRead: 0.22, cacheWrite: 0 },
  { match: 'glm-4.5-air', input: 0.2, output: 1.1, cacheRead: 0.03, cacheWrite: 0 },
  { match: 'glm-4.5-flash', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  { match: 'glm-4.5-x', input: 2.2, output: 8.9, cacheRead: 0.45, cacheWrite: 0 },
  { match: 'glm-4.5', input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 },
  { match: 'kimi-k2-thinking', input: 1.15, output: 8, cacheRead: 0.15, cacheWrite: 0 },
  { match: 'kimi-k2-turbo', input: 1.15, output: 8, cacheRead: 0.15, cacheWrite: 0 },
];

/** Undefined means unpriced, never a silent $0 assertion. */
export function estimateCost(model: string, usage: TokenUsage): number | undefined {
  const normalized = model.toLowerCase().replace(/\[1m\]$/g, '');
  const price = PRICES.find((candidate) => matchesModel(normalized, candidate.match));
  if (!price) {
    return undefined;
  }
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  );
}

function matchesModel(model: string, match: string): boolean {
  if (match === 'gpt-5-mini') {
    return model.endsWith(match);
  }
  if (match === 'gpt-5.1' || match === 'gpt-5.2') {
    return (
      model.endsWith(match) ||
      model.endsWith(`${match}-codex`) ||
      model.endsWith(`${match}-chat-latest`)
    );
  }
  if (match === 'gpt-5') {
    return /(?:^|\/)gpt-5(?:-|$)/.test(model);
  }
  if (match === 'claude-sonnet-4' || match === 'claude-opus-4') {
    return model.endsWith(match) || model.includes(`${match}-2025`);
  }
  if (match === 'glm-5' || match === 'glm-4.7' || match === 'glm-4.6' || match === 'glm-4.5') {
    return model.endsWith(match);
  }
  return model.includes(match);
}
