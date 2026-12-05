import type { FieldSpec, HarnessSummary } from '@seaveyon/harness-switch-shared';
import { LIMITS } from '@seaveyon/harness-switch-shared';
import type { MessageLine } from '@/lib/messages';
import { CLAUDE_MODEL_FIELD_KEYS } from './claude-mapping';
import type { ProfileFieldErrors } from './types';

export type ProfileValidationInput = {
  harness: HarnessSummary;
  name: string;
  /** The profile being edited, whose own name is not a duplicate of itself. */
  editedName: string | null;
  /** The address the profile will be saved with, whichever side it comes from. */
  baseUrl: string;
  apiKey: string;
  /** A new profile needs an inline key; an edit and a server-side copy do not. */
  inlineKeyRequired: boolean;
  /** A provider has to be chosen, or created, before the profile can reference one. */
  providerRequired: boolean;
  providerMissing: boolean;
  endpointMissing: boolean;
  model: string;
  /** True when Claude Code uses the multi-model `/model` list rather than fixed tiers. */
  claudeListMode?: boolean;
  extras: Record<string, string>;
  /** Resolves a tool field's label in the reader's language, for the "fill in X" message. */
  fieldLabel: (field: FieldSpec) => string;
  /** What is wrong with the provider being created inline, when one is. */
  providerErrors?: { name?: MessageLine; apiKey?: MessageLine };
};

/** Everything the form checks before saving. Pure: it returns the errors and holds none. */
export function validateProfileForm(input: ProfileValidationInput): ProfileFieldErrors {
  const errors: ProfileFieldErrors = {};
  const name = input.name.trim();

  if (!name) {
    errors.name = { key: 'profile.error.nameRequired' };
  } else if (name.includes('/') || name.includes('\\')) {
    errors.name = { key: 'profile.error.nameSlash' };
  } else if (name.length > LIMITS.name) {
    errors.name = { key: 'profile.error.nameTooLong', params: { max: LIMITS.name } };
  } else if (
    input.harness.profiles.some((item) => item.name === name && item.name !== input.editedName)
  ) {
    errors.name = { key: 'profile.error.nameDuplicate' };
  }
  if (!input.baseUrl.trim()) {
    errors.baseUrl = { key: 'profile.error.baseUrlRequired' };
  }
  if (input.inlineKeyRequired && !input.apiKey.trim()) {
    errors.apiKey = { key: 'profile.error.apiKeyRequired' };
  }
  if ((input.harness.modelRequired || input.claudeListMode) && !input.model.trim()) {
    errors.model = { key: 'profile.error.modelRequired' };
  }
  if (input.providerRequired) {
    errors.providerId = { key: 'profile.error.providerRequired' };
  }
  if (input.providerMissing) {
    errors.providerId = { key: 'profile.error.providerGone' };
  }
  if (input.endpointMissing) {
    errors.providerEndpoint = { key: 'profile.error.endpointGone' };
  }
  if (input.providerErrors?.name) {
    errors.providerName = input.providerErrors.name;
  }
  if (input.providerErrors?.apiKey) {
    errors.providerApiKey = input.providerErrors.apiKey;
  }
  for (const field of input.harness.fields) {
    if (input.claudeListMode && CLAUDE_MODEL_FIELD_KEYS.has(field.key)) {
      continue;
    }
    if (field.required && !input.extras[field.key]?.trim()) {
      errors[`extra:${field.key}`] = {
        key: 'profile.error.fieldRequired',
        params: { label: input.fieldLabel(field) },
      };
    }
  }
  return errors;
}

/** Whether a list of validation errors says anything at all. */
export function hasErrors(errors: ProfileFieldErrors): boolean {
  return Object.keys(errors).length > 0;
}
