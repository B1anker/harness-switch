import type {
  CreateProfileRequest,
  FieldSpec,
  ProfilePublic,
} from '@seaveyon/harness-switch-shared';

/** What DSH's own official route is written as; it has no connection fields of its own. */
export const DSH_OFFICIAL = {
  name: 'deepseek-official',
  baseUrl: 'https://api.deepseek.com/anthropic',
  model: 'deepseek-flash',
} as const;

const CLAUDE_TIER_KEYS = [
  'haikuModel',
  'sonnetModel',
  'opusModel',
  'fableModel',
  'subagentModel',
] as const;

/** Every tool field starts at its declared default, or at the profile's own value. */
export function initialExtras(
  fields: FieldSpec[],
  profile: ProfilePublic | null,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.key] = profile?.extras[field.key] ?? field.defaultValue ?? '';
  }
  if (
    profile &&
    fields.some((field) => field.key === 'modelMode') &&
    !profile.extras.modelMode &&
    CLAUDE_TIER_KEYS.some((key) => Boolean(profile.extras[key]?.trim()))
  ) {
    values.modelMode = 'tiers';
  }
  return values;
}

/** Pick a usable default without claiming it is reserved until the server saves it. */
export function nextCopyName(sourceName: string, profiles: ProfilePublic[]): string {
  const names = new Set(profiles.map((profile) => profile.name));
  const base = `${sourceName}-copy`;
  if (!names.has(base)) {
    return base;
  }
  let suffix = 2;
  while (names.has(`${base}-${suffix}`)) {
    suffix++;
  }
  return `${base}-${suffix}`;
}

/** The provider the profile ends up bound to. An empty `providerId` keeps the key inline. */
export type BoundProvider = {
  providerId: string;
  providerEndpoint: string;
  baseUrl: string;
};

/** The request body for saving the profile. */
export function profilePayload(input: {
  name: string;
  baseUrl: string;
  model: string;
  notes: string;
  extras: Record<string, string>;
  provider: BoundProvider;
  /** A typed key. Sent only inline, and never for an edit or a server-side copy. */
  apiKey: string;
  /** The profile whose credential the server copies for a new one. */
  copySourceName?: string;
  /** True when an edited or copied profile should stop referencing an entry. */
  detachProvider: boolean;
  official: boolean;
}): CreateProfileRequest {
  const usesVault = input.provider.providerId !== '';
  return {
    name: input.official ? DSH_OFFICIAL.name : input.name,
    baseUrl: input.official ? input.baseUrl || DSH_OFFICIAL.baseUrl : input.baseUrl,
    model: input.official ? input.model || DSH_OFFICIAL.model : input.model,
    notes: input.notes,
    extras: input.extras,
    ...(input.copySourceName ? { copySourceName: input.copySourceName } : {}),
    ...(usesVault
      ? {
          providerId: input.provider.providerId,
          ...(input.provider.providerEndpoint
            ? { providerEndpoint: input.provider.providerEndpoint }
            : {}),
        }
      : input.detachProvider
        ? // An explicit empty id detaches the profile, keeping the cached key inline.
          { providerId: '' }
        : {}),
    ...(usesVault ? {} : { apiKey: input.apiKey || undefined }),
  };
}
