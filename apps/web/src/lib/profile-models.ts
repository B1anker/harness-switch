import type { ProfilePublic } from '@seaveyon/harness-switch-shared';

export type StandaloneModelEntry = {
  id: string;
  label: string;
  rawLine?: string;
};

const MULTI_MODEL_HARNESSES = new Set(['claude', 'claude-desktop', 'dsh']);

/**
 * Extracts `[profile.model, ...extras.models]` for standalone profiles on harnesses that
 * support a multi-model list (`claude`, `claude-desktop`, `dsh`).
 */
export function standaloneModelOptions(profile: ProfilePublic): StandaloneModelEntry[] {
  if (profile.modelFavorite || !MULTI_MODEL_HARNESSES.has(profile.harness)) {
    return [];
  }
  if (profile.harness === 'claude' && profile.extras.modelMode === 'tiers') {
    return [];
  }
  const extraRaw = profile.extras.models?.trim();
  if (!extraRaw) {
    return [];
  }
  const byId = new Map<string, StandaloneModelEntry>();
  const primary = profile.model.trim();
  if (primary) {
    byId.set(primary, { id: primary, label: primary });
  }
  for (const line of extraRaw.split(/[\n,]/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eq = trimmed.indexOf('=');
    const id = (eq > 0 ? trimmed.slice(0, eq) : trimmed).trim();
    const customLabel = eq > 0 ? trimmed.slice(eq + 1).trim() : '';
    if (!id) {
      continue;
    }
    const existing = byId.get(id);
    if (existing) {
      if (customLabel && existing.label === existing.id) {
        existing.label = `${customLabel} (${id})`;
        existing.rawLine = `${id}=${customLabel}`;
      }
      continue;
    }
    byId.set(id, {
      id,
      label: customLabel ? `${customLabel} (${id})` : id,
      rawLine: customLabel ? `${id}=${customLabel}` : id,
    });
  }
  const items = [...byId.values()];
  return items.length > 1 ? items : [];
}

/**
 * Rotates `nextModel` into `profile.model` while keeping every model (including the old
 * primary) in `extras.models` so switching never drops options from the picker.
 */
export function rotateStandalonePrimaryModel(
  profile: ProfilePublic,
  nextModel: string,
): { model: string; extras: Record<string, string> } {
  const entries = standaloneModelOptions(profile);
  const lines = entries.map((entry) => entry.rawLine ?? entry.id);
  return {
    model: nextModel,
    extras: {
      ...profile.extras,
      models: lines.join('\n'),
    },
  };
}
