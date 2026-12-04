import { createHash, createHmac } from 'node:crypto';
import { modelFactsSchema } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import type { AdapterProfile } from './types';

export const DESKTOP_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type DesktopEffort = (typeof DESKTOP_EFFORTS)[number];

const ONE_M_SUFFIX = /\[1m\]$/i;
const SYNTHETIC_ROUTE_ID = /^hsw-claude-route-[0-9a-f]{24}$/;
// Desktop validates the gateway route ID independently of its display label.
const CLAUDE_ROUTE = /claude|anthropic|sonnet|opus|haiku|fable/i;
const NON_CLAUDE_ROUTE =
  /ark-code|astron|command-r|deepseek|doubao|gemini|gemma|glm|gpt|grok|hermes|hy3|kimi|lfm|\bling\b|llama|longcat|mimo|minimax|mistral|mixtral|moonshot|nemotron|openai|phi-|qianfan|qwen|tc-code|\bunic\b|yi-|stepfun|step-3|seed-|bytedance|hunyuan|granite|amazon\.nova|nova-|devstral|ministral|ernie|codex|arcee|trinity|abab|phi\d|\bk2\.|\bm2\.|jamba|arctic|solar|mercury|zamba|kat-coder|\bds-|dpsk/i;

const catalogSchema = z.array(
  z.object({
    model: z.string().trim().min(1),
    facts: modelFactsSchema.default({}),
  }),
);

const rawInferenceModelSchema = z.union([
  z.string().trim().min(1),
  z
    .object({
      name: z.string().trim().min(1),
      labelOverride: z.string().trim().optional(),
      supports1m: z.boolean().optional(),
      maxEffort: z.enum(DESKTOP_EFFORTS).optional(),
    })
    .passthrough(),
]);

type InferenceModelEntry = {
  name: string;
  labelOverride?: string;
  supports1m?: boolean;
  maxEffort?: DesktopEffort;
};

export const DESKTOP_AUTH_SCHEMES = ['bearer', 'x-api-key'] as const;
export type ClaudeDesktopAuthScheme = (typeof DESKTOP_AUTH_SCHEMES)[number];

export const DEFAULT_DESKTOP_GATEWAY_PORT = 18788;

/** Loopback port of the gateway Desktop starts; overridable so tests and parallel installs stay apart. */
export function desktopGatewayPort(): number {
  const configured = Number(process.env.HSW_DESKTOP_GATEWAY_PORT);
  return Number.isInteger(configured) && configured >= 1 && configured <= 65_535
    ? configured
    : DEFAULT_DESKTOP_GATEWAY_PORT;
}

/** Identifies the channel the token opens, so two profiles never share one. */
const GATEWAY_TOKEN_LABEL = 'hsw-claude-desktop-gateway';

/**
 * Derived from the profile rather than stored, so re-rendering is stable. Rotating the
 * key rotates the token too; Desktop answers a rejected token by running the helper again.
 */
export function desktopGatewayToken(profile: Pick<AdapterProfile, 'apiKey' | 'baseUrl'>): string {
  return createHmac('sha256', profile.apiKey)
    .update(`${GATEWAY_TOKEN_LABEL}:${profile.baseUrl}`)
    .digest('base64url');
}

export function isSyntheticDesktopRouteId(name: string): boolean {
  return SYNTHETIC_ROUTE_ID.test(name);
}

function desktopRouteId(upstream: string): string {
  return 'hsw-claude-route-' + createHash('sha256').update(upstream).digest('hex').slice(0, 24);
}

export function desktopGatewayModels(models: InferenceModelEntry[]) {
  return models.map((model, index) => ({
    upstream: model.name,
    entry: {
      ...model,
      name: desktopRouteId(model.name),
      labelOverride: model.labelOverride ?? model.name,
      // Tagging the default route with the Sonnet family tier satisfies Desktop's Auto
      // mode model list check when `inferenceModels` holds synthetic route IDs.
      ...(index === 0 ? { anthropicFamilyTier: 'sonnet' as const, isFamilyDefault: true } : {}),
    },
  }));
}

export function usesDesktopGateway(models: InferenceModelEntry[]): boolean {
  return models.some(({ name }) => !isClaudeDesktopGatewayModel(name));
}

export function isClaudeDesktopGatewayModel(name: string): boolean {
  return CLAUDE_ROUTE.test(name) && !NON_CLAUDE_ROUTE.test(name);
}

function normalizeModelId(raw: string): { name: string; supports1m: boolean } {
  const trimmed = raw.trim();
  if (ONE_M_SUFFIX.test(trimmed)) {
    return { name: trimmed.replace(ONE_M_SUFFIX, '').trim(), supports1m: true };
  }
  return { name: trimmed, supports1m: false };
}

function highestDesktopEffort(efforts: readonly string[] | undefined): DesktopEffort | undefined {
  if (!efforts?.length) {
    return undefined;
  }
  const matched = DESKTOP_EFFORTS.filter((level) => efforts.includes(level));
  return matched.at(-1);
}

/**
 * Builds `inferenceModels` with `profile.model` first — Claude Desktop treats index 0 of
 * `inferenceModels` as its default startup model (`KC(e)[0]`).
 */
export function buildInferenceModels(profile: AdapterProfile): InferenceModelEntry[] {
  const byName = new Map<string, InferenceModelEntry>();
  const upsert = (candidate: InferenceModelEntry): void => {
    if (!candidate.name) {
      return;
    }
    const existing = byName.get(candidate.name);
    if (!existing) {
      byName.set(candidate.name, { ...candidate });
      return;
    }
    if (candidate.labelOverride && !existing.labelOverride) {
      existing.labelOverride = candidate.labelOverride;
    }
    if (candidate.supports1m) {
      existing.supports1m = true;
    }
    if (candidate.maxEffort && !existing.maxEffort) {
      existing.maxEffort = candidate.maxEffort;
    }
  };

  const catalogEntries: InferenceModelEntry[] = [];
  if (profile.extras.modelCatalog) {
    const parsed = catalogSchema.safeParse(safeJson(profile.extras.modelCatalog));
    if (parsed.success) {
      for (const item of parsed.data) {
        const normalized = normalizeModelId(item.model);
        const supports1m =
          normalized.supports1m ||
          (item.facts.contextWindow !== undefined && item.facts.contextWindow >= 1_000_000);
        const maxEffort =
          item.facts.reasoningSupported === false
            ? undefined
            : highestDesktopEffort(item.facts.supportedReasoningEfforts);
        catalogEntries.push({
          name: normalized.name,
          ...(supports1m ? { supports1m: true } : {}),
          ...(maxEffort ? { maxEffort } : {}),
        });
      }
    }
  }
  const manualEntries = parseManualModelLines(profile.extras.models);
  const supplementary = [...catalogEntries, ...manualEntries];

  let primary = normalizeModelId(profile.model);
  if (isSyntheticDesktopRouteId(primary.name)) {
    // Recover from profiles backfilled from an earlier synthetic local-gateway route ID.
    const matched = supplementary.find((item) => desktopRouteId(item.name) === primary.name);
    if (matched) {
      primary = {
        name: matched.name,
        supports1m: primary.supports1m || Boolean(matched.supports1m),
      };
    } else if (supplementary.length > 0) {
      primary = { name: '', supports1m: false };
    }
  }
  if (primary.name) {
    upsert({
      name: primary.name,
      ...(primary.supports1m ? { supports1m: true } : {}),
    });
  }

  for (const item of supplementary) {
    upsert(item);
  }

  return [...byName.values()];
}

function parseManualModelLines(raw: string | undefined): InferenceModelEntry[] {
  if (!raw) {
    return [];
  }
  const results: InferenceModelEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eq = trimmed.indexOf('=');
    const idPart = eq > 0 ? trimmed.slice(0, eq).trim() : trimmed;
    const labelPart = eq > 0 ? trimmed.slice(eq + 1).trim() : '';
    const normalized = normalizeModelId(idPart);
    if (!normalized.name) {
      continue;
    }
    results.push({
      name: normalized.name,
      ...(labelPart ? { labelOverride: labelPart } : {}),
      ...(normalized.supports1m ? { supports1m: true } : {}),
    });
  }
  return results;
}

export function parseLiveInferenceModels(raw: unknown): InferenceModelEntry[] {
  const parsed = z.array(rawInferenceModelSchema).safeParse(raw);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.map((item) => {
    if (typeof item === 'string') {
      const normalized = normalizeModelId(item);
      return {
        name: normalized.name,
        ...(normalized.supports1m ? { supports1m: true } : {}),
      };
    }
    const normalized = normalizeModelId(item.name);
    return {
      name: normalized.name,
      ...(item.labelOverride ? { labelOverride: item.labelOverride } : {}),
      ...(item.supports1m || normalized.supports1m ? { supports1m: true } : {}),
      ...(item.maxEffort ? { maxEffort: item.maxEffort } : {}),
    };
  });
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
