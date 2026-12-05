import { modelFactsSchema } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import type { AdapterProfile } from './types';

const ONE_M_SUFFIX = /\[1m\]$/i;

/**
 * Model IDs and aliases Claude Code's own catalog recognizes directly. Anything outside
 * this set needs `behavesAs` on its `modelPicker` row so Claude Code keeps the row in
 * `/model` and applies Sonnet/Opus capability & effort handling without altering the
 * upstream model ID sent to the gateway.
 */
const KNOWN_CLAUDE_CATALOG_PATTERN =
  /^(?:sonnet|opus|haiku|fable|best|opusplan|claude-(?:3|opus|sonnet|haiku|fable|mythos)-[a-z0-9.-]+)(?:\[1m\])?$/i;

const DEFAULT_BEHAVES_AS = 'claude-sonnet-4-6';

const catalogSchema = z.array(
  z.object({
    model: z.string().trim().min(1),
    facts: modelFactsSchema.default({}),
  }),
);

const pickerRowSchema = z
  .object({
    model: z.string().trim().min(1),
    label: z.string().trim().optional(),
    description: z.string().trim().optional(),
    behavesAs: z.string().trim().optional(),
  })
  .passthrough();

const modelPickerSchema = z
  .object({
    replaceBuiltInOptions: z.boolean().optional(),
    options: z.array(pickerRowSchema),
  })
  .passthrough();

export type ClaudePickerOption = {
  model: string;
  label?: string;
  behavesAs?: string;
};

export function isClaudeListMode(profile: AdapterProfile): boolean {
  if (profile.extras.modelMode === 'tiers') {
    return false;
  }
  return (
    profile.extras.modelMode === 'list' ||
    Boolean(profile.extras.models?.trim()) ||
    Boolean(profile.extras.modelCatalog)
  );
}

export function isKnownClaudeCatalogModel(modelId: string): boolean {
  return KNOWN_CLAUDE_MODEL_PATTERN_CHECK(modelId.trim());
}

function KNOWN_CLAUDE_MODEL_PATTERN_CHECK(trimmed: string): boolean {
  return KNOWN_CLAUDE_CATALOG_PATTERN.test(trimmed);
}

/**
 * Builds `~/.claude/settings.json`'s `modelPicker.options` with `profile.model` first.
 * Preserves `[1m]` suffixes on `model` because Claude Code natively interprets `[1m]` as
 * a 1M context declaration and strips it before calling the upstream provider.
 */
export function buildClaudePickerOptions(profile: AdapterProfile): ClaudePickerOption[] {
  const byModel = new Map<string, ClaudePickerOption>();
  const upsert = (rawModel: string, label?: string): void => {
    const model = rawModel.trim();
    if (!model) {
      return;
    }
    const existing = byModel.get(model);
    if (existing) {
      if (label && !existing.label) {
        existing.label = label;
      }
      return;
    }
    const option: ClaudePickerOption = { model };
    if (label && label !== model) {
      option.label = label;
    }
    if (!isKnownClaudeCatalogModel(model)) {
      option.behavesAs = DEFAULT_BEHAVES_AS;
    }
    byModel.set(model, option);
  };

  if (profile.model.trim()) {
    upsert(profile.model);
  }

  if (profile.extras.modelCatalog) {
    const parsed = catalogSchema.safeParse(safeJson(profile.extras.modelCatalog));
    if (parsed.success) {
      for (const entry of parsed.data) {
        const supports1m =
          ONE_M_SUFFIX.test(entry.model) ||
          (entry.facts.contextWindow !== undefined && entry.facts.contextWindow >= 1_000_000);
        const baseId = entry.model.trim().replace(ONE_M_SUFFIX, '').trim();
        upsert(supports1m ? `${baseId}[1m]` : baseId);
      }
    }
  }

  for (const item of parseManualLines(profile.extras.models)) {
    upsert(item.model, item.label);
  }

  return [...byModel.values()];
}

export function parseLiveClaudeModelPicker(raw: unknown): ClaudePickerOption[] | null {
  const parsed = modelPickerSchema.safeParse(raw);
  if (!parsed.success || parsed.data.options.length === 0) {
    return null;
  }
  return parsed.data.options.map((row) => ({
    model: row.model,
    ...(row.label ? { label: row.label } : {}),
    ...(row.behavesAs ? { behavesAs: row.behavesAs } : {}),
  }));
}

function parseManualLines(raw: string | undefined): Array<{ model: string; label?: string }> {
  if (!raw) {
    return [];
  }
  const items: Array<{ model: string; label?: string }> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eq = trimmed.indexOf('=');
    const model = (eq > 0 ? trimmed.slice(0, eq) : trimmed).trim();
    const label = eq > 0 ? trimmed.slice(eq + 1).trim() : '';
    if (model) {
      items.push({ model, ...(label ? { label } : {}) });
    }
  }
  return items;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
