import { describe, expect, test } from 'bun:test';
import { makeUsage } from '../src/services/session-insights-types';
import { estimateCost } from '../src/services/session-pricing';

const usage = makeUsage(1_000_000, 1_000_000, 0, 0);

describe('session pricing', () => {
  test('prices only explicitly known model families', () => {
    expect(estimateCost('gpt-5-mini', usage)).toBe(2.25);
    expect(estimateCost('gpt-5.2', usage)).toBe(15.75);
    expect(estimateCost('openai/gpt-5-codex', usage)).toBe(11.25);
    expect(estimateCost('claude-opus-4-6', usage)).toBe(30);
    expect(estimateCost('glm-4.6', usage)).toBe(2.8);
  });

  test('leaves newer or different variants unpriced instead of inheriting a stale rate', () => {
    expect(estimateCost('gpt-5.3', usage)).toBeUndefined();
    expect(estimateCost('claude-opus-4-7', usage)).toBeUndefined();
    expect(estimateCost('glm-4.6V', usage)).toBeUndefined();
  });
});
